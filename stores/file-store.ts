import { getOfflineHooks } from '@/lib/jmap/offline-hooks';
import { type OfflineClientRef } from '@/lib/jmap/offline-hooks';
import { create } from 'zustand';
import { registerAccountStore } from '@/lib/account-state-manager';
import { onSealedStorageBack } from '@/lib/app-lock/sealed-stores';
import { setFileSupportProbe } from '@/lib/file-support-probe';
import type { FileNodeListings, IJMAPClient } from '@/lib/jmap/client-interface';
import type { FileNode, FileNodeRights } from '@/lib/jmap/types';
import { fileNodeKind } from '@/lib/jmap/filenode-kind';
import { migrateLegacyFlatNodes } from '@/lib/files-legacy-migration';
import { fileNodeDepth } from '@/lib/jmap/filenode-depth';
import { jmapError } from '@/lib/jmap/core/errors';
import { splitScopedId } from '@/lib/jmap/scoped-ids';
import { aboutItem, folderDepthError } from '@/lib/file-errors';
import { imageBlobUrl } from '@/lib/file-preview';
import { fileHooks } from '@/lib/plugin-hooks';
import { fileToView } from '@/lib/plugin-projection';
import type { FileResourceView } from '@/lib/plugin-types';
import {
  TRASH_FOLDER_NAME, TRASH_LOCATION, TRASH_PATH, findTrashFolder, isTrashLocation, trashBatchName,
  trashSubtreeIds, trashedItems,
} from '@/lib/files-trash';
import { buildZip, planZip, saveBlob, type ZipProgress } from '@/lib/files-zip';
import { saveFilesToFolder, type FolderHandle, type FolderSaveResult } from '@/lib/attachments/save-to-folder';
import { downloadAllowed } from '@/lib/download-guard';
import { isFilesMigrated, keepFavorites, keepFilesMigrated, keepRecentFiles, readFileLists, takeOldLists, type RecentFile } from '@/lib/files-login-lists';
import { onAccountRemoved, useAccountStore } from '@/stores/account-store';
import {
  findUploadConflicts, type UploadConflict, type UploadConflictChoice, type UploadConflictResolver,
} from '@/lib/files-upload-conflicts';

export interface FileResource {
  id: string;
  name: string;
  serverName: string;
  isDirectory: boolean;
  // A symbolic link (Stalwart 1.0). Shown, renamed, moved and deleted like
  // any node, but it has no content and holds nothing, so it can't be opened.
  isSymlink?: boolean;
  contentType: string;
  contentLength: number;
  lastModified: string;
  blobId: string | null;
  parentId: string | null;
  // Sharing (RFC 9670). `shareWith` has entries when this node is shared out by
  // the current user; `myRights` describes what the viewer may do; `isShared`
  // marks nodes owned by another principal and surfaced under "Shared with me".
  myRights?: FileNodeRights;
  shareWith?: Record<string, FileNodeRights> | null;
  isShared?: boolean;
  ownerAccountId?: string;
  ownerName?: string;
  /** Set for an item in the trash: when it was deleted and where from (null: the root). */
  trash?: { deletedAt: string | null; fromParentId: string | null; batchId: string | null };
}

interface UploadProgress {
  name: string;
  loaded: number;
  total: number;
  current: number;
  totalFiles: number;
}

/**
 * What an upload batch did. A file the server refuses doesn't stop the rest;
 * it is listed here (by its path inside an uploaded folder) with the error.
 * `canceled` is set when the user stopped the batch.
 */
export interface UploadReport {
  uploaded: number;
  failed: { name: string; error: unknown }[];
  canceled: boolean;
  /** Left out because the name was taken and the user chose Skip. */
  skipped?: number;
}

export interface UploadOptions {
  /** Asked when a name is taken in the target folder; without it, new ones are numbered. */
  resolveConflicts?: UploadConflictResolver;
  /** A folder of the one in view, as when files are dropped on its row. Default: the folder in view. */
  into?: { id: string; name: string };
}

/** What was cut, without the items that have been moved; null when nothing is left. */
function withoutItems(clipboard: ClipboardState, moved: ReadonlySet<string>): ClipboardState | null {
  const left = <T>(list: T[]) => list.filter((_, i) => !moved.has(clipboard.ids[i]));
  const ids = left(clipboard.ids);
  if (ids.length === 0) return null;
  return {
    ...clipboard,
    ids,
    names: left(clipboard.names),
    serverNames: left(clipboard.serverNames),
    ...(clipboard.sourceParentIds ? { sourceParentIds: left(clipboard.sourceParentIds) } : {}),
    files: clipboard.files.filter(f => !moved.has(f.id)),
  };
}

/** Where an upload goes: the folder in view, or one of its folders (`into`), with what that folder holds. */
async function uploadTarget(
  state: Pick<FileState, 'currentParentId' | 'currentPath' | 'resources' | 'listByParentId'>,
  into: UploadOptions['into'],
): Promise<{ parentId: string | null; path: string; existing: FileResource[] }> {
  if (!into || into.id === state.currentParentId) {
    return { parentId: state.currentParentId, path: state.currentPath, existing: state.resources };
  }
  return { parentId: into.id, path: joinPath(state.currentPath, into.name), existing: await state.listByParentId(into.id) };
}

interface ClipboardState {
  /** The login the items were picked in: their ids name other files in another one. */
  login: string | null;
  mode: 'cut' | 'copy';
  ids: string[];
  names: string[];
  serverNames: string[];
  sourceParentId: string | null;
  /**
   * Cut: the folder each node was in, which an undo of the paste moves it
   * back to. Not always `sourceParentId`: a "Files from" page lists nodes of
   * folders the user can't open, and its own id names no folder.
   */
  sourceParentIds?: (string | null)[];
  sourcePath: string;
  /** The cut or copied items as plugins see them, taken when they were picked. */
  files: FileResourceView[];
}

export interface UndoAction {
  /** The login it was done in, and its client: an undo goes there, whichever login is on screen. */
  login: string | null;
  client: IJMAPClient;
  type: 'rename' | 'move';
  entries: { id: string; from: Partial<Pick<FileNode, 'name' | 'parentId'>>; to: Partial<Pick<FileNode, 'name' | 'parentId'>> }[];
  sourceParentId: string | null;
  /** A delete into the trash: the trash folder its items went into, removed on undo. */
  trashBatchId?: string;
  /** The paths of the folders it renamed or moved, whose stars go back with them. */
  paths?: PathChange[];
}

interface FileState {
  currentParentId: string | null;
  currentPath: string;
  pathStack: { id: string | null; name: string }[];
  resources: FileResource[];
  isLoading: boolean;
  error: string | null;
  supportsFiles: boolean | null;
  selectedResources: Set<string>;
  uploadProgress: UploadProgress | null;
  /** Progress of the one-time legacy flat-node migration; null when idle. */
  migrationProgress: { current: number; total: number } | null;
  client: IJMAPClient | null;
  /** Which connected account's files are being browsed. Pro shell only - null in single-account contexts. */
  currentAccountId: string | null;
  clipboard: ClipboardState | null;
  uploadAbortController: AbortController | null;
  /** The starred folders and recent files of the login being browsed. */
  favorites: string[];
  recentFiles: RecentFile[];
  lastAction: UndoAction | null;
  /** Top-level FileNodes shared with the user by other principals ("Shared with me"). */
  sharedRoots: FileResource[];
  /**
   * Every folder known from the last listing, for the folder tree. Each
   * listing already fetches the whole drive, so the tree is derived from it
   * instead of fetching again, and is current after every change.
   */
  allFolders: FileResource[];
  /** False until the first listing for the attached account has finished. */
  hasListed: boolean;
  /** How many items the trash holds, from the last listing. */
  trashCount: number;

  // Actions
  initClient: (client: IJMAPClient, accountId?: string | null) => void;
  /** Detach the current client and reset browse state. Used by the Pro shell to return to the cross-account picker. */
  clearClient: () => void;
  checkSupport: () => Promise<boolean>;
  /**
   * One-time upgrade of files created by older Bulwark builds, which encoded
   * the folder tree into flat node names with a Unicode separator. Reparents
   * those nodes into the real FileNode hierarchy. No-op once migrated.
   * Returns true if any node was migrated.
   */
  migrateLegacyFlatNodes: () => Promise<boolean>;
  navigate: (parentId: string | null, name?: string) => Promise<void>;
  navigateByPath: (path: string) => Promise<void>;
  navigateUp: () => Promise<void>;
  refresh: () => Promise<void>;
  createDirectory: (name: string) => Promise<void>;
  uploadFile: (file: File) => Promise<void>;
  uploadFiles: (files: File[], options?: UploadOptions) => Promise<UploadReport>;
  uploadFolder: (files: File[], options?: UploadOptions) => Promise<UploadReport>;
  cancelUpload: () => void;
  // Deletes, renames and moves resolve to false when a plugin stopped them
  // (onBeforeFileDelete / Rename / Move); nothing changed then.
  deleteResource: (name: string) => Promise<boolean>;
  deleteResources: (names: string[]) => Promise<boolean>;
  renameResource: (oldName: string, newName: string) => Promise<boolean>;
  downloadResource: (name: string) => Promise<void>;
  downloadResources: (names: string[]) => Promise<void>;
  /**
   * Download items by id as one zip built in the browser: files as they are,
   * folders with everything in them. Rejects with an AbortError when canceled.
   */
  downloadZip: (ids: string[], zipName: string, options?: { signal?: AbortSignal; onProgress?: (p: ZipProgress) => void }) => Promise<void>;
  /**
   * Download items by id into a folder on this computer (#1810), one file
   * at a time with the folders as they are: no zip to build in memory.
   * Null when the device policy turned downloads off. Rejects with an
   * AbortError when canceled.
   */
  downloadToFolder: (ids: string[], folder: FolderHandle, options?: { signal?: AbortSignal; onProgress?: (p: ZipProgress) => void }) => Promise<FolderSaveResult | null>;
  getImageUrl: (name: string) => Promise<string>;
  getFileContent: (name: string) => Promise<{ blob: Blob; contentType: string }>;
  /**
   * A new file in the open folder: empty text, or a copy of `template` (a
   * blank document, #1393). Resolves to the name it got, which differs from
   * `name` when the server renamed it to avoid a clash.
   */
  createFile: (name: string, template?: Blob) => Promise<string | null>;
  duplicateResource: (name: string) => Promise<void>;
  moveToFolder: (names: string[], targetFolder: string) => Promise<boolean>;
  moveToParent: (names: string[]) => Promise<boolean>;
  /** Move listed items into any folder by id (null = the root), e.g. a tree or breadcrumb drop. */
  moveToFolderId: (names: string[], targetId: string | null) => Promise<boolean>;
  /** Move any node by id into a folder (null = the root), e.g. a folder of the tree. */
  moveNode: (id: string, targetId: string | null) => Promise<boolean>;
  cutResources: (names: string[]) => void;
  copyResources: (names: string[]) => void;
  /** False when a plugin stopped it, or when the items were picked in another login. */
  pasteResources: () => Promise<boolean>;
  selectResource: (name: string | null) => void;
  toggleSelect: (name: string) => void;
  selectAll: () => void;
  clearSelection: () => void;
  setSelection: (names: Set<string>) => void;
  listPath: (path: string) => Promise<FileResource[]>;
  listByParentId: (parentId: string | null) => Promise<FileResource[]>;
  toggleFavorite: (path: string) => void;
  addRecentFile: (name: string, id: string) => void;
  /**
   * Open the folder holding a node and return the name the node is listed
   * under, or null when it is gone. `sharedFilesName` as for openSharedNode.
   */
  revealNode: (id: string, sharedFilesName: (ownerName: string) => string) => Promise<string | null>;
  /** Rename any node by id, e.g. a folder in the tree that is not listed. */
  renameNode: (id: string, newName: string) => Promise<boolean>;
  /** Delete any node by id; leaves the folder on screen if it was inside it. */
  deleteNode: (id: string) => Promise<boolean>;
  /**
   * Move items of the folder on screen into the trash; how many went (0 when
   * a plugin stopped it). Undo puts them back.
   */
  trashResources: (names: string[]) => Promise<number>;
  /** Move any node by id into the trash, like deleteNode. */
  trashNode: (id: string) => Promise<boolean>;
  /** Put items listed in the trash back where they came from (the root when that is gone). */
  restoreResources: (names: string[]) => Promise<number>;
  /** Delete items listed in the trash for good. */
  purgeResources: (names: string[]) => Promise<number>;
  /** Delete everything in the trash for good. */
  emptyTrash: () => Promise<void>;
  /** Download a file by id, wherever it lives. */
  downloadNode: (id: string) => Promise<void>;
  removeRecentFile: (id: string) => void;
  /** Takes back `action`, or the last one. False when there was nothing (left) to take back. */
  undoLastAction: (action?: UndoAction) => Promise<boolean>;
  /** Add, update (rights), or remove (rights=null) a principal's share on a node. */
  shareResource: (id: string, principalId: string, rights: FileNodeRights | null) => Promise<void>;
  /** Load the top-level nodes shared with the user by other principals. */
  loadSharedRoots: () => Promise<void>;
  /**
   * Open a node of a drive shared with the user, by the id the listings give
   * it ("<owner>:<id>"), or a shared-files page: a folder opens itself,
   * anything else the folder it is listed in. `sharedFilesName` titles an
   * owner's shared-files page. False when the node is gone or not shared.
   */
  openSharedNode: (id: string, sharedFilesName: (ownerName: string) => string) => Promise<boolean>;
}

