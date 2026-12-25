"use client";

import { useIsFocusedProTab } from "@/hooks/use-pane-context";
import { useFileStore, isSharedLocation, resourceToView, type FileResource, isSharedFilesPage } from "@/stores/file-store";
import { appPath, buildSharedFilesPath, buildFilesPath, withFilesLogin } from "@/lib/deep-links";
import { severalLogins } from "@/lib/sole-login";
import { useMemo, useCallback, useRef, useEffect } from "react";
import { isImageFile } from "@/components/files/file-icons";
import { isFilePreviewable } from "@/lib/file-preview";
import { useDeepLinkUrl } from "@/hooks/use-deep-link-url";
import type { FileNodeRights } from "@/lib/jmap/types";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { loadScopedPrincipalDirectory } from "@/lib/directory-scope";
import { sharedNodeLink } from "@/components/files/share-message";
import { toast } from "@/stores/toast-store";
import { savePendingMailto } from "@/lib/protocol-handlers/session";
import { formatRecipient } from "@/lib/email-composer-utils";
import { isTrashLocation } from "@/lib/files-trash";
import { setFilesDropTarget, hasQueuedFilesUpload, takeQueuedFilesUpload, subscribeQueuedFilesUpload } from "@/lib/file-drop/files-target";
import type { FilesShell } from "./use-files-shell";
import type { FilesLinks } from "./use-files-links";
import type { FilesUploads } from "./use-files-uploads";

