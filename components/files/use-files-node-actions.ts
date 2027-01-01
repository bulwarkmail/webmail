"use client";

import { useTranslations } from "next-intl";
import { useCalendarStore } from "@/stores/calendar-store";
import { usePolicyStore } from "@/stores/policy-store";
import { useState, useCallback } from "react";
import { type FileResource, deletesToTrash, isSharedLocation, useFileStore } from "@/stores/file-store";
import { documentsOpenIn } from "@/lib/documents/open-document";
import { splitScopedId } from "@/lib/jmap/scoped-ids";
import { isProShellUp } from "@/lib/pro-shell";
import { type FileAppAction, fileAppAction } from "@/lib/files-app-actions";
import { toast } from "@/stores/toast-store";
import { handOffFiles } from "@/lib/launch-handoff";
import { departing, namesOfNode } from "@/lib/file-list-motion";
import { useStrictestDevices } from "@/hooks/use-device-policy";
import { isImageFile } from "@/components/files/file-icons";
import { isFilePreviewable } from "@/lib/file-preview";
import type { FoundFile } from "./use-file-search";
import type { FilesShell } from "./use-files-shell";
import type { FilesLinks } from "./use-files-links";
import type { FilesUploads } from "./use-files-uploads";
import type { FilesActions } from "./use-files-actions";