// Whether a FileNode is a folder, by `nodeType` or else by having no content
// blob (see fileNodeKind). A `type` of "d" doesn't make one: older builds
// created "folders" as blob-backed files, which can't hold children (#379).
function isFolder(node: Pick<FileNode, 'nodeType' | 'blobId'>): boolean {
  return fileNodeKind(node) === 'directory';
}

// Direct children of a given parent in the FileNode hierarchy.
function childrenOf(nodes: FileNode[], parentId: string | null): FileNode[] {
  return nodes.filter(n => (n.parentId ?? null) === parentId);
}

// Nodes from a non-primary (shared) account are namespaced "accountId:nodeId"
// by listAllFileNodesAcrossAccounts(). JMAP ids never contain ':', so the
// separator unambiguously marks a node we're browsing inside a shared account.
function isCrossAccountId(id: string | null): boolean {
  return id != null && id.includes(':');
}

/** Every account's files, with the accounts that answered (by their nodes, for a client that doesn't say). */
async function listAcrossAccounts(client: IJMAPClient): Promise<{ nodes: FileNode[]; answered: Set<string> }> {
  if (typeof client.listAllFileNodesWithCoverage === 'function') {
    const { nodes, answeredAccountIds } = await client.listAllFileNodesWithCoverage();
    return { nodes, answered: new Set(answeredAccountIds) };
  }
  const nodes = await client.listAllFileNodesAcrossAccounts();
  return { nodes, answered: new Set(nodes.map(n => splitScopedId(n.id)?.accountId ?? '').filter(Boolean)) };
}

/** The shared accounts that offer files in this session, or null when the client can't say. */
function sharedFileAccountIds(client: IJMAPClient): Set<string> | null {
  if (typeof client.getSharedAccounts !== 'function') return null;
  return new Set(client.getSharedAccounts().filter(a => !a.isPrimary && a.capabilities.filenode).map(a => a.id));
}

// Files shared with the user on their own, outside any folder shared with
// them, have no folder to be listed in. Each owner's are listed on one page,
// "<owner>:*": JMAP ids never contain "*", so the page can't be taken for a
// node, and like the owner's nodes it counts as cross-account.
const SHARED_FILES = ':*';

/** The page listing the files `accountId` shares with the user outside any shared folder. */
export function sharedFilesLocation(accountId: string): string {
  return `${accountId}${SHARED_FILES}`;
}

function sharedFilesOwner(id: string | null): string | null {
  return id !== null && id.endsWith(SHARED_FILES) ? id.slice(0, -SHARED_FILES.length) : null;
}

/**
 * One page per owner who shares files on their own (outside any folder
 * shared with the user), from the shared roots, sorted by owner name.
 */
export function sharedFilePages(sharedRoots: FileResource[]): { id: string; ownerName: string }[] {
  const owners = new Map<string, string>();
  for (const r of sharedRoots) {
    if (!r.isDirectory && r.ownerAccountId) owners.set(r.ownerAccountId, r.ownerName || r.ownerAccountId);
  }
  return [...owners]
    .sort(([, a], [, b]) => a.localeCompare(b))
    .map(([accountId, ownerName]) => ({ id: sharedFilesLocation(accountId), ownerName }));
}

/** Whether a listing id is a page of files shared on their own, which takes no new items. */
export function isSharedFilesPage(id: string | null): boolean {
  return sharedFilesOwner(id) !== null;
}

/**
 * Whether a listing id is in a drive shared with the user: one of its
 * folders or a shared-files page. Those have no path under the user's own
 * root, so links name them by id.
 */
export function isSharedLocation(id: string | null): id is string {
  return isCrossAccountId(id);
}

/**
 * The listed file a deep link asks to preview. A link into a shared drive
 * that names the file itself by id (`?shared=<id>&preview=<name>`, from
 * search) is matched by that id: the "Files from" page listing it may hold
 * another file of the same name, and lists the two under numbered names. A
 * link that names the folder or page instead (`sharedId` is the listing on
 * screen, a permalink) and one into the own drive match the name the file has
 * in the listing.
 */
export function linkedPreviewResource(
  resources: FileResource[],
  link: { name: string; sharedId?: string },
  currentParentId: string | null,
): FileResource | undefined {
  return link.sharedId !== undefined && link.sharedId !== currentParentId
    ? resources.find(r => r.id === link.sharedId)
    : resources.find(r => r.name === link.name);
}

// A shared-files page lists files; nothing can be put into it, nor into the
// trash other than by deleting.
function assertCanAddTo(parentId: string | null): void {
  if (sharedFilesOwner(parentId) !== null) {
    throw jmapError('Nothing can be added to a list of shared files', { type: 'forbidden' });
  }
  if (isTrashLocation(parentId)) {
    throw jmapError('Nothing can be added to the trash', { type: 'forbidden' });
  }
}

/**
 * Whether what is deleted in a folder goes to the trash: in the user's own
 * drive. A drive someone shared has no trash of the user's, and what is
 * deleted there is gone.
 */
export function deletesToTrash(parentId: string | null): boolean {
  return !isCrossAccountId(parentId) && !isTrashLocation(parentId);
}

/** The trash folder, created on the first delete. */
async function ensureTrashFolder(client: IJMAPClient, nodes: FileNode[]): Promise<FileNode> {
  return findTrashFolder(nodes) ?? client.createFileDirectory(TRASH_FOLDER_NAME, null);
}

/** Remove the trash folders of deletes whose items have all left the trash. */
async function removeEmptyTrashBatches(client: IJMAPClient, gone: FileResource[]): Promise<void> {
  const batchIds = [...new Set(gone.map(r => r.trash?.batchId).filter((id): id is string => !!id))];
  if (batchIds.length === 0) return;
  const nodes = await client.listAllFileNodes();
  const empty = batchIds.filter(id => !nodes.some(n => n.parentId === id));
  if (empty.length > 0) await client.destroyFileNodes(empty);
}

/** Throw the first refusal when nothing of an update went through. */
function assertUpdated(result: { updated: string[]; notUpdated: Record<string, string> }): void {
  if (result.updated.length > 0) return;
  const [reason] = Object.values(result.notUpdated);
  throw jmapError(reason || 'The server refused the change', { type: 'forbidden' });
}

// The top of what other accounts share with the user: shared nodes whose
// parent the user can't open (none, or a folder not shared with them).
// Stalwart 1.0 also lists the owner's folders above a shared node
// (discoverableOnly); left in, the owner's top folder became the root and the
// shared folder sat somewhere below it.
function sharedRootsOf(nodes: FileNode[]): FileNode[] {
  const visible = nodes.filter(n => !n.discoverableOnly);
  const ids = new Set(visible.map(n => n.id));
  return visible.filter(n => n.isShared && (n.parentId == null || !ids.has(n.parentId)));
}

/**
 * Where a node of a shared drive is opened, as the breadcrumb trail from its
 * shared root: a folder or shared-files page opens itself, anything else its
 * folder, or its owner's shared-files page when that folder isn't shared
 * with the user. A shared-files page has no name of its own (null); the
 * caller words it.
 */
function findSharedPlace(
  nodes: FileNode[],
  id: string,
): { trail: { id: string; name: string | null }[]; ownerName: string } | null {
  const pageOwner = sharedFilesOwner(id);
  if (pageOwner !== null) {
    const files = sharedRootsOf(nodes).filter(n => n.accountId === pageOwner && !isFolder(n));
    if (files.length === 0) return null;
    return { trail: [{ id, name: null }], ownerName: files[0].accountName || pageOwner };
  }

  const visible = new Map(nodes.filter(n => !n.discoverableOnly).map(n => [n.id, n]));
  const node = visible.get(id);
  if (!node?.isShared || !node.accountId) return null;
  const ownerName = node.accountName || node.accountId;
  const folder = isFolder(node) ? node : node.parentId != null ? visible.get(node.parentId) : undefined;
  if (!folder || !isFolder(folder)) {
    return { trail: [{ id: sharedFilesLocation(node.accountId), name: null }], ownerName };
  }
  const trail: { id: string; name: string | null }[] = [];
  const seen = new Set<string>();
  let at: FileNode | undefined = folder;
  while (at && !seen.has(at.id)) {
    seen.add(at.id);
    trail.unshift({ id: at.id, name: at.name });
    at = at.parentId != null ? visible.get(at.parentId) : undefined;
  }
  return { trail, ownerName };
}

/** Opens what findSharedPlace found; false when it found nothing. */
async function openSharedPlace(
  place: ReturnType<typeof findSharedPlace>,
  sharedFilesName: (ownerName: string) => string,
  navigate: FileState['navigate'],
): Promise<boolean> {
  if (!place) return false;
  const trail = place.trail.map(step => ({ id: step.id, name: step.name ?? sharedFilesName(place.ownerName) }));
  const target = trail[trail.length - 1];
  // The breadcrumb starts at the shared root, not below whatever was open.
  useFileStore.setState({ pathStack: [{ id: null, name: '' }, ...trail.slice(0, -1)] });
  await navigate(target.id, target.name);
  return true;
}

/**
 * The account and bare server id behind a listed resource, for callers that
 * address the node on the server themselves (the WOPI editor, #1094). A node
 * of a shared account is listed as "accountId:nodeId"; `accountId` is only
 * known for nodes listed across accounts.
 */
export function resourceServerRef(
  resource: Pick<FileResource, 'id' | 'ownerAccountId'>,
): { accountId?: string; id: string } {
  const owner = resource.ownerAccountId;
  const scoped = splitScopedId(resource.id);
  if (owner && scoped?.accountId === owner) return { accountId: owner, id: scoped.id };
  return { accountId: owner, id: resource.id };
}

function nodeToResource(node: FileNode): FileResource {
  const kind = fileNodeKind(node);
  return {
    id: node.id,
    name: node.name,
    serverName: node.name,
    isDirectory: kind === 'directory',
    isSymlink: kind === 'symlink',
    contentType: kind === 'file' ? node.type : '',
    contentLength: node.size,
    lastModified: node.modified || node.created,
    blobId: node.blobId,
    parentId: node.parentId,
    myRights: node.myRights,
    shareWith: node.shareWith,
    isShared: node.isShared,
    ownerAccountId: node.accountId,
    ownerName: node.accountName,
  };
}

