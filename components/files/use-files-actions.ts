"use client";

import { useCallback } from "react";
import { toast } from "@/stores/toast-store";
import { useFileStore, deletesToTrash, type FileResource, type UndoAction } from "@/stores/file-store";
import { isTrashLocation } from "@/lib/files-trash";
import { failedItem } from "@/lib/file-errors";
import { departing, namesOfNode } from "@/lib/file-list-motion";
import { type FolderHandle, pickFolder } from "@/lib/attachments/save-to-folder";
import { isDownloadCancelled } from "@/lib/attachments/download-progress";
import { fileExtension } from "@/lib/file-name-rules";
import { apiFetch } from "@/lib/browser-navigation";
import { useEditAttachment } from "@/hooks/use-edit-attachment";
import type { FilesShell } from "./use-files-shell";
import type { FilesUploads } from "./use-files-uploads";

/** Undo, delete, trash, rename, download, new files, moving, pasting, previews and opening in a desktop app. */
export function useFilesActions(shell: FilesShell, uploads: FilesUploads) {
  const { accounts, activeAccountId, addRecentFile, ask, clipboard, createFile, deleteResource, deleteResources, downloadResource, downloadResources, downloadToFolder, downloadZip, duplicateResource, emptyTrash, isOfficeEditable, moveNode, moveToFolderId, pasteResources, purgeResources, renameResource, resources, restoreResources, documents, setInfoFile, setPreviewFile, setPreviewImage, t, tPc, trashResources, undoLastAction, wopiStatus } = shell;
  const { failureReason } = uploads;
  const handleUndo = useCallback(async (action?: UndoAction) => {
    try {
      if (!await undoLastAction(action)) return;
      toast.success(t("undo_success"));
    } catch (err) {
      console.error("Failed to undo:", err);
      toast.error(t("undo_error"), [failedItem(err), failureReason(err)].filter(Boolean).join(": ") || undefined);
    }
  }, [undoLastAction, t, failureReason]);
  // The Undo of a message takes back what that message is about, also once
  // another login's files are open or something else was done.
  const undoButton = useCallback(() => {
    const action = useFileStore.getState().lastAction ?? undefined;
    return { label: t("undo"), onClick: () => void handleUndo(action) };
  }, [handleUndo, t]);

  // Delete (R3): in the own drive items go to the trash, with Undo and no
  // question; in the trash and in a drive someone shared they are gone for
  // good, so that asks first, at the place it was started from.
  const { confirm } = ask;
  const currentParentIdForDelete = useFileStore((s) => s.currentParentId);
  const handleDeleteNames = useCallback(async (names: string[], at = "") => {
    if (names.length === 0) return;
    if (deletesToTrash(currentParentIdForDelete)) {
      try {
        const count = await departing(names, () => trashResources(names));
        if (count > 0) toast.success(t("moved_to_trash", { count }), { action: undoButton() });
      } catch (err) {
        console.error("Failed to delete:", err);
        toast.error(t("delete_error"), failureReason(err));
      }
      return;
    }
    const ids = new Set(resources.filter((r) => names.includes(r.name)).map((r) => r.id));
    const confirmed = await confirm(() => ({
      at,
      title: t("delete_forever_title", { count: names.length }),
      message: names.length === 1
        ? t("delete_forever_message", { name: names[0] })
        : t("delete_forever_message_count", { count: names.length }),
      messageOnly: true,
      confirmText: t("delete_forever"),
      variant: "destructive",
    }));
    if (!confirmed) return;
    // The list may have changed while it asked, and with it which item a name stands for.
    const asked = useFileStore.getState().resources.filter((r) => ids.has(r.id)).map((r) => r.name);
    if (asked.length === 0) return;
    try {
      if (isTrashLocation(currentParentIdForDelete)) {
        const count = await departing(asked, () => purgeResources(asked));
        if (count > 0) toast.success(t("deleted_forever", { count }));
        return;
      }
      if (!await departing(asked, () => asked.length === 1 ? deleteResource(asked[0]) : deleteResources(asked))) return;
      toast.success(t("deleted_forever", { count: asked.length }));
    } catch (err) {
      console.error("Failed to delete:", err);
      toast.error(t("delete_error"), failureReason(err));
    }
  }, [currentParentIdForDelete, resources, confirm, t, purgeResources, trashResources, deleteResource, deleteResources, undoButton, failureReason]);
  const handleDelete = useCallback((name: string, at?: string) => handleDeleteNames([name], at), [handleDeleteNames]);
  const handleBatchDelete = handleDeleteNames;

  const handleRestore = useCallback(async (names: string[]) => {
    try {
      const count = await departing(names, () => restoreResources(names));
      if (count > 0) toast.success(t("restored", { count }));
    } catch (err) {
      console.error("Failed to restore:", err);
      toast.error(t("restore_error"), failureReason(err));
    }
  }, [restoreResources, t, failureReason]);

  const trashCount = useFileStore((s) => s.trashCount);
  const handleEmptyTrash = useCallback(async (at = "") => {
    const confirmed = await confirm(() => ({
      at,
      title: t("empty_trash_title"),
      message: t("empty_trash_message", { count: trashCount }),
      messageOnly: true,
      confirmText: t("empty_trash"),
      variant: "destructive",
    }));
    if (!confirmed) return;
    try {
      await emptyTrash();
      toast.success(t("trash_emptied"));
    } catch (err) {
      console.error("Failed to empty the trash:", err);
      toast.error(t("empty_trash_error"), [failedItem(err), failureReason(err)].filter(Boolean).join(": ") || undefined);
    }
  }, [confirm, t, trashCount, emptyTrash, failureReason]);

  /** Resolves with why it couldn't be renamed, for the field the name was typed in. */
  const handleRename = useCallback(async (oldName: string, newName: string): Promise<string | null> => {
    try {
      if (await renameResource(oldName, newName)) toast.success(t("rename_success"), { action: undoButton() });
      return null;
    } catch (err) {
      console.error("Failed to rename:", err);
      return failureReason(err) ?? t("rename_error");
    }
  }, [renameResource, t, undoButton, failureReason]);

  const findResourceId = useCallback((name: string) => {
    const r = resources.find(res => res.name === name);
    return r?.id || name;
  }, [resources]);

  const handleDownload = useCallback(async (name: string) => {
    try {
      await downloadResource(name);
      addRecentFile(name, findResourceId(name));
    } catch (err) {
      console.error("Failed to download:", err);
      toast.error(t("download_error"));
    }
  }, [downloadResource, addRecentFile, findResourceId, t]);

  const handleBatchDownload = useCallback(async (names: string[]) => {
    try {
      await downloadResources(names);
    } catch (err) {
      console.error("Failed to batch download:", err);
      toast.error(t("download_error"));
    }
  }, [downloadResources, t]);

  // A folder (or a selection with folders) comes as a zip built here; a
  // progress toast shows how far it is and can cancel it.
  const handleDownloadZip = useCallback(async (ids: string[], zipName: string) => {
    const controller = new AbortController();
    const toastId = toast.progress(t("zipping", { name: zipName }), {
      progress: 0,
      action: { label: t("cancel"), onClick: () => controller.abort() },
    });
    try {
      await downloadZip(ids, zipName, {
        signal: controller.signal,
        onProgress: ({ progress, current }) => toast.update(toastId, { progress, message: current }),
      });
      toast.dismiss(toastId);
    } catch (err) {
      toast.dismiss(toastId);
      if (err instanceof DOMException && err.name === "AbortError") {
        toast.info(tPc("download_cancelled"));
        return;
      }
      console.error("Failed to download the zip:", err);
      toast.error(t("zip_error", { name: zipName }), failureReason(err));
    }
  }, [downloadZip, t, tPc, failureReason]);

  // #1810: a folder saved into a folder on this computer, a file at a time,
  // where the browser can ask for one: no zip to build first, which took
  // long and held everything in memory. Same progress toast as the zip.
  const handleDownloadToFolder = useCallback(async (ids: string[]) => {
    let target: FolderHandle;
    try {
      // First, before any await: the browser asks only from the click.
      target = await pickFolder();
    } catch (err) {
      if (!isDownloadCancelled(err)) toast.error(t("download_error"), failureReason(err));
      return;
    }
    const controller = new AbortController();
    const toastId = toast.progress(t("downloading_to_folder", { folder: target.name }), {
      progress: 0,
      action: { label: t("cancel"), onClick: () => controller.abort() },
    });
    try {
      const result = await downloadToFolder(ids, target, {
        signal: controller.signal,
        onProgress: ({ progress, current }) => toast.update(toastId, { progress, message: current }),
      });
      toast.dismiss(toastId);
      // Downloads off: the policy said so itself.
      if (!result) return;
      if (result.saved === result.total) {
        toast.success(t("downloaded_to_folder", { count: result.saved, folder: result.folder }));
      } else if (result.saved > 0) {
        toast.warning(t("downloaded_to_folder_partial", { saved: result.saved, total: result.total, folder: result.folder }));
      } else if (result.stopped !== "policy") {
        toast.error(t("download_to_folder_failed", { folder: result.folder }));
      }
    } catch (err) {
      toast.dismiss(toastId);
      if (err instanceof DOMException && err.name === "AbortError") {
        toast.info(tPc("download_cancelled"));
        return;
      }
      console.error("Failed to download to a folder:", err);
      toast.error(t("download_to_folder_failed", { folder: target.name }), failureReason(err));
    }
  }, [downloadToFolder, t, tPc, failureReason]);

  // A document format the editor can create starts from a blank template
  // and opens in the editor (#1393); any other name is an empty text file.
  // Resolves with why it couldn't be made, for the field the name was typed in.
  const handleCreateFile = useCallback(async (name: string, parentId?: string | null): Promise<string | null> => {
    const ext = fileExtension(name);
    // Now, in the click: by the time the file is there, a browser opens no window for it.
    const place = wopiStatus?.newExtensions.includes(ext) && isOfficeEditable(name) ? documents.reserve() : null;
    try {
      let template: Blob | undefined;
      if (wopiStatus?.newExtensions.includes(ext)) {
        const res = await apiFetch(`/api/wopi/template?ext=${encodeURIComponent(ext)}`);
        if (!res.ok) throw new Error(`Template for .${ext} unavailable (${res.status})`);
        template = await res.blob();
      }
      const created = await createFile(name, template, parentId);
      toast.success(t("create_file_success"));
      if (created) place?.openNamed(created);
      else place?.cancel();
      return null;
    } catch (err) {
      place?.cancel();
      console.error("Failed to create file:", err);
      return failureReason(err) ?? t("create_file_error");
    }
  }, [createFile, wopiStatus, isOfficeEditable, t, failureReason, documents]);

  const handleDuplicate = useCallback(async (name: string) => {
    try {
      await duplicateResource(name);
      toast.success(t("duplicate_success"));
    } catch (err) {
      console.error("Failed to duplicate:", err);
      toast.error(t("duplicate_error"), failureReason(err));
    }
  }, [duplicateResource, t, failureReason]);

  // One of several was refused: the message names it, and Undo takes back
  // those that moved before it.
  const reportStopped = useCallback((title: string, err: unknown, before: UndoAction | null) => {
    toast.error(title, {
      message: [failedItem(err), failureReason(err)].filter(Boolean).join(": ") || undefined,
      action: useFileStore.getState().lastAction !== before ? undoButton() : undefined,
    });
  }, [failureReason, undoButton]);

  const handleMoveTo = useCallback(async (names: string[], targetId: string | null) => {
    const before = useFileStore.getState().lastAction;
    try {
      if (!await departing(names, () => moveToFolderId(names, targetId))) return;
      toast.success(t("move_success", { count: names.length }), { action: undoButton() });
    } catch (err) {
      console.error("Failed to move:", err);
      reportStopped(t("move_error"), err, before);
    }
  }, [moveToFolderId, t, undoButton, reportStopped]);

  const handleMoveNode = useCallback(async (id: string, targetId: string | null) => {
    try {
      if (!await departing(namesOfNode(id), () => moveNode(id, targetId))) return;
      toast.success(t("move_success", { count: 1 }), { action: undoButton() });
    } catch (err) {
      console.error("Failed to move:", err);
      toast.error(t("move_error"), failureReason(err));
    }
  }, [moveNode, t, undoButton, failureReason]);

  // Cut or copied in another login: its ids name other files here, so nothing
  // can be pasted, and the reason stands where Paste would be.
  const browsedAccountId = useFileStore((s) => s.currentAccountId);
  const isOwnClipboard = !!clipboard && clipboard.login === browsedAccountId;
  const clipboardAccount = accounts.find((a) => a.id === clipboard?.login);
  const pasteBlocked = clipboard && !isOwnClipboard && browsedAccountId !== null
    ? t("paste_other_account", { account: clipboardAccount?.label || clipboardAccount?.email || clipboard.login || "" })
    : undefined;

  const handlePaste = useCallback(async () => {
    const before = useFileStore.getState().lastAction;
    try {
      if (!await pasteResources()) return;
      // A cut that was pasted can be taken back; a copy has nothing to undo.
      const moved = useFileStore.getState().lastAction !== before;
      toast.success(t("paste_success"), { action: moved ? undoButton() : undefined });
    } catch (err) {
      console.error("Failed to paste:", err);
      reportStopped(t("paste_error"), err, before);
    }
  }, [pasteResources, t, undoButton, reportStopped]);

  const handlePreviewImage = useCallback((name: string) => {
    setPreviewImage(name);
    addRecentFile(name, findResourceId(name));
  }, [addRecentFile, findResourceId, setPreviewImage]);

  const handlePreviewFile = useCallback((name: string) => {
    setPreviewFile(name);
    addRecentFile(name, findResourceId(name));
  }, [addRecentFile, findResourceId, setPreviewFile]);

  const handleShowFileInfo = useCallback((name: string) => {
    setInfoFile(name);
    addRecentFile(name, findResourceId(name));
  }, [addRecentFile, findResourceId, setInfoFile]);

  // The desktop app opens a file in the program the computer uses for it,
  // the way Edit opens an attachment (pim-16). Nothing in a browser.
  const filesLocalAccount = useFileStore((s) => s.currentAccountId) ?? activeAccountId ?? "";
  const readResource = useFileStore((s) => s.readResource);
  const { canEdit: canOpenNameInApp, edit: openInDesktopApp } = useEditAttachment(filesLocalAccount);
  const canOpenInApp = useCallback((r: FileResource) => !r.isDirectory && !r.isSymlink && canOpenNameInApp(r.name), [canOpenNameInApp]);
  const handleOpenInApp = useCallback((r: FileResource) => {
    void openInDesktopApp({
      key: `files:${filesLocalAccount}:${r.id}`,
      name: r.name,
      type: r.contentType || "application/octet-stream",
      account: filesLocalAccount,
      // Saved in its program, it goes back into this node (pim-p2-1).
      source: { kind: "node", nodeId: r.id, blobId: r.blobId ?? null, parentId: r.parentId ?? null, size: r.contentLength, modified: r.lastModified },
      load: async () => (await readResource(r)).blob,
    });
    // The program has it now: the pane has nothing more to offer (pim-p2-18).
    setInfoFile((open) => (open === r.name ? null : open));
  }, [openInDesktopApp, filesLocalAccount, readResource, setInfoFile]);

  // What the app itself does with a file kept here (pim-p2-7).
  return { ownClipboard: isOwnClipboard ? clipboard : null, pasteBlocked, undoButton, handleDelete, handleBatchDelete, handleRestore, handleEmptyTrash, handleRename, handleDownload, handleBatchDownload, handleDownloadZip, handleDownloadToFolder, handleCreateFile, handleDuplicate, handleMoveTo, handleMoveNode, handlePaste, handlePreviewImage, handlePreviewFile, handleShowFileInfo, canOpenInApp, handleOpenInApp };
}

export type FilesActions = ReturnType<typeof useFilesActions>;
