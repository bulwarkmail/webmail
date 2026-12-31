"use client";

import { dragOwner, markDrag } from "@/lib/drag-origin";
import { useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo } from "react";
import { useMarqueeSelection } from "./use-marquee-selection";
import { SharedWithMe } from "./shared-with-me";
import { useTranslations } from "next-intl";
import {
  Upload, FolderPlus, Download, Trash2, Pencil, Copy, Clipboard, Scissors, Info, Pin, PinOff,
  FilePlus, CopyPlus, AlertCircle, FolderUp, Eye, FolderOpen,
  RefreshCw, Star, StarOff, CheckSquare, File, RotateCcw, FolderInput, ExternalLink, UserPlus, TrashX, CalendarPlus, Share, CursorText,
} from "@/components/icons";
import { useIsFullDesktop, useIsMobile, useMediaQuery } from "@/hooks/use-media-query";
import { flagFormat, usePersistedState } from "@/hooks/use-persisted-state";
import { usePaneWidth } from "@/hooks/use-pane-width";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useKeepFileOffline } from "@/hooks/use-keep-file-offline";
import { useRegisterCommands } from "@/lib/command-registry";
import { useDocumentPlaces, type DocumentPlaceEntry } from "@/hooks/use-document-places";
import { formatShortcutCombo } from "@/lib/shortcut-keys";
import { FloatingCreateButton } from "@/components/ui/floating-button";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { MenuGroups, MoreActionsSubMenu } from "@/components/ui/more-actions-submenu";
import { FilesAccountChoice } from "@/components/files/files-account-choice";
import { cn } from "@/lib/cn";
import type { AccountEntry } from "@/stores/account-store";
import type { AskInPlace } from "@/components/ui/ask-in-place";
import { useRowAsk } from "@/components/ui/ask-in-place";
import { NewFileMenuItem, formatLabel, newFileChoices } from "@/components/files/new-file-menu";
import { UploadConflictLine } from "@/components/files/upload-conflict-line";
import type { UploadConflictQuestion } from "@/components/files/upload-conflict-dialog";
import { useFilesNaming } from "@/components/files/use-files-naming";
import { FolderPickerDialog } from "@/components/files/folder-picker-dialog";
import { fileNameProblem } from "@/lib/file-name-rules";
import { EmptyFolder, NoSearchResults } from "@/components/files/file-empty-state";
import { FileSearchResults } from "@/components/files/file-search-results";
import { useFileSearch, type FoundFile } from "@/components/files/use-file-search";
import { wordMatcher } from "@/lib/word-matcher";
import { PluginFileSearchResults, usePluginFileSearchResults } from "@/components/files/plugin-file-search-results";
import { EmptyState } from "@/components/ui/empty-state";
import { isImageFile } from "@/components/files/file-icons";
import { useFilesSettings } from "@/components/files/files-settings";
import { FilesSidebar, type CreateKind } from "@/components/files/files-sidebar";
import { FilesHeader, type Crumb, type SortDir, type SortKey, type ViewMode } from "@/components/files/files-header";
import { FileGridView, FileListView, type FileItemHandlers } from "@/components/files/file-views";
import { FileDetailsPanel } from "@/components/files/file-details-panel";
import { SelectionBar, SelectionPaneRow, type SelectionAction } from "@/components/ui/selection-pane";
import { INTERNAL_DRAG_TYPE, isInternalDrag, readDraggedNames } from "@/components/files/file-item-parts";
import { ResizeHandle } from "@/components/layout/resize-handle";
import { AppMain } from "@/components/layout/app-landmarks";
import { useIsEmbedded } from "@/hooks/use-is-embedded";
import { useOwnsKeyboard } from "@/hooks/use-pane-context";
import { useMountainViewShell } from "@/hooks/use-mountain-view-shell";
import { EdgeDrawer } from "@/components/layout/edge-drawer";
import { getDroppedFilesAndFolders } from "@/lib/webdav/drop-utils";
import { isFilePreviewable } from "@/lib/file-preview";
import type { FileAppAction } from "@/lib/files-app-actions";
import { useAppSidePanel } from "@/components/plugins/app-side-panel";
import { MAX_SIDE_PANEL_FILES } from "@/lib/plugin-sandbox/assistant/f.types";
import { KeepOnDeviceMenuItem, ShowInFolderMenuItem } from "@/components/files-sync/files-sync-item";
import { resourceToView, useFileStore, deletesToTrash, isSharedFilesPage, sharedFilePages, type FileResource } from "@/stores/file-store";
import { TRASH_LOCATION, TRASH_PATH, isTrashLocation } from "@/lib/files-trash";
import { PluginActions, usePluginActions } from "@/components/plugins/plugin-actions";
import { toast } from "@/stores/toast-store";
import { ShareCollectionDialog } from "@/components/settings/share-collection-dialog";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { FileNodeRights } from "@/lib/jmap/types";
import { mayEditContent } from "@/lib/jmap/filenode-rights";
import type { FileResourceView } from "@/lib/plugin-types";
import { isAppShortcutBlocked, isArrowKeyWidgetTarget } from "@/lib/keyboard";
import { isSingleKeyShortcutOff } from "@/lib/single-key-shortcuts";
import { useDesktopCommands } from "@/lib/desktop/commands";
import { FilesListingSkeleton } from "@/components/boot-skeleton/files-skeleton";

const NO_FORMATS: string[] = [];

interface ClipboardState {
  mode: "cut" | "copy";
  ids: string[];
  names: string[];
}

interface FileBrowserProps {
  /** The page's question, drawn in the row, the selection's bar or pane, or above the trash. */
  ask?: AskInPlace;
  /** The question about a name an upload found taken. */
  uploadQuestion?: UploadConflictQuestion | null;
  currentPath: string;
  resources: FileResource[];
  isLoading: boolean;
  error: string | null;
  selectedResources: Set<string>;
  uploadProgress: { name: string; loaded: number; total: number; current: number; totalFiles: number } | null;
  clipboard: ClipboardState | null;
  /** Why what was cut or copied can't be pasted here (it is another login's). */
  pasteBlocked?: string;
  onNavigate: (path: string, resourceId?: string | null) => void;
  /** The ones that save a name resolve with why they couldn't, or null. */
  onCreateFolder: (name: string, parentId?: string | null) => Promise<string | null | void>;
  /** What the app itself does with a file: "Import into contacts…" and the like (pim-p2-7). */
  appActionFor?: (resource: FileResource) => { kind: FileAppAction; label: string; onRun: () => void } | null;
  /** `into`: a folder of the one in view, when files are dropped on its row. */
  onUploadFiles: (files: File[], into?: FileResource) => Promise<void>;
  onUploadFolder: (files: File[], into?: FileResource) => Promise<void>;
  onCancelUpload: () => void;
  /** Delete: into the trash, or for good when in the trash or a shared drive. `at`: where that asks. */
  onDelete: (name: string, at?: string) => Promise<void>;
  onBatchDelete: (names: string[], at?: string) => Promise<void>;
  /** In the trash: put items back where they came from. */
  onRestore?: (names: string[]) => Promise<void>;
  /** In the trash: delete everything in it for good. */
  onEmptyTrash?: (at?: string) => void;
  onRename: (oldName: string, newName: string) => Promise<string | null | void>;
  onDownload: (name: string) => Promise<void>;
  onBatchDownload: (names: string[]) => Promise<void>;
  /** Download items by id as one zip, e.g. a folder. */
  onDownloadZip?: (ids: string[], zipName: string) => Promise<void>;
  /**
   * Folders saved into a folder on this computer instead of a zip (#1810),
   * where the browser can ask for one. Called straight from the click: the
   * folder picker needs the user's action.
   */
  onDownloadToFolder?: (ids: string[]) => void;
  onRefresh: () => Promise<void>;
  onToggleSelect: (name: string) => void;
  onClearSelection: () => void;
  onSetSelection: (names: Set<string>) => void;
  onCut: (names: string[]) => void;
  onCopy: (names: string[]) => void;
  onPaste: () => Promise<void>;
  /** Move listed items into a folder by id (null = the root). */
  onMoveTo: (names: string[], targetId: string | null) => Promise<void>;
  /** Move a folder of the tree, which need not be listed, into a folder. */
  onMoveNode?: (id: string, targetId: string | null) => Promise<void>;
  onPreviewImage: (name: string) => void;
  onPreviewFile: (name: string) => void;
  /** WOPI document editing (#425): whether a file can open in the document editor. */
  isOfficeEditable?: (name: string) => boolean;
  onEditFile?: (name: string) => void;
  /** Opens a PDF or an image in a tab or window of its own; false where its preview opens over the page. */
  onOpenElsewhere?: (resource: FileResource) => boolean;
  /** Opens a document, a PDF or an image in the place its menu names. */
  onOpenAt?: (resource: FileResource, options: DocumentPlaceEntry["options"]) => void;
  /** "New file": empty text, or a blank document of a format in `newFileFormats`. */
  onCreateFile: (name: string, parentId?: string | null) => Promise<string | null | void>;
  /** Document formats a WOPI editor can create besides .txt (#1393). */
  newFileFormats?: string[];
  onDuplicate: (name: string) => Promise<void>;
  getImageUrl: (name: string) => Promise<string>;
  /** The names in the list, in the order shown, whenever that changes. */
  onListed?: (names: string[]) => void;
  favorites: string[];
  recentFiles: { name: string; id: string; timestamp: number }[];
  onToggleFavorite: (path: string) => void;
  /** Open a recently used file wherever it now lives. */
  onOpenRecent: (id: string) => void;
  /** Open what the search found outside the list. */
  onOpenFound?: (found: FoundFile) => void;
  /** Sidebar actions on items that need not be in the open folder. */
  onRenameNode: (id: string, newName: string) => Promise<string | null | void>;
  onDeleteNode: (id: string, name: string, at?: string) => Promise<void>;
  onDownloadNode: (id: string) => Promise<void>;
  /** A device policy turned downloads off (Organisation > Devices): every download action goes. */
  downloadsOff?: boolean;
  onRevealNode: (id: string) => Promise<void>;
  onRemoveRecent: (id: string) => void;
  /** Pro shell only: all connected accounts surfaced as top-level folders at the root. */
  accountFolders?: AccountEntry[];
  onSelectAccount?: (accountId: string) => void;
  /** Pro shell only: when true, the root is a pure account picker - hide the file tools and don't render a regular listing. */
  accountPickerMode?: boolean;
  /** Pro shell only: label of the currently-attached account, shown as a breadcrumb segment after the root. */
  accountLabel?: string | null;
  /** The login whose files these are, where it is chosen here (the tabs layout). */
  accountId?: string | null;
  /** JMAP client for the browsing account, used by the share dialog to list principals. */
  client?: IJMAPClient | null;
  /** Files account id of the browsing account; used to exclude self from the share picker. */
  ownAccountId?: string | null;
  /** True when the server supports JMAP Sharing (principals); gates the Share action. */
  sharingEnabled?: boolean;
  /** Add/update/remove a principal's share on a node. Set null rights to revoke. */
  onShare?: (id: string, principalId: string, rights: FileNodeRights | null) => Promise<void>;
  /** A file with no preview and no editor: shows its icon, size and Download (pim-16). Left out: it downloads. */
  onShowFileInfo?: (name: string) => void;
  /** The desktop app can open this file in its program. */
  canOpenInApp?: (resource: FileResource) => boolean;
  onOpenInApp?: (resource: FileResource) => void;
  /** A principal was given access to a node they couldn't see before. */
  onShared?: (resource: FileResource, principalId: string) => void;
}