/** What a file opens in the other apps, and the actions on a node by id (sidebar, recent files). */
export function useFilesNodeActions(shell: FilesShell, links: FilesLinks, uploads: FilesUploads, actions: FilesActions) {
  const { addRecentFile, ask, deleteNode, downloadNode, isOfficeEditable, navigate, openSharedNode, renameNode, revealNode, documents, setFoundFile, setInfoFile, setPreviewFile, setPreviewImage, t, tDeepLink, trashNode } = shell;
  const { storeClient } = links;
  const { failureReason } = uploads;
  const { undoButton } = actions;
  const tFiles2 = useTranslations("ux_p2_pim_files");
  const calendarSupported = useCalendarStore((s) => s.supportsCalendar);
  const calendarAllowed = usePolicyStore((s) => s.isFeatureEnabled("calendarEnabled"));
  const contactsAllowed = usePolicyStore((s) => s.isFeatureEnabled("contactsEnabled"));
  const calendarOn = calendarSupported && calendarAllowed;
  const contactsOn = !!storeClient?.supportsContacts?.() && contactsAllowed;
  const [importEml, setImportEml] = useState<File | null>(null);
  const appActionOf = useCallback((r: FileResource): FileAppAction | null => {
    if (r.isDirectory || r.isSymlink || r.trash) return null;
    const action = fileAppAction(r.name, r.contentType);
    if (action === "add-calendar" && !calendarOn) return null;
    if (action === "import-contacts" && !contactsOn) return null;
    return action;
  }, [calendarOn, contactsOn]);
  const readResource = useFileStore((s) => s.readResource);
  const runAppAction = useCallback(async (r: FileResource) => {
    const action = appActionOf(r);
    if (!action) return;
    let file: File;
    try {
      const { blob, contentType } = await readResource(r);
      file = new File([blob], r.name, { type: contentType || r.contentType || blob.type });
    } catch (err) {
      console.error("Could not read a file for its import:", err);
      toast.error(t("download_error"));
      return;
    }
    if (action === "import-mail") {
      setImportEml(file);
      return;
    }
    // The preview stays open: the move to the import closes it with the page.
    // Closed first, its Back landed after that move and undid it (pim-p2-7).
    handOffFiles([file], action === "add-calendar" ? "calendar" : "contacts");
  }, [appActionOf, readResource, t]);
  const appActionFor = useCallback((r: FileResource) => {
    const action = appActionOf(r);
    if (!action) return null;
    const label = action === "import-mail" ? tFiles2("import_to_mail") : action === "add-calendar" ? tFiles2("add_to_calendar") : tFiles2("import_contacts");
    return { kind: action, label, onRun: () => void runAppAction(r) };
  }, [appActionOf, runAppAction, tFiles2]);

  /** Resolves with why it couldn't be renamed, for the field the name was typed in. */
  const handleRenameNode = useCallback(async (id: string, newName: string): Promise<string | null> => {
    const before = useFileStore.getState().lastAction;
    try {
      if (!await renameNode(id, newName)) return null;
      // A file whose folder was left meanwhile: Undo would take back what was done before.
      const undoable = useFileStore.getState().lastAction !== before;
      toast.success(t("rename_success"), { action: undoable ? undoButton() : undefined });
      return null;
    } catch (err) {
      console.error("Failed to rename:", err);
      return failureReason(err) ?? t("rename_error");
    }
  }, [renameNode, t, undoButton, failureReason]);

  const { confirm } = ask;
  const handleDeleteNode = useCallback(async (id: string, name: string, at = "") => {
    // A folder of the own drive goes to the trash; one of a shared drive is gone for good.
    if (deletesToTrash(id)) {
      try {
        if (!await departing(namesOfNode(id), () => trashNode(id))) return;
        toast.success(t("moved_to_trash", { count: 1 }), { action: undoButton() });
      } catch (err) {
        console.error("Failed to delete:", err);
        toast.error(t("delete_error"), failureReason(err));
      }
      return;
    }
    const confirmed = await confirm(() => ({
      at,
      title: t("delete_forever_title", { count: 1 }),
      message: t("delete_forever_message", { name }),
      messageOnly: true,
      confirmText: t("delete_forever"),
      variant: "destructive",
    }));
    if (!confirmed) return;
    try {
      if (!await departing(namesOfNode(id), () => deleteNode(id))) return;
      toast.success(t("deleted_forever", { count: 1 }));
    } catch (err) {
      console.error("Failed to delete:", err);
      toast.error(t("delete_error"), failureReason(err));
    }
  }, [deleteNode, trashNode, confirm, undoButton, t, failureReason]);

  // Files may hold what an attachment-only block would keep in: the device
  // policy covers them too, the strictest of the accounts signed in here
  // (the drive may be another account's).
  const filesDownloadsOff = useStrictestDevices().noDownloads;

  const handleDownloadNode = useCallback(async (id: string) => {
    try {
      await downloadNode(id);
    } catch (err) {
      console.error("Failed to download:", err);
      toast.error(t("download_error"));
    }
  }, [downloadNode, t]);

  const reveal = useCallback((id: string) => revealNode(id, (name) => t("shared_files_from", { name })), [revealNode, t]);
  const handleRevealNode = useCallback(async (id: string) => {
    if (!await reveal(id)) toast.error(tDeepLink("file_not_found"));
  }, [reveal, tDeepLink]);

  // Recent files can live in any folder: open that folder, then the file.
  const handleOpenRecent = useCallback(async (id: string) => {
    // A document in a tab or window of its own needs no folder on screen, and a browser
    // opens a window only in the click.
    const recent = useFileStore.getState().recentFiles.find((file) => file.id === id);
    if (recent && isOfficeEditable(recent.name) && (isProShellUp() || documentsOpenIn() !== "here")) {
      addRecentFile(recent.name, id);
      documents.openFile({ id, name: recent.name, ownerAccountId: splitScopedId(id)?.accountId });
      return;
    }
    const name = await reveal(id);
    if (!name) {
      toast.error(tDeepLink("file_not_found"));
      return;
    }
    addRecentFile(name, id);
    if (isOfficeEditable(name)) documents.openNamed(name);
    else if (isImageFile(name)) setPreviewImage(name);
    else if (isFilePreviewable(name)) setPreviewFile(name);
    else setInfoFile(name);
  }, [reveal, addRecentFile, isOfficeEditable, tDeepLink, documents, setInfoFile, setPreviewFile, setPreviewImage]);

  // From the search results, which stay behind it: a folder opens as from the
  // list, a file over the page or where documents open.
  const handleOpenFound = useCallback((found: FoundFile) => {
    const { resource } = found;
    if (resource.isDirectory) {
      if (isSharedLocation(resource.id)) void openSharedNode(resource.id, (name) => t("shared_files_from", { name }));
      else void navigate(resource.id, resource.name);
      return;
    }
    addRecentFile(resource.name, resource.id);
    if (isOfficeEditable(resource.name)) documents.openFile(resource);
    else if (!documents.openPreviewElsewhere(resource)) setFoundFile(found);
  }, [addRecentFile, documents, isOfficeEditable, navigate, openSharedNode, setFoundFile, t]);

  return { importEml, setImportEml, appActionFor, handleRenameNode, handleDeleteNode, filesDownloadsOff, handleDownloadNode, handleRevealNode, handleOpenRecent, handleOpenFound };
}