function sortResources(resources: FileResource[]): FileResource[] {
  // Directories first, then alphabetically.
  return resources.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

// Resolve a display path (e.g. "/Documents/Notes") to a FileNode id by walking
// the hierarchy from the root. Returns null for the root, or undefined if any
// segment can't be found.
function resolvePathToId(nodes: FileNode[], path: string): string | null | undefined {
  if (path === '/' || path === '') return null;
  const segments = path.split('/').filter(Boolean);
  let parentId: string | null = null;
  for (const segment of segments) {
    const match: FileNode | undefined = childrenOf(nodes, parentId).find(n => n.name === segment && isFolder(n));
    if (!match) return undefined;
    parentId = match.id;
  }
  return parentId;
}

/**
 * The answer to every name of an upload that is taken in the target folder
 * (pim-10): an empty map when nothing clashes or nobody can be asked (the
 * new ones are then numbered, as before), null when the user called it off.
 */
async function askUploadConflicts(
  incoming: UploadConflict[],
  existing: Pick<FileResource, 'name' | 'serverName' | 'isDirectory' | 'isSymlink'>[],
  resolve: UploadConflictResolver | undefined,
): Promise<Map<string, UploadConflictChoice> | null> {
  if (!resolve) return new Map();
  // A symlink's name is taken but it can't be replaced: kept beside it.
  const entries = existing.filter(r => !r.isSymlink).map(r => ({ name: r.serverName ?? r.name, isDirectory: r.isDirectory }));
  const conflicts = findUploadConflicts(incoming, entries);
  if (conflicts.length === 0) return new Map();
  return resolve(conflicts);
}

/** A file whose content an upload replaced, as plugins see it (onAfterFileUpload). */
function replacedView(id: string, file: File, type: string | undefined, folderPath: string): FileResourceView {
  return {
    id, name: file.name, type: 'file', size: file.size, mimeType: type || file.type || 'application/octet-stream',
    path: folderPath, modified: new Date().toISOString(),
  };
}

/** The files plugins let go up, asked one by one; `pathOf` is the folder a file lands in. */
async function uploadsPluginsAllow(files: File[], pathOf: (file: File) => string): Promise<File[]> {
  const allowed: File[] = [];
  for (const file of files) {
    if (await fileHooks.onBeforeFileUpload.intercept({ name: file.name, size: file.size, type: file.type, path: pathOf(file) })) {
      allowed.push(file);
    }
  }
  return allowed;
}

type BlobUpload = Awaited<ReturnType<IJMAPClient['uploadBlob']>>;

/**
 * Uploads one file's content, shown as file `at.current` of `at.totalFiles`
 * under `at.name`. The progress ends at the full size unless `signal` stopped it.
 */
async function uploadBlobShowingProgress(
  client: IJMAPClient,
  file: File,
  at: { name: string; current: number; totalFiles: number },
  signal: AbortSignal,
  show: (progress: UploadProgress) => void,
): Promise<BlobUpload> {
  show({ ...at, loaded: 0, total: file.size });
  const upload = await client.uploadBlob(file, {
    signal,
    onProgress: (loaded, total) => show({ ...at, loaded, total }),
  });
  if (!signal.aborted) show({ ...at, loaded: file.size, total: file.size });
  return upload;
}

/**
 * Files uploaded content: as new content of `replaceId` when given (same
 * node, same shares), else as a new file `name` in `parentId`. Plugins hear
 * of it with `path`, the folder it is in.
 */
async function fileUploadedBlob(
  client: IJMAPClient,
  file: File,
  name: string,
  upload: BlobUpload,
  parentId: string | null,
  replaceId: string | undefined,
  path: string,
): Promise<void> {
  if (replaceId) {
    await client.replaceFileNodeBlob(replaceId, upload.blobId);
    void fileHooks.onAfterFileUpload.emit(replacedView(replaceId, file, upload.type, path));
    return;
  }
  const node = await client.createFileNode(name, upload.blobId, upload.type || file.type || 'application/octet-stream', file.size, parentId);
  void fileHooks.onAfterFileUpload.emit(fileToView(node, path));
}

/** A file's path inside an uploaded folder ("Photos/2024/a.jpg"), or its name. */
function relativePathOf(file: File): string {
  return (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
}

/** The folder part of a relative path; '' for the top. */
function dirOf(relativePath: string): string {
  const slash = relativePath.lastIndexOf('/');
  return slash >= 0 ? relativePath.slice(0, slash) : '';
}

function levelsOf(path: string): number {
  return path ? path.split('/').length : 0;
}

/** What of a folder upload lands right in the target folder: a dropped file, or the top folder of its path. */
function topOf(file: File): UploadConflict {
  const relativePath = relativePathOf(file);
  const slash = relativePath.indexOf('/');
  return slash >= 0 ? { name: relativePath.slice(0, slash), kind: 'folder' } : { name: relativePath, kind: 'file' };
}

/** Every folder path of an upload, parents before their folders. */
function folderPathsOf(files: File[]): string[] {
  const dirs = new Set<string>();
  for (const file of files) {
    const parts = relativePathOf(file).split('/');
    for (let i = 1; i < parts.length; i++) {
      dirs.add(parts.slice(0, i).join('/'));
    }
  }
  return [...dirs].sort((a, b) => levelsOf(a) - levelsOf(b));
}

/**
 * The folders of an uploaded folder tree in the target folder, each path
 * mapped to its node; '' is the target itself. A top folder the user chose
 * to replace takes the new content in, with its subfolders reused and files
 * of the same name replaced. A folder that can't be created keeps its error,
 * and everything inside it is skipped with that error instead of landing in
 * the folder the upload started in.
 */
class UploadFolders {
  private readonly ids: Map<string, string | null>;
  private readonly errors = new Map<string, unknown>();
  // Folder paths of the upload that are existing folders (merged into).
  private readonly merged = new Set<string>();
  private tree: FileNode[] | null = null;
  private readonly maxDepth: number | null;
  private baseDepth = 0;

  constructor(
    private readonly client: IJMAPClient,
    private readonly target: string | null,
    private readonly targetPath: string,
    /** Nodes in the target to replace, by "folder:<name>" or "file:<name>". */
    private readonly replacing: Map<string, string>,
  ) {
    this.ids = new Map([['', target]]);
    this.maxDepth = client.getMaxFileNodeDepth?.() ?? null;
  }

  private listNodes(): Promise<FileNode[]> {
    return isCrossAccountId(this.target)
      ? this.client.listAllFileNodesAcrossAccounts()
      : this.client.listAllFileNodes();
  }

  private async childNamed(parentId: string | null, name: string, kind: 'file' | 'directory'): Promise<string | undefined> {
    this.tree ??= await this.listNodes();
    return this.tree.find(n => (n.parentId ?? null) === parentId && n.name === name && fileNodeKind(n) === kind)?.id;
  }

  // Stalwart 1.0 refuses nodes deeper than maxFileNodeDepth (64). Find out
  // up front what won't fit below the target folder.
  async measureDepth(): Promise<void> {
    if (this.maxDepth === null || this.target === null) return;
    try {
      this.baseDepth = fileNodeDepth(await this.listNodes(), this.target);
    } catch {
      // The server still refuses what doesn't fit.
    }
  }

  private tooDeep(levels: number): boolean {
    return this.maxDepth !== null && this.baseDepth + levels > this.maxDepth;
  }

  /** Creates (or merges into) every folder of `paths`, parents first. */
  async create(paths: string[], signal: AbortSignal): Promise<void> {
    for (const dir of paths) {
      if (signal.aborted) break;
      const slash = dir.lastIndexOf('/');
      const parentPath = slash >= 0 ? dir.slice(0, slash) : '';
      const dirName = slash >= 0 ? dir.slice(slash + 1) : dir;
      const parentId = this.ids.get(parentPath);
      if (parentId === undefined) {
        this.errors.set(dir, this.errors.get(parentPath));
        continue;
      }
      if (this.tooDeep(levelsOf(dir))) {
        this.errors.set(dir, folderDepthError());
        continue;
      }
      try {
        const existingId = parentPath === ''
          ? this.replacing.get(`folder:${dirName}`)
          : this.merged.has(parentPath) ? await this.childNamed(parentId, dirName, 'directory') : undefined;
        if (existingId) {
          this.ids.set(dir, existingId);
          this.merged.add(dir);
          continue;
        }
        const created = await this.client.createFileDirectory(dirName, parentId);
        this.ids.set(dir, created.id);
        void fileHooks.onDirectoryCreate.emit(fileToView(created, joinPath(this.targetPath, parentPath)));
      } catch (err) {
        this.errors.set(dir, err);
      }
    }
  }

  /** The folder a file of folder `dirPath` goes into, or why it can't go there. */
  folderOf(dirPath: string): { id: string | null } | { error: unknown } {
    const id = this.ids.get(dirPath);
    if (id === undefined) return { error: this.errors.get(dirPath) };
    if (this.tooDeep(levelsOf(dirPath) + 1)) return { error: folderDepthError() };
    return { id };
  }

  /** The file a new one of that name replaces in folder `dirPath`, if any. */
  async fileToReplace(dirPath: string, name: string, parentId: string | null): Promise<string | undefined> {
    return dirPath === ''
      ? this.replacing.get(`file:${name}`)
      : this.merged.has(dirPath) ? this.childNamed(parentId, name, 'file') : undefined;
  }
}

function getUniqueName(name: string, existingNames: Set<string>): string {
  if (!existingNames.has(name)) return name;
  const dotIndex = name.lastIndexOf('.');
  const base = dotIndex > 0 ? name.substring(0, dotIndex) : name;
  const ext = dotIndex > 0 ? name.substring(dotIndex) : '';
  let counter = 1;
  while (existingNames.has(`${base} (${counter})${ext}`)) counter++;
  return `${base} (${counter})${ext}`;
}

// The files on a shared-files page come from any of the owner's folders, so
// two may have the same name, while the Files view tells rows apart by name.
// Later ones are numbered the way uploads are; serverName keeps the real name.
function withUniqueNames(resources: FileResource[]): FileResource[] {
  const used = new Set<string>();
  return resources.map(r => {
    const name = getUniqueName(r.name, used);
    used.add(name);
    return name === r.name ? r : { ...r, name };
  });
}

// Display path of a folder ("/A/B") from the folder list, or null if unknown.
function folderPath(folders: FileResource[], id: string): string | null {
  const byId = new Map(folders.map(f => [f.id, f]));
  const names: string[] = [];
  for (let cur = byId.get(id); cur; cur = cur.parentId ? byId.get(cur.parentId) : undefined) {
    names.unshift(cur.name);
    if (names.length > 256) return null;
  }
  return names.length > 0 ? '/' + names.join('/') : null;
}

function isUnder(path: string, base: string): boolean {
  return path === base || path.startsWith(base + '/');
}

/** The path a folder of the own drive had and the one it has now. */
interface PathChange { from: string; to: string }

/** Where a rename or move takes folder `id` of the own drive; null for a file, or when either path isn't known. */
function pathChangeOf(folders: FileResource[], id: string, change: Partial<Pick<FileNode, 'name' | 'parentId'>>): PathChange | null {
  if (isCrossAccountId(id) || isCrossAccountId(change.parentId ?? null)) return null;
  const from = folderPath(folders, id);
  const to = folderPath(folders.map(f => (f.id === id ? { ...f, ...change } : f)), id);
  return from !== null && to !== null && from !== to ? { from, to } : null;
}

type PathStep = { id: string | null; name: string };

/**
 * The breadcrumb trail of an own-drive folder from its real ancestors: Home,
 * then each folder down to `id`. null when the chain can't be followed (a
 * parent isn't in `folders`) or runs through the hidden trash folder, which
 * never shows in the breadcrumb.
 */
function ancestorStack(
  folders: readonly { id: string; name: string; parentId?: string | null }[],
  id: string,
  trashId?: string,
): PathStep[] | null {
  const byId = new Map(folders.map(f => [f.id, f]));
  const trail: PathStep[] = [];
  const seen = new Set<string>();
  let at = byId.get(id);
  while (at) {
    if (seen.has(at.id) || at.id === trashId) return null;
    seen.add(at.id);
    trail.unshift({ id: at.id, name: at.name });
    if (at.parentId == null) return [{ id: null, name: '' }, ...trail];
    at = byId.get(at.parentId);
  }
  return null;
}

function sameStack(a: PathStep[], b: PathStep[]): boolean {
  return a.length === b.length && a.every((s, i) => s.id === b[i].id && s.name === b[i].name);
}

function buildPathFromStack(stack: { id: string | null; name: string }[]): string {
  if (stack.length <= 1) return '/';
  return '/' + stack.slice(1).map(s => s.name).join('/');
}

function joinPath(base: string, name: string): string {
  if (!name) return base;
  return base === '/' || base === '' ? `/${name}` : `${base}/${name}`;
}

/** A listed item as plugins see it; `path` is the folder that holds it. */
export function resourceToView(r: FileResource, path: string): FileResourceView {
  return fileToView({
    id: r.id,
    parentId: r.parentId,
    name: r.name,
    type: r.isDirectory ? 'd' : r.contentType,
    // A symlink has no blob either: the kind says it isn't a folder.
    nodeType: r.isDirectory ? 'directory' : r.isSymlink ? 'symlink' : 'file',
    blobId: r.isDirectory ? null : r.blobId,
    size: r.contentLength,
    created: r.lastModified,
    modified: r.lastModified,
  }, path);
}

/** Path of the folder holding a node, from the folder list ('' when unknown). */
function parentPath(folders: FileResource[], parentId: string | null | undefined): string {
  if (parentId == null) return '/';
  return folderPath(folders, parentId) ?? '';
}

/** Views of the items whose ids the server reports as destroyed. */
function destroyedViews(views: FileResourceView[], result: { destroyed?: string[] } | undefined): FileResourceView[] {
  if (!result?.destroyed) return views;
  const gone = new Set(result.destroyed);
  return views.filter(v => gone.has(v.id));
}

/** A starred folder as plugins see it; favourites are kept by path. */
function favoriteFolderView(folders: FileResource[], path: string): FileResourceView {
  const slash = path.lastIndexOf('/');
  const parent = slash > 0 ? path.slice(0, slash) : '/';
  const folder = folders.find(f => folderPath(folders, f.id) === path);
  if (folder) return resourceToView(folder, parent);
  return { id: '', name: path.slice(slash + 1), type: 'directory', size: 0, mimeType: '', path: parent, modified: '' };
}

function sameNameSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const n of a) if (!b.has(n)) return false;
  return true;
}

