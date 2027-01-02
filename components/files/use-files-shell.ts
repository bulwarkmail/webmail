"use client";

import { useLiteLinkSegments } from "@/hooks/use-lite-link-segments";
import { useTranslations } from "next-intl";
import { useSkeletonLabels } from "@/components/boot-skeleton/use-skeleton-labels";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { useDesktopWindowName } from "@/lib/desktop/window-name";
import { usePolicyStore } from "@/stores/policy-store";
import { useAuthStore } from "@/stores/auth-store";
import { useAccountStore } from "@/stores/account-store";
import { useSidebarApps } from "@/hooks/use-sidebar-apps";
import { useEmailStore } from "@/stores/email-store";
import { useFilesSyncStore } from "@/stores/files-sync-store";
import { useMemo, useRef, useState, useCallback } from "react";
import { filesRingQuota } from "@/lib/files-sync/drive-status";
import type { FoundFile } from "./use-file-search";
import { useFileStore } from "@/stores/file-store";
import { useIsMobile } from "@/hooks/use-media-query";
import { useIsEmbedded } from "@/hooks/use-is-embedded";
import { useMountainViewShell } from "@/hooks/use-mountain-view-shell";
import { useAskForDrive } from "@/components/files/use-ask-for-drive";
import { useWopiStatus, canWopiOpen } from "@/hooks/use-wopi-status";
import { useFilesDocuments } from "./use-files-documents";

export interface FilesAppProps {
  /** Path segments after `/files` - the folder path, one segment per level. */
  linkSegments?: string[];
}

/** The page's translations, stores, layout and the state of its previews and editors. */
export function useFilesShell({ linkSegments: routeSegments }: FilesAppProps) {
  // Static Lite build: the route params are empty, read the link from the URL.
  const linkSegments = useLiteLinkSegments('files', routeSegments);
  const t = useTranslations("files");
  // "Cancelled", spelled as the rest of the app spells it (pim-p3-17).
  const tPc = useTranslations("ux_p3_pim_pc");
  const skeleton = useSkeletonLabels();
  const tSidebar = useTranslations("sidebar");
  const tShell = useTranslations("shell");
  useDocumentTitle(tSidebar("files"));
  useDesktopWindowName(tSidebar("files"), { withAccount: true });
  const tDeepLink = useTranslations("deep_link");
  const filesEnabled = usePolicyStore((s) => s.isFeatureEnabled('filesEnabled'));
  const { isAuthenticated, logout, client } = useAuthStore();
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const getClientForAccount = useAuthStore((s) => s.getClientForAccount);
  const accounts = useAccountStore((s) => s.accounts);
  const { showAppsModal, inlineApp, handleManageApps, handleInlineApp, closeInlineApp, closeAppsModal } = useSidebarApps();
  const { quota: mailQuota } = useEmailStore();
  // In the desktop app the engine keeps the storage Files counts against: the ring shows the
  // same numbers as Settings > Files on this computer and Explorer.
  const filesQuota = useFilesSyncStore((s) => s.quota);
  const quota = useMemo(() => filesRingQuota(filesQuota) ?? mailQuota, [filesQuota, mailQuota]);
  const {
    currentPath,
    resources,
    isLoading,
    error,
    supportsFiles,
    selectedResources,
    uploadProgress,
    migrationProgress,
    clipboard,
    initClient,
    checkSupport,
    migrateLegacyFlatNodes,
    navigate,
    navigateByPath,
    refresh,
    createDirectory,
    uploadFiles,
    uploadFolder,
    deleteResource,
    deleteResources,
    renameResource,
    downloadResource,
    getImageUrl,
    getFileContent,
    createFile,
    duplicateResource,
    downloadResources,
    downloadZip,
    downloadToFolder,
    moveToFolderId,
    moveNode,
    cutResources,
    copyResources,
    pasteResources,
    toggleSelect,
    clearSelection,
    setSelection,
    favorites,
    recentFiles,
    toggleFavorite,
    addRecentFile,
    revealNode,
    renameNode,
    deleteNode,
    downloadNode,
    removeRecentFile,
    cancelUpload,
    undoLastAction,
    lastAction,
    shareResource,
    openSharedNode,
    trashResources,
    trashNode,
    restoreResources,
    purgeResources,
    emptyTrash,
  } = useFileStore();

  const isMobile = useIsMobile();
  const isEmbedded = useIsEmbedded();
  // Mountain View's desktop chrome: its top bar in place of the left rail.
  const mvShell = useMountainViewShell(isEmbedded);
  // The account the files client was last initialised for (`undefined` = never).
  // Tracked so a Pro-shell account switch re-initialises instead of showing the
  // previous account's files until a manual Home click.
  const initedAccountRef = useRef<string | null | undefined>(undefined);
  const filesBootstrapRef = useRef(false);

  // Back at the choice of accounts by the user's own click: nothing opens by itself then.
  const [choosingLogin, setChoosingLogin] = useState(false);

  const ask = useAskForDrive();
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<string | null>(null);
  // A file with no preview and no editor: its icon, size and Download (pim-16).
  const [infoFile, setInfoFile] = useState<string | null>(null);
  // A file opened from the search results.
  const [foundFile, setFoundFile] = useState<FoundFile | null>(null);
  // The names in the list as shown: sorted, without hidden files and what the search leaves out.
  const [listedNames, setListedNames] = useState<string[]>([]);
  const documents = useFilesDocuments(refresh);
  const wopiStatus = useWopiStatus(filesEnabled);
  const isOfficeEditable = useCallback((name: string) => canWopiOpen(wopiStatus, name), [wopiStatus]);
  return { linkSegments, t, tPc, skeleton, tSidebar, tShell, tDeepLink, filesEnabled, isAuthenticated, logout, client, activeAccountId, getClientForAccount, accounts, showAppsModal, inlineApp, handleManageApps, handleInlineApp, closeInlineApp, closeAppsModal, mailQuota, filesQuota, quota, currentPath, resources, isLoading, error, supportsFiles, selectedResources, uploadProgress, migrationProgress, clipboard, initClient, checkSupport, migrateLegacyFlatNodes, navigate, navigateByPath, refresh, createDirectory, uploadFiles, uploadFolder, deleteResource, deleteResources, renameResource, downloadResource, getImageUrl, getFileContent, createFile, duplicateResource, downloadResources, downloadZip, downloadToFolder, moveToFolderId, moveNode, cutResources, copyResources, pasteResources, toggleSelect, clearSelection, setSelection, favorites, recentFiles, toggleFavorite, addRecentFile, revealNode, renameNode, deleteNode, downloadNode, removeRecentFile, cancelUpload, undoLastAction, lastAction, shareResource, openSharedNode, trashResources, trashNode, restoreResources, purgeResources, emptyTrash, isMobile, isEmbedded, mvShell, initedAccountRef, filesBootstrapRef, choosingLogin, setChoosingLogin, ask, previewImage, setPreviewImage, previewFile, setPreviewFile, infoFile, setInfoFile, foundFile, setFoundFile, listedNames, setListedNames, documents, wopiStatus, isOfficeEditable };
}

export type FilesShell = ReturnType<typeof useFilesShell>;