type MenuData = { kind: "item"; resource: FileResource } | { kind: "empty" } | { kind: "new" };

const SIDEBAR_DEFAULT_WIDTH = 256;

/** A folder's path ("/Documents/Taxes") from the folder list. */
function pathOfFolder(folders: FileResource[], folder: FileResource): string {
  const names = [folder.name];
  const byId = new Map(folders.map((f) => [f.id, f]));
  for (let cur = folder.parentId ? byId.get(folder.parentId) : undefined; cur && names.length < 64; cur = cur.parentId ? byId.get(cur.parentId) : undefined) {
    names.unshift(cur.name);
  }
  return "/" + names.join("/");
}

/** The account and folder on screen, for a drag of what is in it. */
function shownFolder(): string {
  const { currentAccountId, currentParentId, currentPath } = useFileStore.getState();
  return JSON.stringify([currentAccountId, currentParentId, currentPath]);
}

export function FileBrowser({
  ask,
  uploadQuestion,
  currentPath,
  resources,
  isLoading,
  error,
  selectedResources,
  uploadProgress,
  clipboard,
  pasteBlocked,
  onNavigate,
  onCreateFolder,
  onUploadFiles,
  onUploadFolder,
  onCancelUpload,
  onDelete,
  onBatchDelete,
  onRestore,
  onEmptyTrash,
  onRename,
  onDownload,
  onBatchDownload,
  onDownloadZip,
  onDownloadToFolder,
  onRefresh,
  onToggleSelect,
  onClearSelection,
  onSetSelection,
  onCut,
  onCopy,
  onPaste,
  onMoveTo,
  onMoveNode,
  onPreviewImage,
  onPreviewFile,
  isOfficeEditable,
  onEditFile,
  onOpenElsewhere,
  onOpenAt,
  onCreateFile,
  newFileFormats = NO_FORMATS,
  onDuplicate,
  getImageUrl,
  onListed,
  favorites,
  recentFiles,
  onToggleFavorite,
  onOpenRecent,
  onOpenFound,
  onRenameNode,
  onDeleteNode,
  onDownloadNode,
  downloadsOff = false,
  onRevealNode,
  onRemoveRecent,
  accountFolders,
  onSelectAccount,
  accountPickerMode,
  accountLabel,
  accountId,
  client,
  ownAccountId,
  sharingEnabled,
  onShare,
  onShowFileInfo,
  canOpenInApp,
  onOpenInApp,
  appActionFor,
  onShared,
}: FileBrowserProps) {
  const t = useTranslations("files");
  const tMenu = useTranslations("menuAudit");
  const tUx = useTranslations("ux_pim_files");
  const fileNameRules = useMemo(() => client?.getFileNameRules?.() ?? null, [client]);
  const validateFileName = useCallback((name: string) => {
    const problem = fileNameProblem(name, fileNameRules);
    if (!problem) return null;
    switch (problem.kind) {
      case "chars": return t("name_forbidden_chars", { chars: problem.chars });
      case "control": return t("name_control_chars");
      case "tooLong": return t("name_too_long");
      case "reserved": return t("name_reserved");
    }
  }, [fileNameRules, t]);

  // ---- Store-derived state ---------------------------------------------------
  const storeClient = useFileStore((s) => s.client);
  const sharedRoots = useFileStore((s) => s.sharedRoots);
  const loadSharedRoots = useFileStore((s) => s.loadSharedRoots);
  const allFolders = useFileStore((s) => s.allFolders);
  const hasListed = useFileStore((s) => s.hasListed);
  const currentParentId = useFileStore((s) => s.currentParentId);
  const pathStack = useFileStore((s) => s.pathStack);
  const trashCount = useFileStore((s) => s.trashCount);
  // The trash lists deleted items: they can be restored, previewed or
  // deleted for good, nothing else.
  const inTrash = isTrashLocation(currentParentId);
  useEffect(() => {
    if (storeClient) void loadSharedRoots();
  }, [storeClient, loadSharedRoots]);

  // ---- Settings --------------------------------------------------------------
  const [settings, updateSettings] = useFilesSettings();
  const [sortKey, setSortKey] = useState<SortKey>(() => settings.defaultSortKey);
  const [sortDir, setSortDir] = useState<SortDir>(() => settings.defaultSortDir);
  // A new default order (Settings > Files, another device) applies at once.
  useEffect(() => {
    setSortKey(settings.defaultSortKey);
    setSortDir(settings.defaultSortDir);
  }, [settings.defaultSortKey, settings.defaultSortDir]);
  const viewMode: ViewMode = settings.defaultViewMode;
  // The toggle and Settings > Files edit the same preference.
  const handleViewModeChange = useCallback((mode: ViewMode) => updateSettings({ defaultViewMode: mode }), [updateSettings]);
  const handleToggleShowHidden = useCallback(() => updateSettings({ showHiddenFiles: !settings.showHiddenFiles }), [updateSettings, settings.showHiddenFiles]);
  const iconOptions = useMemo(() => ({
    showIcons: settings.showIcons,
    coloredIcons: settings.coloredIcons,
    showThumbnails: settings.showThumbnails,
  }), [settings.showIcons, settings.coloredIcons, settings.showThumbnails]);

  // ---- Layout ----------------------------------------------------------------
  // Below the full desktop the sidebar opens over the page.
  const isFullDesktop = useIsFullDesktop();
  const isNarrow = !isFullDesktop;
  const isMobile = useIsMobile();
  const touch = useMediaQuery("(pointer: coarse)") && isMobile;
  const [narrowSidebarOpen, setNarrowSidebarOpen] = useState(false);
  const closeNarrowSidebar = useCallback(() => setNarrowSidebarOpen(false), []);
  useEffect(() => { if (!isNarrow) setNarrowSidebarOpen(false); }, [isNarrow]);
  useEffect(() => { setNarrowSidebarOpen(false); }, [currentPath]);
  // Anything picked in the drawer closes it (R7).
  const fromDrawer = <A extends unknown[], R>(action: (...args: A) => R) => (...args: A): R => {
    setNarrowSidebarOpen(false);
    return action(...args);
  };
  const sidebarPane = usePaneWidth("files-sidebar-width", { initial: SIDEBAR_DEFAULT_WIDTH, min: 180, max: 400 });
  const [showDetails, setShowDetails] = usePersistedState("files-show-details", false, flagFormat);
  const toggleDetails = useCallback((open?: boolean) => setShowDetails((v) => open ?? !v), [setShowDetails]);

  // ---- Dialogs and transient UI ---------------------------------------------
  const [shareTargetId, setShareTargetId] = useState<string | null>(null);
  // "Move to…": listed items by name, or a folder of the tree by id.
  const [moveTarget, setMoveTarget] = useState<{ names: string[] } | { folder: FileResource } | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [focusedName, setFocusedName] = useState<string | null>(null);
  // The cursor outline follows a click or the arrow keys, but goes away once
  // the clicked item is deselected; while the keyboard is in use it stays.
  const [keyboardNav, setKeyboardNav] = useState(false);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const dragDepth = useRef(0);
  const anchorName = useRef<string | null>(null);
  const menu = useContextMenu<MenuData>();
  const tOffline = useTranslations("offlineStorage");
  const { keptOffline, canKeepOffline, toggleKeptOffline } = useKeepFileOffline(client);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const scrollAreaRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSearchQuery("");
    setFocusedName(null);
    anchorName.current = null;
    if (scrollAreaRef.current) scrollAreaRef.current.scrollTop = 0;
  }, [currentPath]);

  // ---- Upload progress, shown as a toast like every other notice ----------------
  const uploadToastId = useRef<string | null>(null);
  const cancelUploadRef = useRef(onCancelUpload);
  cancelUploadRef.current = onCancelUpload;
  useEffect(() => {
    if (!uploadProgress) {
      if (uploadToastId.current) toast.dismiss(uploadToastId.current);
      uploadToastId.current = null;
      return;
    }
    const progress = uploadProgress.total > 0 ? uploadProgress.loaded / uploadProgress.total : null;
    const title = uploadProgress.totalFiles > 1
      ? t("uploading_count", { current: uploadProgress.current, total: uploadProgress.totalFiles })
      : t("uploading");
    const message = progress === null ? uploadProgress.name : `${uploadProgress.name} · ${Math.round(progress * 100)}%`;
    if (uploadToastId.current) {
      // Closing the toast only hides it; the upload carries on.
      toast.update(uploadToastId.current, { title, message, progress });
    } else {
      uploadToastId.current = toast.progress(title, {
        message,
        progress,
        action: { label: t("cancel"), onClick: () => cancelUploadRef.current() },
      });
    }
  }, [uploadProgress, t]);
  useEffect(() => () => {
    if (uploadToastId.current) toast.dismiss(uploadToastId.current);
  }, []);

  // ---- Sharing ---------------------------------------------------------------
  // A node is shareable when the server supports JMAP Sharing, the viewer owns
  // it (not a shared-with-me node), and holds the mayShare right. Without
  // myRights a folder counts as allowed and a file doesn't: Stalwart 1.x takes
  // shares on folders only and gives files no rights of their own, while 0.16
  // reports them for files too.
  const canShare = useCallback((r: FileResource | null | undefined): boolean =>
    !!(sharingEnabled && onShare && client && r && !r.isShared && !r.isSymlink && (r.myRights?.mayShare ?? r.isDirectory)),
    [sharingEnabled, onShare, client]);
  const mayEdit = useCallback((file: FileResource): boolean =>
    mayEditContent(file, file.parentId === null ? null : allFolders.find((f) => f.id === file.parentId)),
    [allFolders]);
  // Files have content to preview, open, download or duplicate. Folders and
  // symlinks don't: a symlink row only supports rename, move and delete.
  const hasContent = useCallback((name: string): boolean => {
    const r = resources.find((res) => res.name === name);
    return !!r && !r.isDirectory && !r.isSymlink;
  }, [resources]);
  // Looked up by id so the dialog shows the shares as they change. A folder
  // shared from the tree is usually not in the listing, so fall back to it.
  const shareTarget = shareTargetId
    ? resources.find((r) => r.id === shareTargetId) ?? allFolders.find((r) => r.id === shareTargetId) ?? null
    : null;

  // Whether the user may add items to the folder on screen. Nothing can be
  // put on a page listing files shared on their own.
  const currentFolder = currentParentId ? allFolders.find((f) => f.id === currentParentId) : null;
  const canCreate = !accountPickerMode && !isSharedFilesPage(currentParentId) && !inTrash
    && (currentFolder?.myRights?.mayAddChildren ?? true);

  // ---- Listing ---------------------------------------------------------------
  const displayResources = useMemo(() => {
    // In the trash the date column is when an item was deleted.
    let list = inTrash
      ? resources.map((r) => (r.trash?.deletedAt ? { ...r, lastModified: r.trash.deletedAt } : r))
      : resources;
    if (!settings.showHiddenFiles) list = list.filter((r) => !r.name.startsWith("."));
    if (searchQuery) {
      const matches = wordMatcher(searchQuery);
      list = list.filter((r) => matches(r.name));
    }
    return [...list].sort((a, b) => {
      // Folders always first
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      let cmp = 0;
      switch (sortKey) {
        case "name":
          cmp = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
          break;
        case "size":
          cmp = a.contentLength - b.contentLength;
          break;
        case "modified":
          cmp = new Date(a.lastModified || 0).getTime() - new Date(b.lastModified || 0).getTime();
          break;
      }
      if (cmp === 0) cmp = a.name.localeCompare(b.name);
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [resources, inTrash, settings.showHiddenFiles, searchQuery, sortKey, sortDir]);
  useEffect(() => { onListed?.(displayResources.map((r) => r.name)); }, [displayResources, onListed]);

  // Folders other principals shared with the user, listed at the root next to
  // the user's own (#1181).
  const sharedAtRoot = useMemo(() => {
    if (currentPath !== "/" || accountPickerMode) return [];
    const matches = wordMatcher(searchQuery);
    return sharedRoots.filter((r) => r.isDirectory && matches(r.name));
  }, [currentPath, accountPickerMode, sharedRoots, searchQuery]);
  // Files shared on their own are listed on one page per owner.
  const sharedPagesAtRoot = useMemo(() => {
    if (currentPath !== "/" || accountPickerMode) return [];
    const matches = wordMatcher(searchQuery);
    return sharedFilePages(sharedRoots)
      .map((page) => ({ ...page, name: t("shared_files_from", { name: page.ownerName }) }))
      .filter((page) => matches(page.name));
  }, [currentPath, accountPickerMode, sharedRoots, searchQuery, t]);

  // What plugins find for the search bar's text in the open folder
  // (onProvideFileSearchResults), shown above the list. Not in the trash
  // or the account picker, where the bar filters nothing a plugin knows.
  const searchFolder = useMemo(() => ({ id: currentParentId ?? null, path: currentPath }), [currentParentId, currentPath]);
  const pluginSearch = usePluginFileSearchResults(searchQuery, searchFolder, !inTrash && !accountPickerMode);
  const pluginSearchSpeaks = pluginSearch.results.length > 0 || pluginSearch.pending;

  // The folders below and what is inside files, shown under the list.
  const listedIds = useMemo(() => new Set([...displayResources, ...sharedAtRoot].map((r) => r.id)), [displayResources, sharedAtRoot]);
  const login = useFileStore((s) => s.currentAccountId);
  const fileSearch = useFileSearch({
    query: searchQuery, client: storeClient, login, folderId: currentParentId, listed: listedIds, resources,
    showHidden: settings.showHiddenFiles, enabled: !inTrash && !accountPickerMode,
  });
  const fileSearchSpeaks = fileSearch.named.length > 0 || fileSearch.inside.length > 0 || fileSearch.pending || fileSearch.failed;

  const pathOf = useCallback((r: FileResource) => (currentPath === "/" ? `/${r.name}` : `${currentPath}/${r.name}`), [currentPath]);
  const starredPaths = useMemo(() => new Set(favorites), [favorites]);
  const cutNames = useMemo(() => new Set(clipboard?.mode === "cut" ? clipboard.names : []), [clipboard]);
  const selectedList = useMemo(() => displayResources.filter((r) => selectedResources.has(r.name)), [displayResources, selectedResources]);
  const singleSelected = selectedList.length === 1 ? selectedList[0] : null;
  // What plugins see of the selection (file-actions, file-preview-section).
  const selectedViews = useMemo(() => selectedList.map((r) => resourceToView(r, currentPath)), [selectedList, currentPath]);

  // The plugin side panel (app-side-panel), with the selected files and the
  // open folder. It shares its place with the details panel: opening it
  // folds the details, and while the details are open it steps aside here
  // only (the other views keep it as the user left it).
  const sidePanelContext = useMemo(() => ({
    ...(selectedViews.length > 0 ? { files: selectedViews.slice(0, MAX_SIDE_PANEL_FILES), fileCount: selectedViews.length } : {}),
    folder: { id: currentParentId ?? null, path: currentPath },
  }), [selectedViews, currentParentId, currentPath]);
  const sidePanel = useAppSidePanel({ view: "files", context: sidePanelContext, hidden: showDetails, onOpen: () => toggleDetails(false) });
  // Both stored open (the details here, the panel in any view): once the
  // panel shows here the details fold, so the two never sit side by side.
  const sidePanelDocks = sidePanel.docks;
  const sidePanelWanted = sidePanel.wantsOpen;
  const sidePanelSettled = useRef(false);
  useEffect(() => {
    if (sidePanelSettled.current || !sidePanelDocks) return;
    sidePanelSettled.current = true;
    if (showDetails && sidePanelWanted) toggleDetails(false);
  }, [sidePanelDocks, sidePanelWanted, showDetails, toggleDetails]);

  // ---- Breadcrumbs -----------------------------------------------------------
  const crumbs: Crumb[] = useMemo(() => {
    const segments = currentPath.split("/").filter(Boolean);
    // Inside a folder someone shared with the user, the trail starts there.
    const insideShared = !!pathStack[1]?.id?.includes(":");
    const list: Crumb[] = [{ id: null, name: insideShared ? t("shared_with_me") : t("my_files"), path: "/" }];
    if (inTrash) return [...list, { id: TRASH_LOCATION, name: t("trash"), path: TRASH_PATH }];
    segments.forEach((name, i) => {
      list.push({ id: pathStack[i + 1]?.id ?? null, name, path: "/" + segments.slice(0, i + 1).join("/") });
    });
    return list;
  }, [currentPath, pathStack, inTrash, t]);
  const folderName = crumbs[crumbs.length - 1].name;
  const folderNameRef = useRef(folderName);
  folderNameRef.current = folderName;

  const navigateCrumb = useCallback((crumb: Crumb) => {
    if (crumb.path === "/") {
      // Pro shell: the root detaches the account and returns to the picker.
      onNavigate("/");
      return;
    }
    if (crumb.id) onNavigate(crumb.path, crumb.id);
    else onNavigate(crumb.path);
  }, [onNavigate]);

  const navigateUp = useCallback(() => {
    if (crumbs.length < 2) return;
    const parent = crumbs[crumbs.length - 2];
    // Pro shell: going up from a top folder lands on the account's root, not
    // back on the account picker.
    if (parent.path === "/" && accountLabel) onNavigate("/", "__account_root__");
    else if (parent.path === "/") onNavigate("/", null);
    else navigateCrumb(parent);
  }, [crumbs, accountLabel, onNavigate, navigateCrumb]);

  // The focused item went (Del, moved away): the focus goes to the one now in its place,
  // as in Explorer, not to the whole list, which drew a frame round everything (pim-p3-17).
  const shownNamesRef = useRef<{ path: string; names: string[] }>({ path: "", names: [] });
  useLayoutEffect(() => {
    const before = shownNamesRef.current;
    const names = displayResources.map((r) => r.name);
    shownNamesRef.current = { path: currentPath, names };
    // Another folder opened: nothing went from this one.
    if (before.path !== currentPath || !focusedName || names.includes(focusedName)) return;
    const was = before.names.indexOf(focusedName);
    const active = document.activeElement;
    if (was === -1 || (active && active !== document.body)) return;
    const next = names[Math.min(was, names.length - 1)];
    if (!next) return;
    setFocusedName(next);
    anchorName.current = next;
    onSetSelection(new Set([next]));
    scrollAreaRef.current?.querySelector<HTMLElement>(`[data-resource="${CSS.escape(next)}"]`)?.focus({ preventScroll: true });
  }, [displayResources, currentPath, focusedName, onSetSelection]);

  const placesOf = useDocumentPlaces();
  // ---- Opening ---------------------------------------------------------------
  const openResource = useCallback((resource: FileResource) => {
    // A symlink has nothing to open (Stalwart 1.0).
    if (resource.isSymlink) return;
    // A deleted folder is restored before it is opened; a deleted file can be looked at.
    if (resource.trash && (resource.isDirectory || !isFilePreviewable(resource.name))) return;
    if (resource.isDirectory) {
      onNavigate(pathOf(resource), resource.id);
    } else if (isOfficeEditable?.(resource.name) && onEditFile) {
      onEditFile(resource.name);
    } else if (onOpenElsewhere?.(resource)) {
      return;
    } else if (isImageFile(resource.name)) {
      onPreviewImage(resource.name);
    } else if (isFilePreviewable(resource.name)) {
      onPreviewFile(resource.name);
    } else if (onShowFileInfo) {
      onShowFileInfo(resource.name);
    } else {
      void onDownload(resource.name);
    }
  }, [onNavigate, pathOf, isOfficeEditable, onEditFile, onOpenElsewhere, onPreviewImage, onPreviewFile, onShowFileInfo, onDownload]);

  const previewResource = useCallback((resource: FileResource) => {
    if (isImageFile(resource.name)) onPreviewImage(resource.name);
    else onPreviewFile(resource.name);
  }, [onPreviewImage, onPreviewFile]);

  // Where a deleted item came from, as its row's tooltip in the trash.
  const trashNote = useCallback((r: FileResource): string | undefined => {
    if (!r.trash) return undefined;
    const from = r.trash.fromParentId;
    const folder = from ? allFolders.find((f) => f.id === from) : null;
    const path = from === null ? t("my_files") : folder ? pathOfFolder(allFolders, folder) : null;
    return path ? t("deleted_from", { folder: path }) : undefined;
  }, [allFolders, t]);

  // ---- Selection -------------------------------------------------------------
  const selectRange = useCallback((from: string, to: string, additive: boolean) => {
    const names = displayResources.map((r) => r.name);
    const a = names.indexOf(from);
    const b = names.indexOf(to);
    if (a === -1 || b === -1) return;
    const next = additive ? new Set(selectedResources) : new Set<string>();
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) next.add(names[i]);
    onSetSelection(next);
  }, [displayResources, selectedResources, onSetSelection]);

  const handleSelectClick = useCallback((resource: FileResource, e: React.MouseEvent) => {
    setFocusedName(resource.name);
    setKeyboardNav(false);
    if (e.shiftKey && anchorName.current) {
      selectRange(anchorName.current, resource.name, e.ctrlKey || e.metaKey);
      return;
    }
    anchorName.current = resource.name;
    if (e.ctrlKey || e.metaKey) {
      onToggleSelect(resource.name);
    } else {
      onSetSelection(new Set([resource.name]));
    }
  }, [selectRange, onToggleSelect, onSetSelection]);

  const handleToggleSelect = useCallback((resource: FileResource) => {
    anchorName.current = resource.name;
    setFocusedName(resource.name);
    setKeyboardNav(false);
    onToggleSelect(resource.name);
  }, [onToggleSelect]);

  const selectAllVisible = useCallback(() => {
    onSetSelection(new Set(displayResources.map((r) => r.name)));
  }, [displayResources, onSetSelection]);

  const allSelected = displayResources.length > 0 && selectedList.length === displayResources.length;
  const someSelected = selectedList.length > 0;

  // ---- Deleting --------------------------------------------------------------
  // Where a delete for good asks. Named after the login and folder too: ids repeat from
  // login to login, and a yes must not count for what is listed there.
  const placeOf = useCallback((kind: "row" | "pane" | "bar" | "trash", id = "") => `${kind}:${login}|${currentParentId}|${id}`, [login, currentParentId]);
  const treePlace = (id: string) => `tree:${login}|${id}`;
  // After what is selected: another item ticked takes the question away.
  const selectionId = useMemo(() => selectedList.map((r) => r.id).sort().join("\n"), [selectedList]);
  // The side pane carries the selection on the full desktop, unless a plugin's panel holds that place.
  const paneCarriesSelection = !isNarrow && !sidePanel.open;
  const deleteNames = useCallback((names: string[], from?: string) => {
    const one = names.length === 1 ? displayResources.find((r) => r.name === names[0]) : undefined;
    const at = from ?? (one ? placeOf("row", one.id) : placeOf(paneCarriesSelection ? "pane" : "bar", selectionId));
    if (names.length === 1) void onDelete(names[0], at);
    else if (names.length > 1) void onBatchDelete(names, at);
  }, [onDelete, onBatchDelete, displayResources, placeOf, paneCarriesSelection, selectionId]);
  const rowOfName = useCallback((name: string) => scrollAreaRef.current?.querySelector<HTMLElement>(`[data-resource="${CSS.escape(name)}"]`), []);
  // Null while nothing is asked there.
  const askedInRow = useRowAsk(ask ?? null, (at) => {
    const listed = displayResources.find((r) => placeOf("row", r.id) === at);
    if (listed) return rowOfName(listed.name);
    const folder = allFolders.find((f) => treePlace(f.id) === at);
    return folder && document.querySelector<HTMLElement>(`[data-folder-id="${CSS.escape(folder.id)}"] [data-folder-open]`);
  });

  // ---- Naming ----------------------------------------------------------------
  const { startNew, startRename, startRenameInTree, listField, treeField } = useFilesNaming({
    resources, listed: displayResources, allFolders, currentParentId, folderName, iconOptions, tiles: viewMode === "grid",
    validate: validateFileName, onCreateFolder, onCreateFile, onRename, onRenameNode, onNamed: setFocusedName, rowOf: rowOfName,
  });

  const downloadNames = useCallback((names: string[]) => {
    const items = names.map((n) => resources.find((r) => r.name === n)).filter((r): r is FileResource => !!r && !r.isSymlink);
    // Folders come as one zip, with any files picked next to them.
    if (onDownloadZip && items.some((r) => r.isDirectory)) {
      const zipName = items.length === 1 ? items[0].name : folderNameRef.current;
      void onDownloadZip(items.map((r) => r.id), `${zipName}.zip`);
      return;
    }
    const files = names.filter(hasContent);
    if (files.length === 1) void onDownload(files[0]);
    else if (files.length > 1) void onBatchDownload(files);
  }, [resources, hasContent, onDownload, onBatchDownload, onDownloadZip]);

  // ---- Drag and drop ---------------------------------------------------------
  const moveNames = useCallback((names: string[], targetId: string | null) => {
    void onMoveTo(names, targetId);
  }, [onMoveTo]);

  // Files from outside dropped on a folder's row go into that folder (pim-p2-6).
  const uploadIntoRef = useRef<(files: File[], asFolder: boolean, into: FileResource) => Promise<void>>(async () => {});
  uploadIntoRef.current = async (files, asFolder, into) => {
    if (files.length === 0) return;
    if (asFolder) await onUploadFolder(files, into);
    else await onUploadFiles(files, into);
  };
  const takesFilesFromOutside = useCallback((e: React.DragEvent, resource: FileResource) =>
    resource.isDirectory && !resource.isSymlink && canCreate && !isInternalDrag(e) && Array.from(e.dataTransfer.types ?? []).includes("Files"), [canCreate]);

  // Files are dragged by name, which means a file only in its own folder.
  const itemDragProps = useCallback((resource: FileResource) => ({
    draggable: !touch && !inTrash,
    onDragStart: (e: React.DragEvent) => {
      const names = selectedResources.has(resource.name) ? [...selectedResources] : [resource.name];
      e.dataTransfer.setData(INTERNAL_DRAG_TYPE, JSON.stringify(names));
      markDrag(e.dataTransfer, shownFolder());
      e.dataTransfer.effectAllowed = "move";
    },
    onDragOver: (e: React.DragEvent) => {
      if (takesFilesFromOutside(e, resource)) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setDropTarget(resource.name);
        return;
      }
      if (!resource.isDirectory || !isInternalDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "move";
      setDropTarget(resource.name);
    },
    onDragLeave: () => setDropTarget((cur) => (cur === resource.name ? null : cur)),
    onDrop: (e: React.DragEvent) => {
      if (takesFilesFromOutside(e, resource)) {
        e.preventDefault();
        e.stopPropagation();
        setDropTarget(null);
        dragDepth.current = 0;
        setIsDraggingFiles(false);
        const transfer = e.dataTransfer;
        void getDroppedFilesAndFolders(transfer).then(({ files, hasDirectories }) => uploadIntoRef.current(files, hasDirectories, resource));
        return;
      }
      if (!resource.isDirectory || !isInternalDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setDropTarget(null);
      if (dragOwner(e.dataTransfer) !== shownFolder()) {
        toast.error(t("move_error"));
        return;
      }
      const names = readDraggedNames(e).filter((n) => n !== resource.name);
      if (names.length > 0) moveNames(names, resource.id);
    },
  }), [touch, inTrash, selectedResources, moveNames, takesFilesFromOutside, t]);

  const runUpload = useCallback(async (files: File[], asFolder: boolean) => {
    if (files.length === 0) return;
    if (asFolder) await onUploadFolder(files);
    else await onUploadFiles(files);
  }, [onUploadFiles, onUploadFolder]);

  const handleContentDragEnter = useCallback((e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files") || !canCreate) return;
    e.preventDefault();
    dragDepth.current += 1;
    setIsDraggingFiles(true);
  }, [canCreate]);
  const handleContentDragOver = useCallback((e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files") || !canCreate) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }, [canCreate]);
  const handleContentDragLeave = useCallback((e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setIsDraggingFiles(false);
  }, []);
  const handleContentDrop = useCallback(async (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files") || !canCreate) return;
    e.preventDefault();
    dragDepth.current = 0;
    setIsDraggingFiles(false);
    const { files, hasDirectories } = await getDroppedFilesAndFolders(e.dataTransfer);
    await runUpload(files, hasDirectories);
  }, [canCreate, runUpload]);

  const handleInputChange = (asFolder: boolean) => async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    await runUpload(files, asFolder);
  };

  // ---- Marquee (rubber-band) selection ----------------------------------------
  const { marquee, handleMarqueeMouseDown } = useMarqueeSelection({ scrollAreaRef, touch, selectedResources, onClearSelection, onSetSelection });

  // ---- Keyboard ----------------------------------------------------------------
  const moveFocus = useCallback((delta: number, extend: boolean) => {
    const names = displayResources.map((r) => r.name);
    if (names.length === 0) return;
    const current = focusedName ? names.indexOf(focusedName) : -1;
    const base = current === -1 ? (delta > 0 ? -1 : names.length) : current;
    const nextIndex = Math.max(0, Math.min(names.length - 1, base + delta));
    const name = names[nextIndex];
    setFocusedName(name);
    setKeyboardNav(true);
    if (extend && anchorName.current) {
      selectRange(anchorName.current, name, false);
    } else {
      anchorName.current = name;
      onSetSelection(new Set([name]));
    }
    // Real focus, not just a ring: screen readers follow DOM focus and read
    // the item (WCAG 4.1.2). Each item is a roving tab stop.
    const el = scrollAreaRef.current?.querySelector<HTMLElement>(`[data-resource="${CSS.escape(name)}"]`);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView?.({ block: "nearest" });
  }, [displayResources, focusedName, selectRange, onSetSelection]);

  // Columns in the grid's file section, for Up/Down.
  const gridColumns = useCallback((): number => {
    const area = scrollAreaRef.current;
    if (!area || !focusedName) return 1;
    const el = area.querySelector(`[data-resource="${CSS.escape(focusedName)}"]`);
    const row = el?.parentElement;
    if (!row) return 1;
    const tops = Array.from(row.children).map((c) => (c as HTMLElement).offsetTop);
    return Math.max(1, tops.filter((top) => top === tops[0]).length);
  }, [focusedName]);

  // Edit > Search files in the desktop app's menus, and File > New folder… and Upload files… (pim-p3-18).
  useDesktopCommands({
    "edit.search": () => searchInputRef.current?.focus(),
    "file.newFolder": () => { if (canCreate) startNew({ kind: "folder" }); },
    "file.uploadFiles": () => { if (canCreate) fileInputRef.current?.click(); },
  }, { "edit.search": !accountPickerMode, "file.newFolder": canCreate, "file.uploadFiles": canCreate });

  // Behind another Pro tab these keys are not for Files: Delete there moved the
  // files selected here to the trash, out of sight.
  const ownsKeyboard = useOwnsKeyboard();
  useEffect(() => {
    if (!ownsKeyboard) return;
    const handler = (e: KeyboardEvent) => {
      if (isAppShortcutBlocked(e)) return;
      if (shareTargetId || moveTarget) return;
      // A preview, editor or confirmation is open on top of the list.
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      if (accountPickerMode) return;
      const mod = e.ctrlKey || e.metaKey;
      const selected = selectedList.map((r) => r.name);

      // "/" as in Mail and Contacts; Ctrl/⌘+F as in a file manager.
      if ((mod && e.key.toLowerCase() === "f") || (e.key === "/" && !mod && !e.altKey && !isSingleKeyShortcutOff(e))) {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if (mod && e.key.toLowerCase() === "a") {
        e.preventDefault();
        selectAllVisible();
        return;
      }
      if (inTrash && (mod || e.key === "F2") && ["c", "x", "v", "f2"].includes(e.key.toLowerCase())) return;
      if (mod && e.key.toLowerCase() === "c" && selected.length > 0) {
        if (window.getSelection()?.toString()) return;
        e.preventDefault();
        onCopy(selected);
        return;
      }
      if (mod && e.key.toLowerCase() === "x" && selected.length > 0) {
        e.preventDefault();
        onCut(selected);
        return;
      }
      if (mod && e.key.toLowerCase() === "v" && clipboard) {
        e.preventDefault();
        void onPaste();
        return;
      }
      if (mod && e.key.toLowerCase() === "v" && pasteBlocked) {
        e.preventDefault();
        toast.info(pasteBlocked);
        return;
      }
      if (e.key === "Escape") {
        // The folder drawer is the innermost layer; it closes itself (R8).
        if (narrowSidebarOpen) return;
        // The details panel over the list closes first (innermost layer, R8).
        if (showDetails && isNarrow) toggleDetails(false);
        else if (searchQuery) setSearchQuery("");
        else if (selected.length > 0) onClearSelection();
        return;
      }
      // Backspace deletes too, as in Mail (⌘⌫ on a Mac); Alt+↑ goes up.
      if ((e.key === "Delete" || e.key === "Backspace") && selected.length > 0) {
        e.preventDefault();
        deleteNames(selected);
        return;
      }
      if (e.key === "F2" && singleSelected) {
        e.preventDefault();
        startRename(singleSelected);
        return;
      }
      // Enter opens the selected item, or the one Tab put the focus on.
      const enterTarget = singleSelected
        ?? (selected.length === 0 && focusedName && (e.target as HTMLElement | null)?.dataset?.resource === focusedName
          ? displayResources.find((r) => r.name === focusedName) ?? null
          : null);
      if (e.key === "Enter" && enterTarget) {
        e.preventDefault();
        openResource(enterTarget);
        return;
      }
      if (e.key === " " && focusedName) {
        e.preventDefault();
        onToggleSelect(focusedName);
        return;
      }
      if (e.altKey && e.key === "ArrowUp" && currentPath !== "/") {
        e.preventDefault();
        navigateUp();
        return;
      }
      // A slider, tabs or a menu keeps its own arrows; the files grid itself
      // is the widget these arrows belong to.
      const inOwnList = e.target instanceof Node && !!scrollAreaRef.current?.contains(e.target);
      if (e.key.startsWith("Arrow") && !inOwnList && isArrowKeyWidgetTarget(e)) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = viewMode === "grid" ? gridColumns() : 1;
        moveFocus(e.key === "ArrowDown" ? step : -step, e.shiftKey);
        return;
      }
      if (viewMode === "grid" && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
        e.preventDefault();
        const rtl = document.dir === "rtl";
        moveFocus((e.key === "ArrowRight") !== rtl ? 1 : -1, e.shiftKey);
        return;
      }
      if (e.key === "Home" || e.key === "End") {
        e.preventDefault();
        moveFocus(e.key === "Home" ? -Infinity : Infinity, e.shiftKey);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [
    ownsKeyboard, startRename, shareTargetId, moveTarget, accountPickerMode, selectedList, singleSelected, inTrash,
    showDetails, isNarrow, toggleDetails, narrowSidebarOpen,
    selectAllVisible, onCopy, onCut, onPaste, clipboard, pasteBlocked, searchQuery, onClearSelection, deleteNames, openResource,
    focusedName, onToggleSelect, currentPath, navigateUp, viewMode, gridColumns, moveFocus, displayResources,
  ]);

  // ---- Context menu ----------------------------------------------------------
  const openMenu = menu.openContextMenu;
  const openMenuFrom = menu.openContextMenuFrom;
  const openItemMenu = useCallback((e: React.MouseEvent, resource: FileResource) => {
    // Acting on an item outside the selection makes it the selection, like a
    // desktop file manager.
    if (!selectedResources.has(resource.name)) {
      onSetSelection(new Set([resource.name]));
      anchorName.current = resource.name;
    }
    setFocusedName(resource.name);
    setKeyboardNav(false);
    const target = e.currentTarget as HTMLElement | null;
    // The "..." button opens the menu under itself; a right-click at the pointer.
    if (e.type === "click" && target) openMenuFrom(target, { kind: "item", resource }, "end");
    else openMenu(e, { kind: "item", resource });
  }, [selectedResources, onSetSelection, openMenu, openMenuFrom]);

  const closeMenu = menu.closeContextMenu;
  const menuData = menu.contextMenu.data;
  const menuSelection = menuData?.kind === "item" && selectedResources.has(menuData.resource.name) && selectedResources.size > 1
    ? selectedList
    : menuData?.kind === "item" ? [menuData.resource] : [];

  // Items move within the own drive; a shared drive's folders are not in the picker.
  const canMove = !inTrash && !accountPickerMode && !currentParentId?.includes(":");

  const renderItemMenu = (resource: FileResource) => {
    if (inTrash) {
      const names = menuSelection.map((r) => r.name);
      const one = menuSelection.length === 1 ? menuSelection[0] : null;
      return (
        <>
          {onRestore && (
            <ContextMenuItem icon={RotateCcw} label={t("restore")} onClick={() => { closeMenu(); void onRestore(names); }} />
          )}
          {one && !one.isDirectory && !one.isSymlink && isFilePreviewable(one.name) && (
            <ContextMenuItem icon={Eye} label={t("preview")} onClick={() => { closeMenu(); previewResource(one); }} />
          )}
          {one && !one.isDirectory && !one.isSymlink && !downloadsOff && (
            <ContextMenuItem icon={Download} label={t("download")} onClick={() => { closeMenu(); void onDownload(one.name); }} />
          )}
          <ContextMenuSeparator />
          <ContextMenuItem icon={Trash2} label={t("delete_forever")} destructive onClick={() => { closeMenu(); deleteNames(names, placeOf("row", resource.id)); }} />
        </>
      );
    }
    if (menuSelection.length > 1) {
      const names = menuSelection.map((r) => r.name);
      const fileCount = menuSelection.filter((r) => !r.isDirectory && !r.isSymlink).length;
      const withFolders = !!onDownloadZip && menuSelection.some((r) => r.isDirectory);
      return (
        <>
          {canMove && (
            <ContextMenuItem icon={FolderInput} label={t("move_to")} onClick={() => { closeMenu(); setMoveTarget({ names }); }} />
          )}
          {(fileCount > 0 || withFolders) && !downloadsOff && (
            <ContextMenuItem
              icon={Download}
              label={withFolders ? t("download_zip") : t("download_count", { count: fileCount })}
              onClick={() => { closeMenu(); downloadNames(names); }}
            />
          )}
          {withFolders && onDownloadToFolder && !downloadsOff && (
            <ContextMenuItem
              icon={Download}
              label={t("download_to_folder")}
              onClick={() => { closeMenu(); onDownloadToFolder(menuSelection.filter((r) => !r.isSymlink).map((r) => r.id)); }}
            />
          )}
          <ContextMenuItem icon={Scissors} label={t("cut")} shortcut={formatShortcutCombo("Mod + X")} onClick={() => { closeMenu(); onCut(names); }} />
          {menuSelection.some((r) => !r.isSymlink) && (
            <ContextMenuItem icon={Copy} label={t("copy")} shortcut={formatShortcutCombo("Mod + C")} onClick={() => { closeMenu(); onCopy(names); }} />
          )}
          <ContextMenuSeparator />
          <ContextMenuItem icon={Trash2} label={t("delete_count", { count: names.length })} destructive onClick={() => { closeMenu(); deleteNames(names, placeOf("row", resource.id)); }} />
          <FilePluginMenuEntries files={menuSelection.map((r) => resourceToView(r, currentPath))} onRan={closeMenu} />
        </>
      );
    }
    const path = pathOf(resource);
    const starred = starredPaths.has(path);
    const isFile = !resource.isDirectory && !resource.isSymlink;
    const officeEditable = !!isOfficeEditable?.(resource.name);
    const places = isFile && onOpenAt ? placesOf({
      name: resource.name, type: resource.contentType, inEditor: officeEditable, readOnly: !mayEdit(resource),
    }) : [];
    const appAction = isFile ? appActionFor?.(resource) : null;
    // Details and Cut are always there, so More actions is never empty.
    const more = [
      places.map((entry) => (
        <ContextMenuItem key={entry.key} icon={entry.icon} label={entry.label} onClick={() => { closeMenu(); onOpenAt?.(resource, entry.options); }} testId={`files-open-${entry.key}`} />
      )),
      [
        isFile && <ContextMenuItem key="duplicate" icon={CopyPlus} label={t("duplicate")} onClick={() => { closeMenu(); void onDuplicate(resource.name); }} />,
        <ContextMenuItem key="cut" icon={Scissors} label={t("cut")} shortcut={formatShortcutCombo("Mod + X")} onClick={() => { closeMenu(); onCut([resource.name]); }} />,
        !resource.isSymlink && <ContextMenuItem key="copy" icon={Copy} label={t("copy")} shortcut={formatShortcutCombo("Mod + C")} onClick={() => { closeMenu(); onCopy([resource.name]); }} />,
      ],
      [
        <KeepOnDeviceMenuItem
          key="keep"
          nodeId={resource.id}
          onRan={closeMenu}
          fallback={canKeepOffline(resource) && (
            <ContextMenuItem
              icon={keptOffline.has(resource.id) ? PinOff : Pin}
              label={keptOffline.has(resource.id) ? tOffline("unpin") : tOffline("keep_offline")}
              onClick={() => { closeMenu(); void toggleKeptOffline(resource); }}
            />
          )}
        />,
        resource.isDirectory && onDownloadToFolder && !downloadsOff && (
          <ContextMenuItem key="download-to" icon={Download} label={t("download_to_folder")} onClick={() => { closeMenu(); onDownloadToFolder([resource.id]); }} />
        ),
        <ContextMenuItem key="details" icon={Info} label={t("details")} onClick={() => { closeMenu(); toggleDetails(true); }} />,
        <ShowInFolderMenuItem key="show-in" nodeId={resource.id} onRan={closeMenu} />,
      ],
    ];
    return (
      <>
        {/* The folder tree's menu has the same order. */}
        <MenuGroups
          groups={[
            [
              resource.isDirectory && <ContextMenuItem key="open" icon={FolderOpen} label={t("open")} onClick={() => { closeMenu(); openResource(resource); }} />,
              isFile && isFilePreviewable(resource.name) && (
                <ContextMenuItem key="preview" icon={Eye} label={t("preview")} onClick={() => { closeMenu(); previewResource(resource); }} />
              ),
              isFile && officeEditable && onEditFile && (
                <ContextMenuItem key="edit" icon={mayEdit(resource) ? Pencil : File} label={t(mayEdit(resource) ? "office_edit" : "open")} onClick={() => { closeMenu(); onEditFile(resource.name); }} />
              ),
              // Neither previewed nor edited here: Open shows what there is (pim-16).
              isFile && !isFilePreviewable(resource.name) && !(officeEditable && onEditFile) && onShowFileInfo && (
                <ContextMenuItem key="info" icon={File} label={t("open")} onClick={() => { closeMenu(); onShowFileInfo(resource.name); }} />
              ),
              isFile && canOpenInApp?.(resource) && onOpenInApp && (
                <ContextMenuItem key="app" icon={ExternalLink} label={tUx("open_in_app")} onClick={() => { closeMenu(); onOpenInApp(resource); }} />
              ),
              appAction && (
                <ContextMenuItem
                  key="app-action"
                  icon={appAction.kind === "import-mail" ? Upload : appAction.kind === "add-calendar" ? CalendarPlus : UserPlus}
                  label={appAction.label}
                  onClick={() => { closeMenu(); appAction.onRun(); }}
                />
              ),
            ],
            [
              <ContextMenuItem key="rename" icon={CursorText} label={t("rename")} shortcut="F2" onClick={() => { closeMenu(); startRename(resource); }} />,
              canMove && <ContextMenuItem key="move" icon={FolderInput} label={t("move_to")} onClick={() => { closeMenu(); setMoveTarget({ names: [resource.name] }); }} />,
              resource.isDirectory && !resource.isShared && (
                <ContextMenuItem key="star" icon={starred ? StarOff : Star} label={starred ? t("unstar") : t("star")} onClick={() => { closeMenu(); onToggleFavorite(path); }} />
              ),
              canShare(resource) && (
                <ContextMenuItem key="share" icon={Share} label={tMenu("files_share")} onClick={() => { closeMenu(); setShareTargetId(resource.id); }} />
              ),
              resource.isDirectory && onDownloadZip && !downloadsOff && (
                <ContextMenuItem key="zip" icon={Download} label={t("download_zip")} onClick={() => { closeMenu(); downloadNames([resource.name]); }} />
              ),
              isFile && !downloadsOff && (
                <ContextMenuItem key="download" icon={Download} label={t("download")} onClick={() => { closeMenu(); void onDownload(resource.name); }} />
              ),
            ],
            [<MoreActionsSubMenu key="more"><MenuGroups groups={more} /></MoreActionsSubMenu>],
            [<ContextMenuItem key="delete" icon={Trash2} label={t("delete")} shortcut="Del" destructive onClick={() => { closeMenu(); deleteNames([resource.name]); }} />],
          ]}
        />
        <FilePluginMenuEntries
          files={[resourceToView(resource, currentPath)]}
          mimeType={resource.isDirectory ? "" : resource.contentType}
          onRan={closeMenu}
        />
      </>
    );
  };

  const newItems = (
    <>
      <ContextMenuItem icon={Upload} label={tMenu("files_upload_files")} onClick={() => { closeMenu(); fileInputRef.current?.click(); }} />
      <ContextMenuItem icon={FolderUp} label={tMenu("files_upload_folder")} onClick={() => { closeMenu(); folderInputRef.current?.click(); }} />
      <ContextMenuSeparator />
      <ContextMenuItem icon={FolderPlus} label={tMenu("files_new_folder")} onClick={() => { closeMenu(); startNew({ kind: "folder" }); }} />
      <NewFileMenuItem formats={newFileFormats} onPick={(ext) => { closeMenu(); startNew({ kind: "file", ext }); }} />
    </>
  );

  const handlers: FileItemHandlers = useMemo(() => ({
    onSelectClick: handleSelectClick,
    onToggleSelect: handleToggleSelect,
    // A double-click's first click selected the file; opening it isn't choosing it, so the
    // toolbar stays the folder's own when the preview closes (pim-p3-11).
    onOpen: (r) => {
      if (!r.isDirectory) onSetSelection(new Set());
      openResource(r);
    },
    onContextMenu: openItemMenu,
    onDownload: downloadsOff ? undefined : (r) => void onDownload(r.name),
    onShare: (r) => setShareTargetId(r.id),
    canShare,
    dragProps: itemDragProps,
    // Tab onto an item: the arrows go on from there.
    onFocusItem: (r) => setFocusedName(r.name),
  }), [handleSelectClick, handleToggleSelect, openResource, onSetSelection, openItemMenu, onDownload, downloadsOff, canShare, itemDragProps]);

  const handleSort = useCallback((key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir(key === "name" ? "asc" : "desc");
    }
  }, [sortKey]);

  // A sidebar entry's "New folder" / "Upload" acts on that folder: open it first.
  const createIn = useCallback((path: string, id: string | null, kind: CreateKind, ext = "txt") => {
    if (id !== currentParentId) onNavigate(path, id);
    if (kind === "folder") startNew({ kind: "folder" }, id);
    else if (kind === "text") startNew({ kind: "file", ext }, id);
    else if (kind === "files") fileInputRef.current?.click();
    else folderInputRef.current?.click();
  }, [currentParentId, onNavigate, startNew]);

  // The line above the trash asks, so from the tree the trash opens first.
  const emptyTrash = onEmptyTrash && (() => {
    if (!inTrash) onNavigate(TRASH_PATH, TRASH_LOCATION);
    onEmptyTrash(`trash:${login}|${TRASH_LOCATION}|`);
  });

  // ---- Command palette ---------------------------------------------------------
  const tSidebar = useTranslations("sidebar");
  const tShell = useTranslations("shell");
  const isEmbedded = useIsEmbedded();
  // Mountain View's card holds the drawer, under its top bar.
  const mvShell = useMountainViewShell(isEmbedded);
  useRegisterCommands(tSidebar("files"), [
    { id: "upload-files", label: tMenu("files_upload_files"), icon: Upload, run: () => fileInputRef.current?.click(), when: () => canCreate },
    { id: "upload-folder", label: tMenu("files_upload_folder"), icon: FolderUp, run: () => folderInputRef.current?.click(), when: () => canCreate },
    { id: "new-folder", label: tMenu("files_new_folder"), icon: FolderPlus, run: () => startNew({ kind: "folder" }), when: () => canCreate },
    ...(newFileFormats.length === 0
      ? [{ id: "new-text-file", label: tMenu("files_new_text_file"), icon: FilePlus, run: () => startNew({ kind: "file", ext: "txt" }), when: () => canCreate }]
      : newFileChoices(newFileFormats).map((ext) => ({
        id: ext === "txt" ? "new-text-file" : `new-file-${ext}`, label: `${t("new_file")}: ${formatLabel(ext, t)}`, icon: FilePlus, run: () => startNew({ kind: "file", ext }), when: () => canCreate,
      }))),
    { id: "trash", label: t("trash"), icon: Trash2, run: () => onNavigate(TRASH_PATH, TRASH_LOCATION), when: () => !inTrash && !accountPickerMode },
    { id: "empty-trash", label: t("empty_trash"), icon: TrashX, run: () => emptyTrash?.(), when: () => inTrash && trashCount > 0 && !!onEmptyTrash },
    { id: "refresh", label: t("refresh"), icon: RefreshCw, run: () => void onRefresh() },
  ]);

  // ---- Rendering -------------------------------------------------------------
  const sidebar = !accountPickerMode && (
    <FilesSidebar
      onClose={isNarrow ? closeNarrowSidebar : undefined}
      accountId={accountId}
      onSelectAccount={onSelectAccount}
      currentParentId={currentParentId}
      currentPath={currentPath}
      allFolders={allFolders}
      sharedRoots={sharedRoots}
      favorites={favorites}
      recentFiles={recentFiles}
      canCreate={canCreate}
      onNavigate={onNavigate}
      onOpenRecent={onOpenRecent}
      newFileFormats={newFileFormats}
      onToggleFavorite={onToggleFavorite}
      onDropItems={moveNames}
      canShare={canShare}
      onShare={fromDrawer((r: FileResource) => setShareTargetId(r.id))}
      onCreateIn={fromDrawer(createIn)}
      onRenameFolder={startRenameInTree}
      nameField={treeField}
      question={(folder) => askedInRow(treePlace(folder.id), null)}
      onDownloadFolder={onDownloadZip && !downloadsOff ? (folder: FileResource) => void onDownloadZip([folder.id], `${folder.name}.zip`) : undefined}
      onMoveFolder={onMoveNode ? fromDrawer((folder: FileResource) => setMoveTarget({ folder })) : undefined}
      onDeleteFolder={(folder: FileResource) => {
        // Gone for good from a shared drive: its row asks, so the drawer stays.
        if (deletesToTrash(folder.id)) setNarrowSidebarOpen(false);
        void onDeleteNode(folder.id, folder.name, treePlace(folder.id));
      }}
      onRevealRecent={fromDrawer((id: string) => void onRevealNode(id))}
      onDownloadRecent={downloadsOff ? undefined : fromDrawer((id: string) => void onDownloadNode(id))}
      onRemoveRecent={onRemoveRecent}
      trashCount={trashCount}
      onOpenTrash={fromDrawer(() => onNavigate(TRASH_PATH, TRASH_LOCATION))}
      onEmptyTrash={emptyTrash ? fromDrawer(emptyTrash) : undefined}
      onDropToTrash={(names) => deleteNames(names)}
    />
  );

  const naming = !!listField;
  // The list that asked: the folder an upload was started in.
  const conflictLine = uploadQuestion && uploadQuestion.login === login && uploadQuestion.folderId === currentParentId ? uploadQuestion : null;
  const listShown = viewMode === "list" && !accountPickerMode && (displayResources.length > 0 || naming);

  const showEmpty = !naming && !isLoading && !error && displayResources.length === 0 && sharedAtRoot.length === 0 && sharedPagesAtRoot.length === 0;

  const listing = (() => {
    if (accountPickerMode) {
      return accountFolders && accountFolders.length > 0 && onSelectAccount ? (
        <FilesAccountChoice accounts={accountFolders} onSelect={onSelectAccount} />
      ) : (
        <div className="flex items-center justify-center h-full">
          <p className="text-sm text-muted-foreground">{t("no_accounts")}</p>
        </div>
      );
    }
    // Until the first listing is in, an empty list means "not loaded yet".
    if (!naming && (isLoading || !hasListed) && resources.length === 0) return <FilesListingSkeleton view={viewMode} />;
    // Plugins found something, or have not answered yet: the block above
    // speaks for the search, not "nothing matches".
    if (showEmpty && searchQuery && (pluginSearchSpeaks || fileSearchSpeaks)) return null;
    if (showEmpty && searchQuery) return <NoSearchResults query={searchQuery} namesOnly={inTrash || fileSearch.namesOnly} onClear={() => setSearchQuery("")} />;
    if (showEmpty && inTrash) {
      return <EmptyState icon={Trash2} title={t("trash_empty_title")} description={t("trash_empty_hint")} />;
    }
    if (showEmpty) {
      return (
        <EmptyFolder
          isRoot={currentPath === "/"}
          canCreate={canCreate}
          onUpload={() => fileInputRef.current?.click()}
          onCreateFolder={() => startNew({ kind: "folder" })}
        />
      );
    }
    const viewProps = {
      resources: displayResources,
      selected: selectedResources,
      focusedName: focusedName && (keyboardNav || selectedResources.has(focusedName)) ? focusedName : null,
      // The one item Tab lands on: the last one moved to, else the first.
      tabStopName: focusedName && displayResources.some((r) => r.name === focusedName)
        ? focusedName
        : displayResources[0]?.name ?? null,
      dropTarget,
      cutNames,
      starredPaths,
      pathOf,
      touch,
      iconOptions,
      getImageUrl,
      handlers,
      itemNote: inTrash ? trashNote : undefined,
      nameField: listField,
      question: (resource: FileResource) => askedInRow(placeOf("row", resource.id), null, "px-4"),
    };
    return (
      <>
        {(displayResources.length > 0 || naming) && (viewMode === "grid" ? (
          <FileGridView {...viewProps} />
        ) : (
          <FileListView
            {...viewProps}
            sortKey={sortKey}
            sortDir={sortDir}
            onSort={handleSort}
            allSelected={allSelected}
            someSelected={someSelected}
            onToggleAll={() => (allSelected ? onClearSelection() : selectAllVisible())}
            dateLabel={inTrash ? t("deleted") : undefined}
            pinned={conflictLine && <UploadConflictLine question={conflictLine} className="md:ps-11" />}
          />
        ))}
        {(sharedAtRoot.length > 0 || sharedPagesAtRoot.length > 0) && (
          <SharedWithMe
            folders={sharedAtRoot}
            pages={sharedPagesAtRoot}
            onOpen={(r) => onNavigate(`/${r.name}`, r.id)}
            iconOptions={iconOptions}
          />
        )}
      </>
    );
  })();

  // What can be done with the selection: one list, as the side pane's rows
  // and, where there is no side pane, the bar at the foot of the list.
  const selectionPane = ((): { primary: SelectionAction | null; actions: SelectionAction[]; del: (at: "pane" | "bar") => SelectionAction } | null => {
    if (selectedList.length === 0) return null;
    const names = selectedList.map((r) => r.name);
    const del = (at: "pane" | "bar"): SelectionAction => ({
      key: "delete", icon: Trash2, destructive: true, shortcut: "Del", keyshortcuts: "Delete", testId: "files-pane-delete",
      label: inTrash ? t("delete_forever") : selectedList.length > 1 ? t("delete_count", { count: names.length }) : t("delete"),
      onClick: () => deleteNames(names, placeOf(at, selectionId)),
    });
    if (inTrash) {
      return {
        primary: onRestore ? { key: "restore", icon: RotateCcw, label: t("restore"), onClick: () => void onRestore(names), testId: "files-pane-restore" } : null,
        actions: [], del,
      };
    }
    const move: SelectionAction | null = canMove ? { key: "move", icon: FolderInput, label: t("move_to"), onClick: () => setMoveTarget({ names }), testId: "files-pane-move" } : null;
    // Move to does Cut's job; where items can't move (a shared folder), Cut and Paste still can.
    const cut: SelectionAction | null = !canMove ? { key: "cut", icon: Scissors, label: t("cut"), shortcut: formatShortcutCombo("Mod + X"), onClick: () => onCut(names) } : null;
    const copy: SelectionAction | null = selectedList.some((r) => !r.isSymlink)
      ? { key: "copy", icon: Copy, label: t("copy"), shortcut: formatShortcutCombo("Mod + C"), onClick: () => onCopy(names), testId: "files-pane-copy" }
      : null;
    const one = singleSelected;
    if (!one) {
      const fileCount = selectedList.filter((r) => !r.isDirectory && !r.isSymlink).length;
      const withFolders = !!onDownloadZip && selectedList.some((r) => r.isDirectory);
      const downloadTo: SelectionAction | null = withFolders && onDownloadToFolder && !downloadsOff
        ? { key: "download-to", icon: Download, label: t("download_to_folder"), onClick: () => onDownloadToFolder(selectedList.filter((r) => !r.isSymlink).map((r) => r.id)) }
        : null;
      return {
        primary: (fileCount > 0 || withFolders) && !downloadsOff
          ? { key: "download", icon: Download, label: withFolders ? t("download_zip") : t("download_count", { count: fileCount }), onClick: () => downloadNames(names), testId: "files-pane-download" }
          : null,
        actions: [downloadTo, move, cut, copy].filter((a): a is SelectionAction => !!a), del,
      };
    }
    // One item: what opening means for it, then the rest in the context menu's order.
    const path = pathOf(one);
    const starred = starredPaths.has(path);
    const isFile = !one.isDirectory && !one.isSymlink;
    const primary: SelectionAction | null = one.isDirectory
      ? { key: "open", icon: FolderOpen, label: t("open"), onClick: () => openResource(one), testId: "files-pane-open" }
      : one.isSymlink ? null
        : isOfficeEditable?.(one.name) && onEditFile ? { key: "edit", icon: mayEdit(one) ? Pencil : File, label: t(mayEdit(one) ? "office_edit" : "open"), onClick: () => onEditFile(one.name), testId: "files-pane-edit" }
          : isFilePreviewable(one.name) ? { key: "preview", icon: Eye, label: t("preview"), onClick: () => previewResource(one), testId: "files-pane-preview" }
            : onShowFileInfo ? { key: "open", icon: File, label: t("open"), onClick: () => onShowFileInfo(one.name), testId: "files-pane-open" }
              : null;
    const appAction = isFile ? appActionFor?.(one) : null;
    const actions: (SelectionAction | null | false | undefined)[] = [
      isFile && !downloadsOff && { key: "download", icon: Download, label: t("download"), onClick: () => void onDownload(one.name), testId: "files-pane-download" },
      one.isDirectory && !!onDownloadZip && !downloadsOff && { key: "download", icon: Download, label: t("download_zip"), onClick: () => downloadNames([one.name]), testId: "files-pane-download" },
      one.isDirectory && !!onDownloadToFolder && !downloadsOff && { key: "download-to", icon: Download, label: t("download_to_folder"), onClick: () => onDownloadToFolder?.([one.id]) },
      isFile && !!canOpenInApp?.(one) && !!onOpenInApp && { key: "open-in-app", icon: ExternalLink, label: tUx("open_in_app"), onClick: () => onOpenInApp?.(one) },
      !!appAction && { key: "app-action", icon: appAction.kind === "import-mail" ? Upload : appAction.kind === "add-calendar" ? CalendarPlus : UserPlus, label: appAction.label, onClick: appAction.onRun },
      canShare(one) && { key: "share", icon: Share, label: tMenu("files_share"), onClick: () => setShareTargetId(one.id), testId: "files-pane-share" },
      one.isDirectory && !one.isShared && { key: "star", icon: starred ? StarOff : Star, label: starred ? t("unstar") : t("star"), onClick: () => onToggleFavorite(path) },
      canKeepOffline(one) && { key: "offline", icon: keptOffline.has(one.id) ? PinOff : Pin, label: keptOffline.has(one.id) ? tOffline("unpin") : tOffline("keep_offline"), onClick: () => void toggleKeptOffline(one) },
      { key: "rename", icon: CursorText, label: t("rename"), shortcut: "F2", onClick: () => startRename(one), testId: "files-pane-rename" },
      isFile && { key: "duplicate", icon: CopyPlus, label: t("duplicate"), onClick: () => void onDuplicate(one.name) },
      move, cut, copy,
    ];
    return { primary, actions: actions.filter((a): a is SelectionAction => !!a), del };
  })();
  const pluginMimeType = singleSelected ? (singleSelected.isDirectory ? "" : singleSelected.contentType) : undefined;
  const paneSelection = !!selectionPane && paneCarriesSelection && !accountPickerMode;
  const barSelection = !!selectionPane && !paneSelection && !accountPickerMode;

  const asking = (at: string, children: React.ReactNode, className?: string) => (ask ? ask.place(at, children, className) : children);
  const deleteRow = () => {
    if (!selectionPane) return null;
    const { key: _key, ...del } = selectionPane.del("pane");
    return <div>{asking(placeOf("pane", selectionId), <SelectionPaneRow {...del} />, "px-2")}</div>;
  };
  const detailsPanel = (showDetails || paneSelection) && !accountPickerMode && (
    <FileDetailsPanel
      resource={singleSelected}
      selection={selectedList}
      folderName={folderName}
      folderItems={displayResources}
      path={singleSelected ? pathOf(singleSelected) : currentPath}
      pluginFile={singleSelected ? selectedViews[0] : null}
      iconOptions={iconOptions}
      getImageUrl={getImageUrl}
      onClose={() => toggleDetails(false)}
      actions={selectionPane}
      deleteRow={deleteRow()}
      pluginRows={selectionPane && !inTrash ? <PluginActions surface="file-actions" variant="rows" context={{ files: selectedViews }} mimeType={pluginMimeType} /> : null}
      onClearSelection={onClearSelection}
      className={cn(
        "flex-shrink-0",
        isNarrow ? "absolute inset-y-0 end-0 z-30 w-80 max-w-[85%] shadow-xl" : "w-72",
      )}
    />
  );

  return (
    // Holds the drawer in a Pro pane and clips it there when closed.
    <div className="relative flex flex-1 min-h-0 overflow-hidden">
      {/* Folder sidebar: in flow on the full desktop; below it a drawer from
          the window's edge, over the app rail, as Mail's folders. */}
      {sidebar && (isNarrow ? (
        <EdgeDrawer
          open={narrowSidebarOpen}
          onClose={closeNarrowSidebar}
          contained={isEmbedded || mvShell}
          data-testid="files-sidebar-drawer"
          data-pane="sidebar"
          className="border-e border-border bg-secondary"
        >
          {sidebar}
        </EdgeDrawer>
      ) : (
        <>
          <div
            data-pane="sidebar"
            className={cn("border-e border-border flex-shrink-0", !sidebarPane.isResizing && "transition-[width] duration-300")}
            style={{ width: `${sidebarPane.width}px` }}
          >
            {sidebar}
          </div>
          <ResizeHandle
            pane="sidebar"
            {...sidebarPane.handleProps}
          />
        </>
      ))}

      <AppMain
        embedded={isEmbedded}
        heading={tShell("heading", { place: folderName, app: tSidebar("files") })}
        className="flex flex-col flex-1 min-w-0"
      >
        <FilesHeader
          crumbs={crumbs}
          accountLabel={accountLabel}
          onNavigateCrumb={navigateCrumb}
          onNavigateAccountRoot={() => onNavigate("/", "__account_root__")}
          onDropOnCrumb={moveNames}
          onMenuClick={isNarrow && sidebar ? () => setNarrowSidebarOpen((v) => !v) : undefined}
          menuOpen={narrowSidebarOpen}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchInputRef={searchInputRef}
          sortKey={sortKey}
          sortDir={sortDir}
          onSortChange={(key, dir) => { setSortKey(key); setSortDir(dir); }}
          viewMode={viewMode}
          onViewModeChange={handleViewModeChange}
          showHidden={settings.showHiddenFiles}
          onToggleShowHidden={handleToggleShowHidden}
          showDetails={showDetails}
          onToggleDetails={() => toggleDetails()}
          clipboardCount={clipboard?.names.length ?? 0}
          onPaste={() => void onPaste()}
          onRefresh={() => void onRefresh()}
          isLoading={isLoading}
          compact={isMobile}
          toolsHidden={accountPickerMode}
          selection={selectionPane ? { count: selectedList.length } : null}
          selectionBar={barSelection}
          create={canCreate && !inTrash && !accountPickerMode ? {
            onUpload: () => fileInputRef.current?.click(),
            newMenu: (close) => (
              <>
                <ContextMenuItem icon={FolderUp} label={tMenu("files_upload_folder")} onClick={() => { close(); folderInputRef.current?.click(); }} />
                <ContextMenuSeparator />
                <ContextMenuItem icon={FolderPlus} label={tMenu("files_new_folder")} onClick={() => { close(); startNew({ kind: "folder" }); }} />
                <NewFileMenuItem formats={newFileFormats} onPick={(ext) => { close(); startNew({ kind: "file", ext }); }} />
              </>
            ),
          } : null}
          // Only with something to empty: a greyed red button over an empty trash reads as broken.
          emptyTrash={inTrash && trashCount > 0 ? emptyTrash : undefined}
          panelToggle={sidePanel.toggle}
        />

        {error && (
          <div role="alert" className="mx-4 mt-3 px-3 py-2 rounded-md bg-destructive/10 text-destructive text-sm flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span className="flex-1">{error}</span>
            <Button variant="ghost" size="xs" className="text-destructive hover:text-destructive shrink-0" onClick={() => void onRefresh()}>
              <RefreshCw className="w-3.5 h-3.5 me-1" />
              {t("retry")}
            </Button>
          </div>
        )}

        {inTrash && asking(placeOf("trash"), null, "border-b border-border px-4")}

        <div ref={sidePanel.rowRef} className="relative flex flex-1 min-h-0">
          <div
            ref={scrollAreaRef}
            className="@container relative flex-1 min-w-0 overflow-y-auto max-md:pb-20"
            onMouseDown={handleMarqueeMouseDown}
            onContextMenu={(e) => {
              if (accountPickerMode || (e.target as HTMLElement).closest("[data-resource]")) return;
              menu.openContextMenu(e, { kind: "empty" });
            }}
            onClick={(e) => {
              // With a mouse, pressing on empty space already cleared the
              // selection, and the click that ends a drag-select lands here
              // too: clearing again would drop what was just selected.
              if (touch && e.target === e.currentTarget && selectedResources.size > 0) onClearSelection();
            }}
            onDragEnter={handleContentDragEnter}
            onDragOver={handleContentDragOver}
            onDragLeave={handleContentDragLeave}
            onDrop={handleContentDrop}
          >
            {conflictLine && !listShown && <div className="sticky top-0 z-10 bg-background"><UploadConflictLine question={conflictLine} /></div>}
            {!accountPickerMode && (
              <PluginFileSearchResults
                query={searchQuery.trim()}
                folder={searchFolder}
                results={pluginSearch.results}
                pending={pluginSearch.pending}
                client={client ?? null}
                onOpenFile={onOpenRecent}
              />
            )}
            {listing}
            <FileSearchResults
              search={fileSearch}
              quiet={pluginSearch.pending}
              touch={touch}
              iconOptions={iconOptions}
              onOpen={(found) => onOpenFound?.(found)}
              onShowInFolder={(id) => { setSearchQuery(""); void onRevealNode(id); }}
            />

            {marquee && (
              <div
                className="absolute border border-primary/50 bg-primary/10 pointer-events-none z-20 rounded-sm"
                style={{
                  left: Math.min(marquee.startX, marquee.currentX),
                  top: Math.min(marquee.startY, marquee.currentY),
                  width: Math.abs(marquee.currentX - marquee.startX),
                  height: Math.abs(marquee.currentY - marquee.startY),
                }}
              />
            )}
          </div>

          {isDraggingFiles && (
            <div className="absolute inset-2 z-30 rounded-xl border-2 border-dashed border-primary bg-primary/5 flex items-center justify-center pointer-events-none">
              <div className="text-center bg-background/90 rounded-lg px-5 py-4 shadow-sm">
                <Upload className="w-8 h-8 text-primary mx-auto mb-2" />
                <p className="text-sm font-medium">{t("drop_to_upload", { folder: folderName })}</p>
              </div>
            </div>
          )}

          {/* Over the list on a narrow pane: a backdrop that closes it, as for the drawer. */}
          {detailsPanel && isNarrow && (
            <div className="absolute inset-0 z-20 bg-black/30" aria-hidden onClick={() => toggleDetails(false)} />
          )}
          {detailsPanel}

          {isNarrow && canCreate && !selectionPane && (
            <FloatingCreateButton
              label={t("new")}
              aria-haspopup="menu"
              aria-expanded={menu.contextMenu.isOpen && menu.contextMenu.data?.kind === "new"}
              onClick={(e) => menu.openContextMenuFrom(e.currentTarget, { kind: "new" }, "end")}
            />
          )}

          {sidePanel.panel}
        </div>

        {/* No side pane for it (tablet, phone, a plugin's panel open): the selection's actions at the foot of the list. */}
        {barSelection && selectionPane && asking(placeOf("bar", selectionId), (
          <SelectionBar
            testId="files-selection-bar"
            count={t("selected_count", { count: selectedList.length })}
            primary={selectionPane.primary}
            actions={[...selectionPane.actions, selectionPane.del("bar")]}
            extraMenu={inTrash ? undefined : (close) => <PluginActions surface="file-actions" variant="menu" context={{ files: selectedViews }} mimeType={pluginMimeType} onRan={close} />}
            onClear={onClearSelection}
          />
        ), "border-t border-border px-4")}
      </AppMain>

      <input ref={fileInputRef} type="file" multiple className="hidden" onChange={handleInputChange(false)} />
      <input
        ref={folderInputRef}
        type="file"
        className="hidden"
        onChange={handleInputChange(true)}
        {...({ webkitdirectory: "", directory: "" } as React.InputHTMLAttributes<HTMLInputElement>)}
      />

      <ContextMenu ref={menu.menuRef} isOpen={menu.contextMenu.isOpen} position={menu.contextMenu.position} onClose={closeMenu}>
        {menuData?.kind === "item" && renderItemMenu(menuData.resource)}
        {menuData?.kind === "new" && newItems}
        {menuData?.kind === "empty" && (
          <>
            {canCreate && newItems}
            {(clipboard || pasteBlocked) && canCreate && (
              <>
                <ContextMenuSeparator />
                <ContextMenuItem icon={Clipboard} label={t("paste")} disabled={!clipboard} hint={clipboard ? undefined : pasteBlocked} shortcut={formatShortcutCombo("Mod + V")} onClick={() => { closeMenu(); void onPaste(); }} />
              </>
            )}
            <ContextMenuSeparator />
            {displayResources.length > 0 && (
              <ContextMenuItem icon={CheckSquare} label={t("select_all")} shortcut={formatShortcutCombo("Mod + A")} onClick={() => { closeMenu(); selectAllVisible(); }} />
            )}
            <ContextMenuItem icon={RefreshCw} label={t("refresh")} onClick={() => { closeMenu(); void onRefresh(); }} />
          </>
        )}
      </ContextMenu>

      <FolderPickerDialog
        isOpen={moveTarget !== null}
        onClose={() => setMoveTarget(null)}
        title={t("move_to_title")}
        confirmText={t("move_here")}
        folders={allFolders.filter((f) => !f.isShared && !f.id.includes(":"))}
        excludeIds={new Set(moveTarget && "folder" in moveTarget
          ? [moveTarget.folder.id]
          : (moveTarget?.names ?? []).map((n) => resources.find((r) => r.name === n)).filter((r) => r?.isDirectory).map((r) => r!.id))}
        currentId={moveTarget && "folder" in moveTarget ? moveTarget.folder.parentId ?? null : currentParentId}
        onPick={(targetId) => {
          if (!moveTarget) return;
          if ("folder" in moveTarget) void onMoveNode?.(moveTarget.folder.id, targetId);
          else void onMoveTo(moveTarget.names, targetId);
        }}
      />

      {shareTarget && client && onShare && (
        <ShareCollectionDialog
          client={client}
          kind="file"
          collectionName={shareTarget.name}
          shareWith={shareTarget.shareWith}
          ownAccountId={ownAccountId || ""}
          onShare={async (principalId, rights) => {
            const added = !!rights && !shareTarget.shareWith?.[principalId];
            await onShare(shareTarget.id, principalId, rights as FileNodeRights | null);
            // Someone new can see it now: offer to tell them (pim-26).
            if (added) onShared?.(shareTarget, principalId);
          }}
          onClose={() => setShareTargetId(null)}
        />
      )}
    </div>
  );
}

/** Plugin entries at the end of a file's menu, after a separator when there are any. */
function FilePluginMenuEntries({ files, mimeType, onRan }: { files: FileResourceView[]; mimeType?: string; onRan: () => void }) {
  const hasActions = usePluginActions("file-actions", { mimeType }).length > 0;
  if (!hasActions) return null;
  return (
    <>
      <ContextMenuSeparator />
      <PluginActions surface="file-actions" variant="menu" context={{ files }} mimeType={mimeType} onRan={onRan} />
    </>
  );
}