/** A node that is not in any listing; plugins get at least its id. */
function unknownNodeView(id: string): FileResourceView {
  return { id, name: '', type: 'file', size: 0, mimeType: '', path: '', modified: '' };
}

/** Ask plugins once about moving these items from `fromPath` to `toPath`. */
async function approveMove(items: FileResource[], fromPath: string, toPath: string): Promise<boolean> {
  if (items.length === 0) return true;
  const files = items.map(r => resourceToView(r, fromPath));
  return fileHooks.onBeforeFileMove.intercept({ files, toPath });
}

/**
 * Move each item with `moveOne`, then tell plugins which ones moved. Items
 * moved before a failure are still reported; the error is passed on.
 */
async function reportMoves(items: FileResource[], toPath: string, moveOne: (r: FileResource) => Promise<void>): Promise<void> {
  const moved: FileResourceView[] = [];
  try {
    for (const resource of items) {
      await moveOne(resource);
      moved.push(resourceToView(resource, toPath));
    }
  } finally {
    if (moved.length > 0) void fileHooks.onFileMove.emit({ files: moved, toPath });
  }
}

const RECENT_LIMIT = 20;

/** Changes `login`'s starred folders, on this device and on screen while its files are. */
function updateFavorites(login: string | null, change: (favorites: string[]) => string[]): void {
  const state = useFileStore.getState();
  const onScreen = state.currentAccountId === login;
  const next = change(onScreen || login === null ? state.favorites : readFileLists(login).favorites);
  if (onScreen) useFileStore.setState({ favorites: next });
  if (login !== null) keepFavorites(login, next);
}

/** Stars are kept by path: those on the changed folders and below them follow. */
function followPaths(login: string | null, changes: PathChange[]): void {
  if (changes.length === 0) return;
  updateFavorites(login, (list) => [...new Set(changes.reduce(
    (paths, { from, to }) => paths.map(f => (isUnder(f, from) ? to + f.slice(from.length) : f)), list,
  ))]);
}

/** Changes `login`'s recent files, on this device and on screen while its files are. */
function updateRecentFiles(login: string | null, change: (recentFiles: RecentFile[]) => RecentFile[]): void {
  const state = useFileStore.getState();
  const onScreen = state.currentAccountId === login;
  const next = change(onScreen || login === null ? state.recentFiles : readFileLists(login).recentFiles);
  if (onScreen) useFileStore.setState({ recentFiles: next });
  if (login !== null) keepRecentFiles(login, next);
}

/**
 * Takes over what an older version kept in one list for every login: all of
 * it with one login, else what this login's own files hold.
 */
function adoptOldLists(login: string, client: IJMAPClient, nodes: FileNode[]): void {
  const only = useAccountStore.getState().accounts.length <= 1;
  const names = new Map(nodes.map((n) => [n.id, n.name]));
  const shares = sharedFileAccountIds(client);
  const taken = takeOldLists({
    favorite: (path) => only || resolvePathToId(nodes, path) !== undefined,
    recent: ({ id, name }) => only || (isCrossAccountId(id)
      ? !!shares?.has(splitScopedId(id)?.accountId ?? '')
      : names.get(id) === name),
  });
  if (!taken) return;
  if (taken.favorites.length > 0) updateFavorites(login, (list) => [...new Set([...list, ...taken.favorites])]);
  if (taken.recentFiles.length > 0) {
    updateRecentFiles(login, (list) => [...list, ...taken.recentFiles.filter((r) => !list.some((kept) => kept.id === r.id))]
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, RECENT_LIMIT));
  }
}

// Changes with the login whose files are browsed. Ids repeat between logins,
// so what answers after a switch must not reach the files on screen by then.
let driveTurn = 0;

/** Whether the login browsed when this was called still is the one on screen. */
function watchDrive(): () => boolean {
  const turn = driveTurn;
  return () => turn === driveTurn;
}

// Listings by the order they were asked for, and the newest one shown.
let listingTurn = 0;
let listingShown = 0;

/** Nothing listed, open or selected. */
function emptyDrive(): Partial<FileState> {
  return {
    supportsFiles: null,
    pathStack: [{ id: null, name: '' }],
    currentPath: '/',
    currentParentId: null,
    resources: [],
    allFolders: [],
    sharedRoots: [],
    trashCount: 0,
    hasListed: false,
    selectedResources: new Set<string>(),
    favorites: [],
    recentFiles: [],
    error: null,
    isLoading: false,
  };
}

/**
 * An upload starting: its progress and its Cancel are the ones on screen until
 * it ends or another upload starts.
 */
function showUpload(): { signal: AbortSignal; show: (progress: UploadProgress) => void; end: () => void } {
  const controller = new AbortController();
  useFileStore.setState({ uploadAbortController: controller });
  const isShown = () => useFileStore.getState().uploadAbortController === controller;
  return {
    signal: controller.signal,
    show: (uploadProgress) => { if (isShown()) useFileStore.setState({ uploadProgress }); },
    end: () => { if (isShown()) useFileStore.setState({ uploadProgress: null, uploadAbortController: null }); },
  };
}

// Actions an undo has started on: a second click has nothing to take back.
const undoneActions = new WeakSet<UndoAction>();

/** What plugins are told about a listed node, by id. */
function nodeView(allFolders: FileResource[], resources: FileResource[], id: string): FileResourceView {
  const known = allFolders.find(f => f.id === id) ?? resources.find(r => r.id === id);
  return known ? resourceToView(known, parentPath(allFolders, known.parentId)) : unknownNodeView(id);
}

/**
 * Moves listed items into folder `targetId` (null: the root), one at a time,
 * and shows the folder on screen without them. Undo takes back what moved,
 * also when a later item was refused; that error is passed on.
 */
async function moveItems(
  before: Pick<FileState, 'currentAccountId' | 'allFolders' | 'refresh'>,
  client: IJMAPClient,
  here: () => boolean,
  items: FileResource[],
  targetId: string | null,
  toPath: string,
): Promise<void> {
  const { currentAccountId: login, allFolders, refresh } = before;
  const entries: UndoAction['entries'] = [];
  const paths: PathChange[] = [];
  try {
    await reportMoves(items, toPath, async (resource) => {
      await client.updateFileNode(resource.id, { parentId: targetId }).catch((error: unknown) => {
        throw aboutItem(error, resource.name);
      });
      entries.push({ id: resource.id, from: { parentId: resource.parentId }, to: { parentId: targetId } });
      const path = pathChangeOf(allFolders, resource.id, { parentId: targetId });
      if (path) paths.push(path);
    });
    if (here()) useFileStore.setState({ selectedResources: new Set<string>() });
  } finally {
    followPaths(login, paths);
    if (entries.length > 0) {
      useFileStore.setState({ lastAction: { login, client, type: 'move', entries, sourceParentId: null, paths } });
      await refresh();
    }
  }
}

/**
 * After node `id` (a folder at `path`, or a file) is deleted or trashed:
 * stars on the folder and below it and its recent-files entry drop off,
 * `extra` goes into the same update, and the view steps out to the parent
 * when it stood in the folder. `before` is the state the action started from.
 */
async function leaveRemovedNode(
  before: Pick<FileState, 'currentAccountId' | 'pathStack' | 'navigate' | 'refresh'>,
  here: () => boolean,
  id: string,
  path: string | null,
  extra: Partial<FileState> = {},
): Promise<void> {
  const { currentAccountId: login, pathStack, navigate, refresh } = before;
  if (path) updateFavorites(login, (list) => list.filter(f => !isUnder(f, path)));
  // Recent files only know their own id; drop the one removed, the rest are
  // pruned by the next listing.
  updateRecentFiles(login, (list) => list.filter(r => r.id !== id));
  useFileStore.setState(extra);
  if (!here()) return;

  // Standing in the removed folder or below it: step out to its parent.
  const idx = pathStack.findIndex(s => s.id === id);
  if (idx > 0) {
    const parent = pathStack[idx - 1];
    useFileStore.setState({ pathStack: pathStack.slice(0, idx) });
    await navigate(parent.id, parent.name);
    return;
  }
  await refresh();
}