/** The link of what is on screen, sharing, the accounts of the Pro shell, and dropping files on the page. */
export function useFilesSharing(shell: FilesShell, links: FilesLinks, uploads: FilesUploads) {
  const { accounts, addRecentFile, currentPath, getClientForAccount, infoFile, isEmbedded, isLoading, isOfficeEditable, listedNames, navigate, previewFile, previewImage, resources, setInfoFile, setPreviewFile, setPreviewImage, shareResource, supportsFiles } = shell;
  const { proInterfaceActive, storeClient } = links;
  const { handleUploadFiles, handleUploadFolder } = uploads;
  const isFocusedProTab = useIsFocusedProTab();
  // A shared drive's folders and pages are linked by id (see openSharedLink).
  const currentParentId = useFileStore((s) => s.currentParentId);
  const currentFilesAccountId = useFileStore((s) => s.currentAccountId);
  const drivePath = isSharedLocation(currentParentId)
    ? buildSharedFilesPath(currentParentId, previewFile)
    : buildFilesPath(currentPath, previewFile);
  // Which of several logins' drives it is, for a reload to open the same one.
  const filesLinkPath = appPath(isEmbedded && severalLogins() ? withFilesLogin(drivePath, currentFilesAccountId) : drivePath);

  // The previewed file as plugins see it (file-preview-section).
  const previewedName = previewFile ?? previewImage;
  // ←/→ in a preview go through the other files of the list, as shown, that open in one:
  // previews and the pane of a file with no preview (pim-p2-18). Office
  // documents open the editor, so the arrows pass them by.
  const shownName = previewedName ?? infoFile;
  const previewNeighbours = useMemo(() => {
    if (!shownName) return undefined;
    const byName = new Map(resources.map((r) => [r.name, r]));
    const names = listedNames
      .flatMap((name) => byName.get(name) ?? [])
      .filter((r) => !r.isDirectory && !r.isSymlink && (isImageFile(r.name) || isFilePreviewable(r.name) || !isOfficeEditable(r.name)))
      .map((r) => r.name);
    const i = names.indexOf(shownName);
    if (i === -1) return undefined;
    return {
      previous: names[i - 1] ?? null,
      next: names[i + 1] ?? null,
      onGo: (name: string) => {
        addRecentFile(name, resources.find((r) => r.name === name)?.id ?? name);
        setPreviewFile(null);
        setPreviewImage(null);
        setInfoFile(null);
        if (isImageFile(name)) setPreviewImage(name);
        else if (isFilePreviewable(name)) setPreviewFile(name);
        else setInfoFile(name);
      },
    };
  }, [shownName, resources, listedNames, addRecentFile, isOfficeEditable, setInfoFile, setPreviewFile, setPreviewImage]);
  const previewedView = useMemo(() => {
    const resource = previewedName ? resources.find((r) => r.name === previewedName) : undefined;
    return resource ? resourceToView(resource, currentPath) : null;
  }, [previewedName, resources, currentPath]);
  useDeepLinkUrl(
    isEmbedded
      ? (isFocusedProTab ? filesLinkPath : null)
      : proInterfaceActive ? null : filesLinkPath,
  );

  // Sharing: the browsing client (store-attached) drives the principal picker
  // and share mutations. supportsPrincipals() gates the whole Share affordance.
  const sharingEnabled = !!storeClient?.supportsPrincipals();
  const filesAccountId = storeClient?.getFilesAccountId() ?? null;
  const handleShare = useCallback(async (id: string, principalId: string, rights: FileNodeRights | null) => {
    await shareResource(id, principalId, rights);
  }, [shareResource]);

  // After sharing with someone new: "Send a message" opens the composer to
  // them with a link to it (pim-26). The server doesn't tell them.
  const tUx = useTranslations("ux_pim_files");
  const router = useRouter();
  const handleShared = useCallback((resource: FileResource, principalId: string) => {
    if (!storeClient || !filesAccountId) return;
    void loadScopedPrincipalDirectory(storeClient).then(({ principals }) => {
      const person = principals.find((p) => p.id === principalId);
      const email = person?.email?.trim();
      if (!person || !email) return;
      const link = sharedNodeLink(window.location.origin, filesAccountId, resource);
      toast.success(tUx("shared_with", { name: resource.name, person: person.name || email }), {
        action: {
          label: tUx("send_message"),
          onClick: () => {
            savePendingMailto({
              to: [formatRecipient(person.name && person.name !== email ? person.name : "", email)],
              cc: [],
              bcc: [],
              subject: tUx("share_mail_subject", { name: resource.name }),
              body: tUx("share_mail_body", { name: resource.name, link }),
              inApp: true,
            });
            router.push("/");
          },
        },
      });
    });
  }, [storeClient, filesAccountId, tUx, router]);

  // Pro shell only: all connected accounts are equal top-level entries at
  // the root. The root path "/" itself is a cross-account picker - no
  // account's files are shown until the user enters one.
  const accountFolders = isEmbedded
    ? accounts
        .filter((a) => a.isConnected)
        .map((a) => ({
          accountId: a.id,
          label: a.label || a.email,
          email: a.email,
          avatarColor: a.avatarColor,
        }))
    : [];
  const isAccountPicker = isEmbedded && currentFilesAccountId === null;
  const currentAccountLabel = isEmbedded && currentFilesAccountId
    ? (accounts.find((a) => a.id === currentFilesAccountId)?.label
        || accounts.find((a) => a.id === currentFilesAccountId)?.email
        || null)
    : null;

  const handleSelectAccount = useCallback((accountId: string) => {
    const nextClient = getClientForAccount(accountId);
    if (!nextClient) return;
    const store = useFileStore.getState();
    store.initClient(nextClient, accountId);
    // Reset supportsFiles so the existing checkSupport effect re-runs for
    // the freshly-attached client and triggers the initial navigate(null).
    useFileStore.setState({ supportsFiles: null });
  }, [getClientForAccount]);

  // The file drop overlay: "Upload to <folder>" while this screen is on view in a folder
  // that takes files, and what was dropped elsewhere for Files once one is listed.
  const dropRootRef = useRef<HTMLDivElement>(null);
  const canTakeDrops = supportsFiles === true && !isAccountPicker && !isSharedFilesPage(currentParentId) && !isTrashLocation(currentParentId);
  const dropUploadRef = useRef({ files: handleUploadFiles, folder: handleUploadFolder });
  dropUploadRef.current = { files: handleUploadFiles, folder: handleUploadFolder };
  useEffect(() => {
    if (!canTakeDrops) return;
    const folder = currentPath === "/" ? null : currentPath.split("/").filter(Boolean).pop() ?? null;
    return setFilesDropTarget({
      folder,
      take: ({ files, asFolder }) => void (asFolder ? dropUploadRef.current.folder(files) : dropUploadRef.current.files(files)),
      visible: () => !!dropRootRef.current?.isConnected && dropRootRef.current.getClientRects().length > 0,
      root: () => dropRootRef.current,
    });
  }, [canTakeDrops, currentPath]);
  useEffect(() => {
    if (supportsFiles !== true || isLoading || !storeClient || isAccountPicker) return;
    const take = () => {
      if (!hasQueuedFilesUpload()) return;
      // In the trash or the list of shared drives: to the top of Files first.
      if (!canTakeDrops) {
        void navigate(null);
        return;
      }
      const upload = takeQueuedFilesUpload();
      if (upload) void (upload.asFolder ? dropUploadRef.current.folder(upload.files) : dropUploadRef.current.files(upload.files));
    };
    take();
    return subscribeQueuedFilesUpload(take);
  }, [supportsFiles, isLoading, storeClient, isAccountPicker, canTakeDrops, navigate]);

  // Until the session is restored: the page skeleton the server drew.
  return { isFocusedProTab, currentParentId, filesLinkPath, previewedName, shownName, previewNeighbours, previewedView, currentFilesAccountId, sharingEnabled, filesAccountId, handleShare, tUx, router, handleShared, accountFolders, isAccountPicker, currentAccountLabel, handleSelectAccount, dropRootRef, canTakeDrops, dropUploadRef };
}