export const useFileStore = create<FileState>((set, get) => ({
  currentParentId: null,
  currentPath: '/',
  pathStack: [{ id: null, name: '' }],
  resources: [],
  isLoading: false,
  error: null,
  supportsFiles: null,
  selectedResources: new Set<string>(),
  uploadProgress: null,
  migrationProgress: null,
  client: null,
  currentAccountId: null,
  clipboard: null,
  uploadAbortController: null,
  lastAction: null,
  sharedRoots: [],
  allFolders: [],
  hasListed: false,
  trashCount: 0,
  // Read when a login's files are opened (initClient).
  favorites: [],
  recentFiles: [],

  initClient: (client: IJMAPClient, accountId?: string | null) => {
    const { client: attached, currentAccountId } = get();
    const before = attached as (IJMAPClient & { isOfflineOnly?: () => boolean }) | null;
    const login = accountId === undefined ? currentAccountId : accountId;
    const sameDrive = before !== null && login === currentAccountId && (login !== null || before === client);
    if (sameDrive) {
      set({ client });
    } else {
      driveTurn += 1;
      set({
        // Another login's files go with it.
        ...(before ? emptyDrive() : {}),
        client,
        currentAccountId: login,
        ...(login !== null ? readFileLists(login) : {}),
      });
    }
    // A start from the local copy: the real client just took over, and what's
    // listed is what the device had, or the error of asking it.
    const offlineBefore = before !== client && before?.isOfflineOnly?.();
    const offlineNow = (client as IJMAPClient & { isOfflineOnly?: () => boolean }).isOfflineOnly?.();
    if (offlineBefore && !offlineNow && get().supportsFiles) void get().refresh();
  },

  clearClient: () => {
    setFileSupportProbe(null);
    driveTurn += 1;
    set({ ...emptyDrive(), client: null, currentAccountId: null });
  },

  checkSupport: async () => {
    const { client } = get();
    if (!client) {
      setFileSupportProbe(false);
      set({ supportsFiles: false });
      return false;
    }
    // First check capability, then probe with a real request
    const here = watchDrive();
    const supported = await client.probeFileNodeSupport();
    // Another login's files are open by now; its own check says what it has.
    if (!here()) return false;
    if (!supported) {
      console.warn('[Files] JMAP FileNode not supported. Available capabilities:', Object.keys(client.getCapabilities()));
    }
    setFileSupportProbe(supported);
    set({ supportsFiles: supported });
    return supported;
  },

  migrateLegacyFlatNodes: async () => {
    const { client, currentAccountId: login } = get();
    // Once done it is not run again: a slash in a newer file's name is the user's.
    if (!client || (login !== null && isFilesMigrated(login))) return false;
    const { changed, complete } = await migrateLegacyFlatNodes(client, (migrationProgress) => set({ migrationProgress }));
    if (complete && login !== null) keepFilesMigrated(login);
    return changed;
  },

  navigate: async (parentId: string | null, name?: string) => {
    const { client, currentAccountId: login, pathStack, currentParentId: previousParentId, hasListed, allFolders: knownFolders } = get();
    if (!client) return;
    const turn = ++listingTurn;
    const here = watchDrive();
    // An answer for a login or folder that is no longer open is not shown.
    const isOpen = () => here() && get().currentParentId === parentId;
    // A refresh lists the same folder again; plugins only hear about a new one.
    const opensFolder = !hasListed || parentId !== previousParentId;

    set({ isLoading: true, error: null, currentParentId: parentId, selectedResources: new Set() });

    // Update path stack
    let newStack: { id: string | null; name: string }[];
    if (parentId === null) {
      newStack = [{ id: null, name: '' }];
    } else if (sharedFilesOwner(parentId) !== null) {
      // A shared-files page sits right below Home, whatever was open before.
      newStack = [{ id: null, name: '' }, { id: parentId, name: name || parentId }];
    } else if (isTrashLocation(parentId)) {
      newStack = [{ id: null, name: '' }, { id: TRASH_LOCATION, name: TRASH_FOLDER_NAME }];
    } else {
      // An own-drive folder: the trail is its real ancestors, wherever it was
      // opened from (the tree, a favorite, the Trash). A folder of a shared
      // drive builds on the trail openSharedNode set up.
      const known = isCrossAccountId(parentId) ? null : ancestorStack(knownFolders, parentId);
      const existingIdx = pathStack.findIndex(s => s.id === parentId);
      if (known) {
        newStack = known;
      } else if (existingIdx >= 0) {
        newStack = pathStack.slice(0, existingIdx + 1);
      } else {
        // The Trash and shared-files pages are no folder to be inside of.
        const base = pathStack.filter(s => s.id === null || (!isTrashLocation(s.id) && sharedFilesOwner(s.id) === null));
        newStack = [...base, { id: parentId, name: name || parentId }];
      }
    }

    let newPath = buildPathFromStack(newStack);
    set({ pathStack: newStack, currentPath: newPath });

    try { localStorage.setItem('files-last-parent-id', parentId || ''); } catch { /* ignore */ }
    try { localStorage.setItem('files-path-stack', JSON.stringify(newStack)); } catch { /* ignore */ }

    try {
      // Fetch the whole tree once and select the current parent's direct
      // children locally. Hierarchy is derived from parentId links, exactly as
      // the JMAP FileNode spec intends (issue #379). When browsing inside a
      // folder shared by another principal (namespaced id), pull the tree
      // across all accessible accounts so the shared subtree is visible.
      const listing = isCrossAccountId(parentId)
        ? await listAcrossAccounts(client)
        : { nodes: await client.listAllFileNodes(), answered: new Set<string>() };
      if (!isOpen()) return;
      if (turn < listingShown) {
        // A newer listing of this folder is on screen already.
        if (opensFolder) void fileHooks.onFileNavigate.emit({ path: get().currentPath });
        return;
      }
      listingShown = turn;
      const allNodes = listing.nodes;
      const owner = sharedFilesOwner(parentId);
      // The trash and what is in it stay out of every listing but its own.
      const trash = findTrashFolder(allNodes);
      const inTrash = trashSubtreeIds(allNodes, trash?.id);
      const trashed = trashedItems(allNodes, trash);
      const resources = isTrashLocation(parentId)
        ? withUniqueNames(sortResources(trashed.map(item => ({
          ...nodeToResource(item.node),
          trash: {
            deletedAt: item.deletedAt !== null ? new Date(item.deletedAt).toISOString() : null,
            fromParentId: item.fromParentId,
            batchId: item.batchId,
          },
        }))))
        : owner !== null
          ? withUniqueNames(sortResources(
            sharedRootsOf(allNodes).filter(n => n.accountId === owner && !isFolder(n)).map(nodeToResource),
          ))
          // The owner's folders on the way down to a shared node aren't shown
          // (see sharedRootsOf); the user can do nothing in them.
          : sortResources(childrenOf(allNodes, parentId).filter(n => !n.discoverableOnly && !inTrash.has(n.id)).map(nodeToResource));
      // The owner's folders above a shared one stay out of the tree as well.
      const allFolders = allNodes.filter(n => isFolder(n) && !n.discoverableOnly && !inTrash.has(n.id)).map(nodeToResource);

      // The folder list was stale or empty (first visit, a link): set the
      // trail again from the fresh one, unless another folder opened since.
      if (parentId !== null && !isCrossAccountId(parentId) && !isTrashLocation(parentId) && sharedFilesOwner(parentId) === null) {
        const fresh = ancestorStack(allNodes.filter(n => isFolder(n)), parentId, trash?.id);
        if (fresh && !sameStack(fresh, get().pathStack)) {
          newPath = buildPathFromStack(fresh);
          set({ pathStack: fresh, currentPath: newPath });
          try { localStorage.setItem('files-path-stack', JSON.stringify(fresh)); } catch { /* ignore */ }
        }
      }

      if (login !== null && !isCrossAccountId(parentId)) adoptOldLists(login, client, allNodes);

      // Prune recent files whose backing node no longer exists on the server
      // or is in the trash, and show each under its name now: a rename, here
      // or elsewhere, left the old one until the file was opened again.
      const { recentFiles } = get();
      const names = new Map(allNodes.filter(n => !inTrash.has(n.id)).map(n => [n.id, n.name]));
      // Only what this listing covers: the own account's files are listed
      // here, a shared account's only across accounts and only when it
      // answered (with files or without). A shared account that failed once
      // lost its recent files. One no longer in the session is gone.
      const shares = sharedFileAccountIds(client);
      const listed = (id: string) => {
        if (!isCrossAccountId(id)) return true;
        const account = splitScopedId(id)?.accountId ?? '';
        return (shares !== null && !shares.has(account)) || listing.answered.has(account);
      };
      const prunedRecent = recentFiles.filter(r => !listed(r.id) || names.has(r.id))
        .map(r => (!names.has(r.id) || names.get(r.id) === r.name ? r : { ...r, name: names.get(r.id) ?? r.name }));
      if (prunedRecent.length !== recentFiles.length || prunedRecent.some((r, i) => r !== recentFiles[i])) {
        updateRecentFiles(login, () => prunedRecent);
      }
      set({ resources, allFolders, trashCount: trashed.length, isLoading: false, hasListed: true });
      if (opensFolder) void fileHooks.onFileNavigate.emit({ path: newPath });
    } catch (error) {
      if (!isOpen() || turn < listingShown) return;
      set({
        error: error instanceof Error ? error.message : 'Failed to list directory',
        hasListed: true,
        isLoading: false,
        // A refresh that fails keeps what the folder showed. Another folder's
        // rows would be wrong here, so one being opened starts empty.
        resources: opensFolder ? [] : get().resources,
      });
    }
  },

  navigateByPath: async (path: string) => {
    const { pathStack, navigate } = get();
    if (path === '/') {
      await navigate(null);
      return;
    }
    if (path === TRASH_PATH) {
      await navigate(TRASH_LOCATION, TRASH_FOLDER_NAME);
      return;
    }
    // Try to match the path against the current pathStack
    const segments = path.split('/').filter(Boolean);
    const targetDepth = segments.length;
    // pathStack[0] is root (id: null, name: ''), subsequent entries match path segments
    if (targetDepth < pathStack.length) {
      const entry = pathStack[targetDepth];
      // Verify the names match
      const stackPath = pathStack.slice(1, targetDepth + 1).map(s => s.name).join('/');
      if (stackPath === segments.join('/')) {
        await navigate(entry.id, entry.name);
        return;
      }
    }
    // Fallback: resolve the path against the live hierarchy (covers favorites
    // and recent paths outside the current breadcrumb stack).
    const { client } = get();
    if (client) {
      const here = watchDrive();
      try {
        const allNodes = await client.listAllFileNodes();
        const id = resolvePathToId(allNodes, path);
        if (id !== undefined && here()) {
          await navigate(id, segments[segments.length - 1]);
        }
      } catch { /* ignore */ }
    }
  },

  navigateUp: async () => {
    const { pathStack, navigate } = get();
    if (pathStack.length <= 1) return;
    const parent = pathStack[pathStack.length - 2];
    await navigate(parent.id, parent.name);
  },

  refresh: async () => {
    const { currentParentId, navigate, pathStack } = get();
    const currentEntry = pathStack[pathStack.length - 1];
    await navigate(currentParentId, currentEntry?.name);
  },

  createDirectory: async (name: string) => {
    const { client, currentParentId, currentPath, refresh } = get();
    if (!client) return;
    assertCanAddTo(currentParentId);

    const created = await client.createFileDirectory(name, currentParentId);
    void fileHooks.onDirectoryCreate.emit(fileToView(created, currentPath));
    await refresh();
  },

  uploadFile: async (file: File) => {
    const { client, currentParentId, currentPath } = get();
    if (!client) return;
    assertCanAddTo(currentParentId);
    if (!(await fileHooks.onBeforeFileUpload.intercept({ name: file.name, size: file.size, type: file.type, path: currentPath }))) return;

    const progress = showUpload();
    try {
      const upload = await uploadBlobShowingProgress(client, file, { name: file.name, current: 1, totalFiles: 1 },
        progress.signal, progress.show);
      if (progress.signal.aborted) return;
      await fileUploadedBlob(client, file, file.name, upload, currentParentId, undefined, currentPath);
    } finally {
      progress.end();
    }
  },

  uploadFiles: async (allFiles: File[], options?: UploadOptions) => {
    const { client } = get();
    const report: UploadReport = { uploaded: 0, failed: [], canceled: false };
    if (!client) return report;
    assertCanAddTo(options?.into?.id ?? get().currentParentId);
    const { parentId: currentParentId, path: currentPath, existing: resources } = await uploadTarget(get(), options?.into);

    // Plugins may hold back single files; the rest go up.
    const files = await uploadsPluginsAllow(allFiles, () => currentPath);
    if (files.length === 0) return report;

    // A name that is taken: ask Replace, Keep both or Skip (pim-10).
    const choices = await askUploadConflicts(
      files.map(f => ({ name: f.name, kind: 'file' as const })),
      resources,
      options?.resolveConflicts,
    );
    if (!choices) {
      report.canceled = true;
      return report;
    }
    const replaceIds = new Map(resources.filter(r => !r.isDirectory && !r.isSymlink).map(r => [r.serverName ?? r.name, r.id]));
    const kept = files.filter(f => choices.get(f.name) !== 'skip');
    if (kept.length < files.length) report.skipped = files.length - kept.length;
    if (kept.length === 0) return report;

    const progress = showUpload();
    const existingNames = new Set(resources.map(r => r.name));

    for (let i = 0; i < kept.length; i++) {
      if (progress.signal.aborted) break;
      const file = kept[i];
      // New content for the node that is there: same id, same shares.
      const replaceId = choices.get(file.name) === 'replace' ? replaceIds.get(file.name) : undefined;
      const uniqueName = replaceId ? file.name : getUniqueName(file.name, existingNames);
      existingNames.add(uniqueName);
      try {
        const upload = await uploadBlobShowingProgress(client, file, { name: file.name, current: i + 1, totalFiles: kept.length },
          progress.signal, progress.show);
        if (progress.signal.aborted) break;
        await fileUploadedBlob(client, file, uniqueName, upload, currentParentId, replaceId, currentPath);
        report.uploaded++;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') break;
        report.failed.push({ name: file.name, error: err });
      }
    }
    progress.end();
    await get().refresh();
    report.canceled = progress.signal.aborted;
    return report;
  },

  cancelUpload: () => {
    const { uploadAbortController, uploadProgress, currentPath } = get();
    if (uploadAbortController) {
      uploadAbortController.abort();
      set({ uploadProgress: null, uploadAbortController: null });
      void fileHooks.onFileUploadCancel.emit({ name: uploadProgress?.name ?? '', path: currentPath });
    }
  },

  uploadFolder: async (allFiles: File[], options?: UploadOptions) => {
    const { client } = get();
    const report: UploadReport = { uploaded: 0, failed: [], canceled: false };
    if (!client || allFiles.length === 0) return report;
    assertCanAddTo(options?.into?.id ?? get().currentParentId);
    const { parentId: currentParentId, path: currentPath, existing: resources } = await uploadTarget(get(), options?.into);

    // Ask plugins about every file before anything is created, so a folder
    // that only held refused files is not created either.
    const files = await uploadsPluginsAllow(allFiles, (file) => joinPath(currentPath, dirOf(relativePathOf(file))));
    if (files.length === 0) return report;

    // A name that is taken right in the target folder asks first (pim-10).
    const choices = await askUploadConflicts(files.map(topOf), resources, options?.resolveConflicts);
    if (!choices) {
      report.canceled = true;
      return report;
    }
    const kept = files.filter(f => choices.get(topOf(f).name) !== 'skip');
    if (kept.length < files.length) report.skipped = files.length - kept.length;
    if (kept.length === 0) return report;
    const replacing = new Map(resources
      .filter(r => !r.isSymlink && choices.get(r.serverName ?? r.name) === 'replace')
      .map(r => [`${r.isDirectory ? 'folder' : 'file'}:${r.serverName ?? r.name}`, r.id]));

    const progress = showUpload();
    const folders = new UploadFolders(client, currentParentId, currentPath, replacing);
    await folders.measureDepth();
    await folders.create(folderPathsOf(kept), progress.signal);

    // Upload files into their containing folder.
    for (let i = 0; i < kept.length; i++) {
      if (progress.signal.aborted) break;
      const file = kept[i];
      const relativePath = relativePathOf(file);
      const dirPath = dirOf(relativePath);
      const folder = folders.folderOf(dirPath);
      if ('error' in folder) {
        report.failed.push({ name: relativePath, error: folder.error });
        continue;
      }
      try {
        const upload = await uploadBlobShowingProgress(client, file, { name: relativePath, current: i + 1, totalFiles: kept.length },
          progress.signal, progress.show);
        if (progress.signal.aborted) break;
        const replaceId = await folders.fileToReplace(dirPath, file.name, folder.id);
        await fileUploadedBlob(client, file, file.name, upload, folder.id, replaceId, joinPath(currentPath, dirPath));
        report.uploaded++;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') break;
        report.failed.push({ name: relativePath, error: err });
      }
    }
    progress.end();
    await get().refresh();
    report.canceled = progress.signal.aborted;
    return report;
  },

  deleteResource: async (name: string) => {
    const { client, currentAccountId: login, resources, currentPath, refresh } = get();
    if (!client) return false;

    const resource = resources.find(r => r.name === name);
    if (!resource) return false;

    const files = [resourceToView(resource, currentPath)];
    if (!(await fileHooks.onBeforeFileDelete.intercept({ files }))) return false;

    // The server removes descendant nodes (onDestroyRemoveChildren).
    const result = await client.destroyFileNodes([resource.id]);
    const deleted = destroyedViews(files, result);
    if (deleted.length > 0) void fileHooks.onAfterFileDelete.emit({ files: deleted });
    updateRecentFiles(login, (list) => list.filter(r => r.id !== resource.id));
    await refresh();
    return true;
  },

  deleteResources: async (names: string[]) => {
    const { client, currentAccountId: login, resources, currentPath, refresh } = get();
    if (!client) return false;
    const here = watchDrive();

    const idsToDelete: string[] = [];
    const files: FileResourceView[] = [];
    for (const name of names) {
      const resource = resources.find(r => r.name === name);
      if (resource) {
        idsToDelete.push(resource.id);
        files.push(resourceToView(resource, currentPath));
      }
    }

    if (idsToDelete.length === 0) return false;
    if (!(await fileHooks.onBeforeFileDelete.intercept({ files }))) return false;

    // The server removes descendant nodes (onDestroyRemoveChildren).
    const result = await client.destroyFileNodes(idsToDelete);
    const deleted = destroyedViews(files, result);
    if (deleted.length > 0) void fileHooks.onAfterFileDelete.emit({ files: deleted });
    const deletedIdSet = new Set(idsToDelete);
    if (here()) set({ selectedResources: new Set() });
    updateRecentFiles(login, (list) => list.filter(r => !deletedIdSet.has(r.id)));
    await refresh();
    return true;
  },

  renameResource: async (oldName: string, newName: string) => {
    const { client, currentAccountId: login, resources, allFolders, currentPath, refresh } = get();
    if (!client) return false;

    const resource = resources.find(r => r.name === oldName);
    if (!resource) return false;

    const file = resourceToView(resource, currentPath);
    if (!(await fileHooks.onBeforeFileRename.intercept({ file, newName }))) return false;

    await client.updateFileNode(resource.id, { name: newName });
    void fileHooks.onFileRename.emit({ file: { ...file, name: newName }, previousName: oldName });
    const path = pathChangeOf(allFolders, resource.id, { name: newName });
    const paths = path ? [path] : [];
    followPaths(login, paths);

    set({
      lastAction: {
        login,
        client,
        type: 'rename',
        entries: [{ id: resource.id, from: { name: resource.serverName ?? oldName }, to: { name: newName } }],
        sourceParentId: null,
        paths,
      },
    });
    await refresh();
    return true;
  },

  downloadResource: async (name: string) => {
    const { client, resources, currentPath } = get();
    if (!client) return;

    const resource = resources.find(r => r.name === name);
    if (!resource?.blobId) return;

    // A file of a drive shared with the user is fetched from its owner's account.
    await client.downloadBlob(resource.blobId, resource.name, resource.contentType, resource.ownerAccountId, { kind: 'file' });
    void fileHooks.onFileDownload.emit(resourceToView(resource, currentPath));
  },

  downloadResources: async (names: string[]) => {
    const { downloadResource } = get();
    for (const name of names) {
      await downloadResource(name);
    }
  },

  downloadZip: async (ids, zipName, options = {}) => {
    const { client } = get();
    if (!client) return;
    // Before fetching every file: the device policy may have turned downloads off.
    if (!downloadAllowed('file', { client })) return;
    const nodes = ids.some(isCrossAccountId)
      ? await client.listAllFileNodesAcrossAccounts()
      : await client.listAllFileNodes();
    const plan = planZip(nodes, ids);
    // A node of a drive shared with the user is fetched from its owner's account.
    const blob = await buildZip(plan, (node) => client.fetchBlob(node.blobId!, node.name, node.type, node.accountId, { signal: options.signal }), options);
    saveBlob(blob, zipName, { subject: { client } });
  },

  downloadToFolder: async (ids, folder, options = {}) => {
    const { client } = get();
    if (!client) return null;
    if (!downloadAllowed('file', { client })) return null;
    const nodes = ids.some(isCrossAccountId)
      ? await client.listAllFileNodesAcrossAccounts()
      : await client.listAllFileNodes();
    // The zip's plan: its paths are the folders to make here.
    const plan = planZip(nodes, ids);
    const split = (path: string) => path.split('/');
    return saveFilesToFolder(
      folder,
      plan.files.map(({ path, node }) => {
        const parts = split(path);
        return {
          name: parts[parts.length - 1],
          dir: parts.slice(0, -1),
          size: node.size || 0,
          // A node of a drive shared with the user is fetched from its owner's account.
          read: () => client.fetchBlob(node.blobId!, node.name, node.type, node.accountId, { signal: options.signal }),
        };
      }),
      // A policy that turns on while the files are written stops the rest.
      () => downloadAllowed('file', { client }),
      { ...options, emptyFolders: plan.emptyFolders.map(split) },
    );
  },

  getImageUrl: async (name: string) => {
    const { client, resources } = get();
    if (!client) throw new Error('No client');

    const resource = resources.find(r => r.name === name);
    if (!resource?.blobId) throw new Error('No blob');

    return imageBlobUrl(await client.fetchBlob(resource.blobId, resource.name, resource.contentType, resource.ownerAccountId), resource.contentType);
  },

  getFileContent: async (name: string) => {
    const { client, resources } = get();
    if (!client) throw new Error('No client');

    const resource = resources.find(r => r.name === name);
    if (!resource?.blobId) throw new Error('No blob');

    // Through the client, like getImageUrl: the demo has no download URL to fetch.
    const blob = await client.fetchBlob(resource.blobId, resource.name, resource.contentType, resource.ownerAccountId);
    return { blob, contentType: resource.contentType || 'application/octet-stream' };
  },

  createFile: async (name: string, template?: Blob) => {
    const { client, currentParentId, refresh } = get();
    if (!client) return null;
    assertCanAddTo(currentParentId);

    const type = template?.type || 'text/plain';
    const content = new File(template ? [template] : [''], name, { type });
    const { blobId } = await client.uploadBlob(content);
    const node = await client.createFileNode(name, blobId, type, content.size, currentParentId);
    await refresh();
    return node.name || name;
  },

  duplicateResource: async (name: string) => {
    const { client, resources, currentParentId, currentPath, refresh } = get();
    if (!client) return;

    const resource = resources.find(r => r.name === name);
    if (!resource || resource.isSymlink) return;
    assertCanAddTo(currentParentId);

    const dotIdx = name.lastIndexOf('.');
    const copyName = dotIdx > 0
      ? `${name.substring(0, dotIdx)} (copy)${name.substring(dotIdx)}`
      : `${name} (copy)`;

    const copy = await client.copyFileNode(resource.id, copyName, currentParentId);
    void fileHooks.onFileDuplicate.emit(fileToView(copy, currentPath));
    await refresh();
  },

  moveToFolder: async (names: string[], targetFolder: string) => {
    const before = get();
    const { client, resources, currentPath } = before;
    if (!client) return false;
    const here = watchDrive();

    const targetResource = resources.find(r => r.name === targetFolder && r.isDirectory);
    if (!targetResource) return false;

    const toMove = names
      .map(name => resources.find(r => r.name === name))
      .filter((r): r is FileResource => !!r && r.id !== targetResource.id);
    const toPath = joinPath(currentPath, targetFolder);
    if (!(await approveMove(toMove, currentPath, toPath))) return false;

    await moveItems(before, client, here, toMove, targetResource.id, toPath);
    return true;
  },

  moveToParent: async (names: string[]) => {
    const before = get();
    const { client, resources, pathStack, currentPath } = before;
    if (!client || pathStack.length <= 1) return false;
    const here = watchDrive();

    // Move into the grandparent of the current folder's contents, i.e. the
    // entry one level up in the breadcrumb stack.
    const newParentId = pathStack[pathStack.length - 2].id;

    const toMove = names
      .map(name => resources.find(r => r.name === name))
      .filter((r): r is FileResource => !!r);
    const toPath = buildPathFromStack(pathStack.slice(0, -1));
    if (!(await approveMove(toMove, currentPath, toPath))) return false;

    await moveItems(before, client, here, toMove, newParentId, toPath);
    return true;
  },

  moveToFolderId: async (names: string[], targetId: string | null) => {
    const before = get();
    const { client, resources, currentParentId, currentPath, allFolders } = before;
    if (!client || targetId === currentParentId) return false;
    assertCanAddTo(targetId);
    const here = watchDrive();

    // A folder must not move into itself or anything below it.
    const parentOf = new Map(allFolders.map(f => [f.id, f.parentId ?? null]));
    const isInside = (folderId: string | null, ancestorId: string) => {
      for (let id = folderId; id != null; id = parentOf.get(id) ?? null) {
        if (id === ancestorId) return true;
      }
      return false;
    };

    const toMove = names
      .map(name => resources.find(r => r.name === name))
      .filter((r): r is FileResource => !!r && !(r.isDirectory && isInside(targetId, r.id)));
    const toPath = parentPath(allFolders, targetId);
    if (!(await approveMove(toMove, currentPath, toPath))) return false;

    await moveItems(before, client, here, toMove, targetId, toPath);
    return true;
  },

  moveNode: async (id: string, targetId: string | null) => {
    const { client, currentAccountId: login, allFolders, resources, refresh } = get();
    if (!client) return false;
    assertCanAddTo(targetId);
    // A folder must not move into itself or anything below it.
    const parentOf = new Map(allFolders.map(f => [f.id, f.parentId ?? null]));
    for (let cur = targetId; cur != null; cur = parentOf.get(cur) ?? null) {
      if (cur === id) return false;
    }
    const known = allFolders.find(f => f.id === id) ?? resources.find(r => r.id === id);
    const from = known?.parentId ?? null;
    if (known && from === targetId) return false;
    const view = known ? resourceToView(known, parentPath(allFolders, from)) : unknownNodeView(id);
    const toPath = parentPath(allFolders, targetId);
    if (!(await fileHooks.onBeforeFileMove.intercept({ files: [view], toPath }))) return false;
    await client.updateFileNode(id, { parentId: targetId });
    void fileHooks.onFileMove.emit({ files: [view], toPath });
    const path = pathChangeOf(allFolders, id, { parentId: targetId });
    const paths = path ? [path] : [];
    followPaths(login, paths);
    set({ lastAction: { login, client, type: 'move', entries: [{ id, from: { parentId: from }, to: { parentId: targetId } }], sourceParentId: null, paths } });
    await refresh();
    return true;
  },

  cutResources: (names: string[]) => {
    const { currentAccountId, currentPath, currentParentId, resources } = get();
    const picked = names
      .map(n => resources.find(r => r.name === n))
      .filter((r): r is FileResource => !!r);
    set({
      clipboard: {
        login: currentAccountId,
        mode: 'cut',
        ids: picked.map(r => r.id),
        names: picked.map(r => r.name),
        serverNames: picked.map(r => r.serverName),
        sourceParentId: currentParentId,
        sourceParentIds: picked.map(r => r.parentId ?? null),
        sourcePath: currentPath,
        files: picked.map(r => resourceToView(r, currentPath)),
      },
    });
  },

  copyResources: (names: string[]) => {
    const { currentAccountId, currentPath, currentParentId, resources } = get();
    // A symlink has nothing to copy (see copyFileNode), so it stays behind.
    const picked = names
      .map(n => resources.find(r => r.name === n))
      .filter((r): r is FileResource => !!r && !r.isSymlink);
    if (picked.length === 0) {
      // Nothing to copy replaces the clipboard too, instead of leaving an
      // earlier cut or copy for the next paste.
      set({ clipboard: null });
      return;
    }
    set({
      clipboard: {
        login: currentAccountId,
        mode: 'copy',
        ids: picked.map(r => r.id),
        names: picked.map(r => r.name),
        serverNames: picked.map(r => r.serverName),
        sourceParentId: currentParentId,
        sourcePath: currentPath,
        files: picked.map(r => resourceToView(r, currentPath)),
      },
    });
  },

  pasteResources: async () => {
    const { client, currentAccountId: login, currentParentId, currentPath, allFolders, clipboard, refresh } = get();
    if (!client || !clipboard || clipboard.login !== login) return false;
    assertCanAddTo(currentParentId);

    const viewOf = (id: string) => clipboard.files?.find(f => f.id === id);
    if (clipboard.mode === 'cut') {
      const files = clipboard.ids.map(viewOf).filter((f): f is FileResourceView => !!f);
      if (!(await fileHooks.onBeforeFileMove.intercept({ files, toPath: currentPath }))) return false;
    }

    const entries: UndoAction['entries'] = [];
    const done: FileResourceView[] = [];
    const paths: PathChange[] = [];
    // Each copy reads the source and target trees; read them once per paste.
    const listings: FileNodeListings = new Map();

    try {
      for (let i = 0; i < clipboard.ids.length; i++) {
        const id = clipboard.ids[i];
        const displayName = clipboard.names[i];

        if (clipboard.mode === 'cut') {
          await client.updateFileNode(id, { parentId: currentParentId }).catch((error: unknown) => {
            throw aboutItem(error, displayName);
          });
          const from = clipboard.sourceParentIds ? clipboard.sourceParentIds[i] : clipboard.sourceParentId;
          entries.push({ id, from: { parentId: from }, to: { parentId: currentParentId } });
          const path = pathChangeOf(allFolders, id, { parentId: currentParentId });
          if (path) paths.push(path);
          const view = viewOf(id);
          if (view) done.push({ ...view, path: currentPath });
        } else {
          const copy = await client.copyFileNode(id, displayName, currentParentId, listings).catch((error: unknown) => {
            throw aboutItem(error, displayName);
          });
          done.push(fileToView(copy, currentPath));
        }
      }
    } finally {
      // Report what really happened, also when a later item failed.
      if (done.length > 0) {
        if (clipboard.mode === 'cut') void fileHooks.onFileMove.emit({ files: done, toPath: currentPath });
        else void fileHooks.onFileCopy.emit({ files: done, toPath: currentPath });
      }
      if (entries.length > 0) {
        followPaths(login, paths);
        set({
          // Something else may have been cut or copied meanwhile.
          ...(get().clipboard === clipboard ? { clipboard: withoutItems(clipboard, new Set(entries.map(e => e.id))) } : {}),
          lastAction: { login, client, type: 'move', entries, sourceParentId: null, paths },
        });
      }
      // By now the folder may hold some of them, also when a later one failed.
      if (done.length > 0 || entries.length > 0) await refresh();
    }
    return true;
  },

  selectResource: (name: string | null) => {
    set({ selectedResources: name ? new Set([name]) : new Set() });
  },

  toggleSelect: (name: string) => {
    const { selectedResources } = get();
    const next = new Set(selectedResources);
    if (next.has(name)) {
      next.delete(name);
    } else {
      next.add(name);
    }
    set({ selectedResources: next });
  },

  selectAll: () => {
    const { resources } = get();
    set({ selectedResources: new Set(resources.map(r => r.name)) });
  },

  clearSelection: () => {
    set({ selectedResources: new Set() });
  },

  setSelection: (names: Set<string>) => {
    set({ selectedResources: new Set(names) });
  },

  listPath: async (path: string) => {
    const { client } = get();
    if (!client) return [];

    try {
      const allNodes = await client.listAllFileNodes();
      const parentId = resolvePathToId(allNodes, path);
      if (parentId === undefined) return [];
      return sortResources(childrenOf(allNodes, parentId).map(nodeToResource));
    } catch {
      return [];
    }
  },

  listByParentId: async (parentId: string | null) => {
    const { client } = get();
    if (!client) return [];
    try {
      const allNodes = isCrossAccountId(parentId)
        ? await client.listAllFileNodesAcrossAccounts()
        : await client.listAllFileNodes();
      return sortResources(childrenOf(allNodes, parentId).map(nodeToResource));
    } catch {
      return [];
    }
  },

  toggleFavorite: (path: string) => {
    const { favorites, allFolders, currentAccountId: login } = get();
    const favorite = !favorites.includes(path);
    updateFavorites(login, (list) => (favorite ? [...list, path] : list.filter(f => f !== path)));
    if (fileHooks.onFileFavoriteToggle.size > 0) {
      void fileHooks.onFileFavoriteToggle.emit({ file: favoriteFolderView(allFolders, path), favorite });
    }
  },

  addRecentFile: (name: string, id: string) => {
    const { client, currentAccountId: login } = get();
    if (client && id) getOfflineHooks()?.fileOpened?.(client as OfflineClientRef, client.getFilesAccountId(), id);
    const entry = { name, id, timestamp: Date.now() };
    updateRecentFiles(login, (list) => [entry, ...list.filter(r => r.id !== id)].slice(0, RECENT_LIMIT));
  },

  revealNode: async (id, sharedFilesName) => {
    const { client, navigate } = get();
    if (!client) return null;
    const here = watchDrive();
    let nodes: FileNode[];
    try {
      nodes = isCrossAccountId(id)
        ? await client.listAllFileNodesAcrossAccounts()
        : await client.listAllFileNodes();
    } catch {
      return null;
    }
    const byId = new Map(nodes.map(n => [n.id, n]));
    const node = byId.get(id);
    if (!node || !here()) return null;

    if (isCrossAccountId(id)) {
      // A file goes to its shared folder or its owner's page, a folder to the one it is in.
      const inShared = isFolder(node) && node.parentId != null && findSharedPlace(nodes, node.parentId);
      if (!(await openSharedPlace(inShared || findSharedPlace(nodes, id), sharedFilesName, navigate))) return null;
    } else {
      // Rebuild the breadcrumb trail so navigate() lands on the right path.
      const stack: { id: string | null; name: string }[] = [];
      for (let p = node.parentId ?? null; p != null; p = byId.get(p)?.parentId ?? null) {
        const parent = byId.get(p);
        if (!parent) break;
        stack.unshift({ id: parent.id, name: parent.name });
      }
      stack.unshift({ id: null, name: '' });
      set({ pathStack: stack });
      const parentEntry = stack[stack.length - 1];
      await navigate(parentEntry.id, parentEntry.name);
    }
    if (!here()) return null;
    // An owner's page numbers files of the same name.
    const name = get().resources.find(r => r.id === id)?.name ?? node.name;
    set({ selectedResources: new Set([name]) });
    return name;
  },

  renameNode: async (id: string, newName: string) => {
    const { client, currentAccountId: login, allFolders, resources, refresh } = get();
    if (!client) return false;
    const here = watchDrive();
    const node = allFolders.find(f => f.id === id);
    const file = nodeView(allFolders, resources, id);
    if (!(await fileHooks.onBeforeFileRename.intercept({ file, newName }))) return false;
    await client.updateFileNode(id, { name: newName });
    void fileHooks.onFileRename.emit({ file: { ...file, name: newName }, previousName: file.name });
    const path = pathChangeOf(allFolders, id, { name: newName });
    const paths = path ? [path] : [];
    followPaths(login, paths);
    set({
      lastAction: node
        ? { login, client, type: 'rename', entries: [{ id, from: { name: node.name }, to: { name: newName } }], sourceParentId: null, paths }
        : get().lastAction,
    });
    // A renamed ancestor changes the path on screen; rebuild it from the ids.
    const { pathStack } = get();
    if (here() && pathStack.some(s => s.id === id)) {
      set({ pathStack: pathStack.map(s => (s.id === id ? { ...s, name: newName } : s)) });
      set({ currentPath: buildPathFromStack(get().pathStack) });
    }
    await refresh();
    return true;
  },

  deleteNode: async (id: string) => {
    const before = get();
    const { client, allFolders, resources } = before;
    if (!client) return false;
    const here = watchDrive();
    const path = folderPath(allFolders, id);
    const files = [nodeView(allFolders, resources, id)];
    if (!(await fileHooks.onBeforeFileDelete.intercept({ files }))) return false;
    const result = await client.destroyFileNodes([id]);
    const deleted = destroyedViews(files, result);
    if (deleted.length > 0) void fileHooks.onAfterFileDelete.emit({ files: deleted });
    await leaveRemovedNode(before, here, id, path);
    return true;
  },

  trashResources: async (names: string[]) => {
    const { client, currentAccountId: login, resources, currentParentId, currentPath, refresh } = get();
    if (!client) return 0;
    const here = watchDrive();
    const items = names
      .map(name => resources.find(r => r.name === name))
      .filter((r): r is FileResource => !!r);
    if (items.length === 0) return 0;
    const files = items.map(r => resourceToView(r, currentPath));
    if (!(await fileHooks.onBeforeFileDelete.intercept({ files }))) return 0;

    const trash = await ensureTrashFolder(client, await client.listAllFileNodes());
    const batch = await client.createFileDirectory(trashBatchName(currentParentId), trash.id);
    let result: { updated: string[]; notUpdated: Record<string, string> };
    try {
      result = await client.updateFileNodes(Object.fromEntries(items.map(r => [r.id, { parentId: batch.id }])));
      assertUpdated(result);
    } catch (err) {
      await client.destroyFileNodes([batch.id]).catch(() => undefined);
      throw err;
    }
    const moved = new Set(result.updated);
    const trashed = items.filter(r => moved.has(r.id));
    void fileHooks.onAfterFileDelete.emit({ files: files.filter(f => moved.has(f.id)) });

    // Like a delete: recent files and stars of what went drop off.
    const gonePaths = trashed.filter(r => r.isDirectory).map(r => joinPath(currentPath, r.name));
    updateFavorites(login, (list) => list.filter(f => !gonePaths.some(path => isUnder(f, path))));
    updateRecentFiles(login, (list) => list.filter(r => !moved.has(r.id)));
    set({
      ...(here() ? { selectedResources: new Set<string>() } : {}),
      lastAction: {
        login,
        client,
        type: 'move',
        entries: trashed.map(r => ({ id: r.id, from: { parentId: r.parentId ?? null }, to: { parentId: batch.id } })),
        sourceParentId: currentParentId,
        trashBatchId: batch.id,
      },
    });
    await refresh();
    return trashed.length;
  },

  trashNode: async (id: string) => {
    const before = get();
    const { client, currentAccountId: login, allFolders, resources } = before;
    if (!client) return false;
    const here = watchDrive();
    const nodes = await client.listAllFileNodes();
    const node = nodes.find(n => n.id === id);
    if (!node) return false;
    const path = folderPath(allFolders, id);
    const files = [nodeView(allFolders, resources, id)];
    if (!(await fileHooks.onBeforeFileDelete.intercept({ files }))) return false;

    const trash = await ensureTrashFolder(client, nodes);
    const batch = await client.createFileDirectory(trashBatchName(node.parentId ?? null), trash.id);
    try {
      assertUpdated(await client.updateFileNodes({ [id]: { parentId: batch.id } }));
    } catch (err) {
      await client.destroyFileNodes([batch.id]).catch(() => undefined);
      throw err;
    }
    void fileHooks.onAfterFileDelete.emit({ files });
    await leaveRemovedNode(before, here, id, path, {
      lastAction: {
        login,
        client,
        type: 'move',
        entries: [{ id, from: { parentId: node.parentId ?? null }, to: { parentId: batch.id } }],
        sourceParentId: node.parentId ?? null,
        trashBatchId: batch.id,
      },
    });
    return true;
  },

  restoreResources: async (names: string[]) => {
    const { client, resources, refresh } = get();
    if (!client) return 0;
    const here = watchDrive();
    const items = names
      .map(name => resources.find(r => r.name === name && r.trash))
      .filter((r): r is FileResource => !!r);
    if (items.length === 0) return 0;

    const nodes = await client.listAllFileNodes();
    const inTrash = trashSubtreeIds(nodes, findTrashFolder(nodes)?.id);
    const folderIds = new Set(nodes.filter(n => isFolder(n) && !inTrash.has(n.id)).map(n => n.id));
    // Names taken in each folder, so a restored item never clashes.
    const taken = new Map<string | null, Set<string>>();
    const namesIn = (parentId: string | null) => {
      let set = taken.get(parentId);
      if (!set) {
        set = new Set(childrenOf(nodes, parentId).filter(n => !inTrash.has(n.id)).map(n => n.name));
        taken.set(parentId, set);
      }
      return set;
    };
    const updates: Record<string, Partial<Pick<FileNode, 'name' | 'parentId'>>> = {};
    const targets = new Map<string, string | null>();
    for (const item of items) {
      const from = item.trash?.fromParentId ?? null;
      // A folder that is gone (or itself in the trash) gives the item back to the root.
      const target = from !== null && folderIds.has(from) ? from : null;
      const used = namesIn(target);
      const name = getUniqueName(item.serverName, used);
      used.add(name);
      updates[item.id] = name === item.serverName ? { parentId: target } : { parentId: target, name };
      targets.set(item.id, target);
    }
    const result = await client.updateFileNodes(updates);
    assertUpdated(result);
    const restored = new Set(result.updated);
    const allFolders = nodes.filter(n => isFolder(n) && !inTrash.has(n.id)).map(nodeToResource);
    const byTarget = new Map<string, FileResourceView[]>();
    for (const item of items.filter(r => restored.has(r.id))) {
      const toPath = parentPath(allFolders, targets.get(item.id) ?? null);
      const list = byTarget.get(toPath) ?? [];
      list.push(resourceToView(item, toPath));
      byTarget.set(toPath, list);
    }
    for (const [toPath, files] of byTarget) void fileHooks.onFileMove.emit({ files, toPath });
    await removeEmptyTrashBatches(client, items.filter(r => restored.has(r.id)));
    if (here()) set({ selectedResources: new Set() });
    await refresh();
    return restored.size;
  },

  purgeResources: async (names: string[]) => {
    const { client, resources, refresh } = get();
    if (!client) return 0;
    const here = watchDrive();
    const items = names
      .map(name => resources.find(r => r.name === name && r.trash))
      .filter((r): r is FileResource => !!r);
    if (items.length === 0) return 0;
    // The server removes what is inside a folder with it.
    const result = await client.destroyFileNodes(items.map(r => r.id));
    const destroyed = new Set(result.destroyed);
    await removeEmptyTrashBatches(client, items.filter(r => destroyed.has(r.id)));
    if (here()) set({ selectedResources: new Set() });
    await refresh();
    return items.filter(r => destroyed.has(r.id)).length;
  },

  emptyTrash: async () => {
    const { client, refresh } = get();
    if (!client) return;
    const here = watchDrive();
    const trash = findTrashFolder(await client.listAllFileNodes());
    // The folder goes with everything in it; the next delete makes a new one.
    if (trash) await client.destroyFileNodes([trash.id]);
    if (here()) set({ selectedResources: new Set() });
    await refresh();
  },

  downloadNode: async (id: string) => {
    const { client } = get();
    if (!client) return;
    const nodes = isCrossAccountId(id)
      ? await client.listAllFileNodesAcrossAccounts()
      : await client.listAllFileNodes();
    const node = nodes.find(n => n.id === id);
    if (!node?.blobId) throw new Error('File not found');
    await client.downloadBlob(node.blobId, node.name, node.type, node.accountId, { kind: 'file' });
    const folders = nodes.filter(isFolder).map(nodeToResource);
    void fileHooks.onFileDownload.emit(fileToView(node, parentPath(folders, node.parentId)));
  },

  removeRecentFile: (id: string) => {
    updateRecentFiles(get().currentAccountId, (list) => list.filter(r => r.id !== id));
  },

  undoLastAction: async (action?: UndoAction) => {
    const undone = action ?? get().lastAction;
    if (!undone || undoneActions.has(undone)) return false;
    // Where it was done: this login's client by now, or the one of the login it was done in.
    const { client: current, currentAccountId } = get();
    const client = current && currentAccountId === undone.login ? current : undone.client;

    undoneActions.add(undone);
    try {
      for (const entry of undone.entries) {
        await client.updateFileNode(entry.id, entry.from);
      }
      // A delete's folder in the trash is empty again.
      if (undone.trashBatchId) await client.destroyFileNodes([undone.trashBatchId]);
    } catch (error) {
      undoneActions.delete(undone);
      throw error;
    }
    followPaths(undone.login, (undone.paths ?? []).map(({ from, to }) => ({ from: to, to: from })));
    if (get().lastAction === undone) set({ lastAction: null });
    void fileHooks.onFileUndo.emit({
      action: {
        type: undone.type,
        entries: undone.entries.map(e => ({ id: e.id, from: { ...e.from }, to: { ...e.to } })),
      },
    });
    if (get().currentAccountId === undone.login) await get().refresh();
    return true;
  },

  shareResource: async (id: string, principalId: string, rights: FileNodeRights | null) => {
    const { client, refresh } = get();
    if (!client) return;
    // currentAccountId is the webmail's connected-account key ("user@host"),
    // not a JMAP account id - Stalwart parses accountId strictly while
    // deserializing the request, so sending it rejects the whole call with
    // notRequest. The client is already the per-account client; let
    // setFileNodeShare resolve its own files account.
    await client.setFileNodeShare(id, principalId, rights);
    await refresh();
  },

  loadSharedRoots: async () => {
    const { client } = get();
    if (!client) {
      set({ sharedRoots: [] });
      return;
    }
    const here = watchDrive();
    try {
      const roots = sharedRootsOf(await client.listAllFileNodesAcrossAccounts());
      if (here()) set({ sharedRoots: sortResources(roots.map(nodeToResource)) });
    } catch (error) {
      console.error('[Files] Failed to load shared roots:', error);
      if (here()) set({ sharedRoots: [] });
    }
  },

  openSharedNode: async (id: string, sharedFilesName: (ownerName: string) => string) => {
    const { client, navigate } = get();
    if (!client) return false;
    const here = watchDrive();
    let nodes: FileNode[];
    try {
      nodes = await client.listAllFileNodesAcrossAccounts();
    } catch {
      return false;
    }
    if (!here()) return false;
    return openSharedPlace(findSharedPlace(nodes, id), sharedFilesName, navigate);
  },
}));

// Tell plugins when the selected files change, whichever action changed it
// (click, toggle, select all, clear, navigating away, after a delete or move).
// Selecting the same files again is not a change.
useFileStore.subscribe((state, prev) => {
  if (state.selectedResources === prev.selectedResources) return;
  if (fileHooks.onFileSelectionChange.size === 0) return;
  const next = state.selectedResources ?? new Set<string>();
  if (sameNameSet(next, prev.selectedResources ?? new Set<string>())) return;
  const files = state.resources.filter(r => next.has(r.name)).map(r => resourceToView(r, state.currentPath));
  void fileHooks.onFileSelectionChange.emit({ files });
});

registerAccountStore('file', {
  clear: () => useFileStore.getState().clearClient(),
});

onSealedStorageBack(() => {
  const { currentAccountId } = useFileStore.getState();
  if (currentAccountId !== null) useFileStore.setState(readFileLists(currentAccountId));
});

// What was cut, copied or done in a login that is gone can't be pasted or
// taken back any more.
onAccountRemoved((accountId) => {
  const { clipboard, lastAction } = useFileStore.getState();
  if (clipboard?.login === accountId) useFileStore.setState({ clipboard: null });
  if (lastAction?.login === accountId) useFileStore.setState({ lastAction: null });
});
