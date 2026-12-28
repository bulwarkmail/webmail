import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { FileNode } from '@/lib/jmap/types';
import { fileNodeKind } from '@/lib/jmap/filenode-kind';
import { errorMessage } from '@/lib/error-message';

/**
 * One-time migration of files written by older builds into the real
 * parentId hierarchy (#379). Those builds encoded the folder path into flat
 * node names, and stored folders as 0-byte "marker" files.
 */

const DIRECTORY_TYPES = new Set(['d', 'application/x-directory', 'text/directory', 'httpd/unix-directory', 'inode/directory']);

// The path separators older builds wrote into flat node names, depending on the
// build and how the data was created (folder upload, WebDAV): a plain "/", or
// the DIVISION SLASH (U+2215) that dodged Stalwart's "/" rejection (#379).
// Other slashes (U+2044, U+FF0F) are part of a name the user chose.
const LEGACY_PATH_SEPS = ['∕', '/'];

function lastLegacySepIndex(name: string): number {
  let idx = -1;
  for (const sep of LEGACY_PATH_SEPS) {
    const i = name.lastIndexOf(sep);
    if (i > idx) idx = i;
  }
  return idx;
}

// Whether an old build's `type` marks a node as a directory. Only meaningful for
// detecting legacy "folder" nodes that were really stored as 0-byte files; it is
// NOT how a real folder is identified (see isFolder).
function isDirectoryType(type: string | undefined): boolean {
  if (!type) return false;
  return DIRECTORY_TYPES.has(type) || type.includes('directory');
}

// Whether a FileNode is a folder, by `nodeType` or else by having no content
// blob (see fileNodeKind). A `type` of "d" doesn't make one: older builds
// created "folders" as blob-backed files, which can't hold children (#379).
function isFolder(node: Pick<FileNode, 'nodeType' | 'blobId'>): boolean {
  return fileNodeKind(node) === 'directory';
}

// Split an encoded name into its real path segments, accepting any of the
// legacy separators and dropping empty segments (leading / trailing / dup
// separators). A non-legacy name yields a single segment.
function splitSegments(name: string): string[] {
  let parts = [name];
  for (const sep of LEGACY_PATH_SEPS) parts = parts.flatMap(p => p.split(sep));
  return parts.filter(Boolean);
}

// A legacy "folder marker": an old build stored folders as 0-byte files with
// a directory-ish `type` and a blob. The server treats these as files, so
// nothing can be parented under them - they must be replaced by real folders.
function isLegacyDirMarker(n: FileNode): boolean {
  return !isFolder(n) && isDirectoryType(n.type) && !n.size;
}

// A marker set aside for its real folder carries its old name along, so a visit
// that breaks off before the folder exists leaves something the next can use.
const SET_ASIDE_PREFIX = '__bulwark_migrating__.';

function setAsideName(marker: FileNode): string {
  const short = `${SET_ASIDE_PREFIX}${marker.id}`;
  const name = `${short}.${encodeURIComponent(marker.name)}`;
  // Longer names than this are refused.
  return name.length <= 255 ? name : short;
}

/** The node as it was named before a visit that broke off set it aside. */
function withOldName(node: FileNode): FileNode {
  const prefix = `${SET_ASIDE_PREFIX}${node.id}.`;
  if (!node.name.startsWith(prefix)) return node;
  const rest = node.name.slice(prefix.length);
  try {
    return { ...node, name: decodeURIComponent(rest) };
  } catch {
    // The listing decodes names that hold no encoded "/" already.
    return { ...node, name: rest };
  }
}

// Keying on the JSON-encoded segment array avoids separator-collisions between levels.
function pathKey(segs: string[]): string {
  return JSON.stringify(segs);
}

/** The full path of each node: its parents' names and its own, each split where an old build encoded a path. */
function fullPaths(nodes: FileNode[]): (node: FileNode) => string[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const known = new Map<string, string[]>();
  const pathOf = (node: FileNode): string[] => {
    const seen = known.get(node.id);
    if (seen) return seen;
    const own = splitSegments(node.name);
    // Until its parents are read: a loop of parents ends here.
    known.set(node.id, own);
    const parent = node.parentId == null ? undefined : byId.get(node.parentId);
    const path = parent ? [...pathOf(parent), ...own] : own;
    known.set(node.id, path);
    return path;
  };
  return pathOf;
}

type NodeMove = { name: string; parentId: string | null };

/**
 * The folders the migrated hierarchy needs, created or reused one path at a
 * time, and the rename+reparent of every node that goes into them.
 */
class FolderPlan {
  // Per-node rename+reparent operations to apply. Crucially, every parentId
  // here points at a node we have already ensured is a real folder, so the
  // server's "parent must be a folder" check can't reject them (#379).
  readonly updates: Record<string, NodeMove> = {};
  skipped = 0;
  createdDirs = 0;
  creationBroken = false;
  // Real folders that already exist, indexed by their full path, so we reuse
  // them instead of creating duplicates.
  private readonly existingDirByPath = new Map<string, FileNode>();
  private readonly dirIdByPath = new Map<string, string | null>([['', null]]);

  constructor(
    private readonly client: IJMAPClient,
    allNodes: FileNode[],
    private readonly pathOf: (node: FileNode) => string[],
  ) {
    for (const n of allNodes) {
      if (!isFolder(n)) continue;
      const segs = pathOf(n);
      if (segs.length === 0) continue;
      const key = pathKey(segs);
      // A folder already in place wins over one that only has the path in its name.
      if (!this.existingDirByPath.has(key) || lastLegacySepIndex(n.name) < 0) this.existingDirByPath.set(key, n);
    }
  }

  // Ensure a real folder exists for the given path, returning its id. Reuses an
  // existing folder at that path (scheduling it for rename/reparent into the
  // real hierarchy) or creates a fresh one. Sequential because a create hits
  // the server and deeper levels depend on its id.
  async ensureDir(segs: string[]): Promise<string | null> {
    if (segs.length === 0) return null;
    const key = pathKey(segs);
    if (this.dirIdByPath.has(key)) return this.dirIdByPath.get(key)!;
    const parentId = await this.ensureDir(segs.slice(0, -1));
    const leaf = segs[segs.length - 1];
    const existing = this.existingDirByPath.get(key);
    if (existing) {
      // Reuse it; only rewrite if its name/parent isn't already correct.
      if (existing.name !== leaf || (existing.parentId ?? null) !== parentId) {
        this.updates[existing.id] = { name: leaf, parentId };
      }
      this.dirIdByPath.set(key, existing.id);
      return existing.id;
    }
    const created = await this.client.createFileDirectory(leaf, parentId);
    // Safety net: a real folder has no content blob. If the server (or a stale
    // build of createFileDirectory) hands back a blob-backed node, it is NOT a
    // folder - abort before we delete anything irreversible (see below).
    if (!isFolder(created)) {
      this.creationBroken = true;
      throw new Error('createFileDirectory returned a non-folder (has a blobId)');
    }
    this.createdDirs++;
    this.dirIdByPath.set(key, created.id);
    return created.id;
  }

  /** Whether the folder exists now. */
  async placeDir(segs: string[], label: string): Promise<boolean> {
    try {
      await this.ensureDir(segs);
      return true;
    } catch (err) {
      this.skipped++;
      if (!this.creationBroken) console.warn('[Files] migration: could not create folder', JSON.stringify(label), '→', errorMessage(err));
      return false;
    }
  }

  async placeFile(node: FileNode): Promise<void> {
    if (splitSegments(node.name).length === 0) { this.skipped++; return; }
    const segs = this.pathOf(node);
    try {
      const parentId = await this.ensureDir(segs.slice(0, -1));
      this.updates[node.id] = { name: segs[segs.length - 1], parentId };
    } catch (err) {
      this.skipped++;
      if (!this.creationBroken) console.warn('[Files] migration: could not place', JSON.stringify(node.name), '→', errorMessage(err));
    }
  }
}

// Move the legacy marker files out of the way (a reversible rename) so their
// names are free for the real folders created in their place. They are only
// DELETED at the very end, once the real hierarchy is safely in place - so a
// failure can never leave a folder both gone and not recreated.
async function setAsideMarkers(client: IJMAPClient, markers: FileNode[]): Promise<{ id: string; name: string }[]> {
  const renamedMarkers: { id: string; name: string }[] = [];
  for (const m of markers) {
    try {
      await client.updateFileNode(m.id, { name: setAsideName(m) });
      renamedMarkers.push({ id: m.id, name: m.name });
    } catch (err) {
      console.warn('[Files] migration: could not set aside marker', JSON.stringify(m.name), '→', errorMessage(err));
    }
  }
  return renamedMarkers;
}

/** Gives markers that were set aside their old name back. */
async function restoreMarkers(client: IJMAPClient, markers: { id: string; name: string }[]): Promise<void> {
  for (const m of markers) {
    try {
      await client.updateFileNode(m.id, { name: m.name });
    } catch (err) {
      console.warn('[Files] migration: could not restore marker', JSON.stringify(m.name), '→', errorMessage(err));
    }
  }
}

/** Applies the moves in batches of 100; returns how many the server took and its first refusal. */
async function applyMoves(
  client: IJMAPClient,
  updates: Record<string, NodeMove>,
  onProgress: (progress: { current: number; total: number } | null) => void,
): Promise<{ migrated: number; firstError: string | null }> {
  const updateIds = Object.keys(updates);
  onProgress({ current: 0, total: updateIds.length });

  let migrated = 0;
  let firstError: string | null = null;
  const CHUNK = 100;
  try {
    for (let i = 0; i < updateIds.length; i += CHUNK) {
      const slice = updateIds.slice(i, i + CHUNK);
      const batch: Record<string, NodeMove> = {};
      for (const id of slice) batch[id] = updates[id];
      try {
        const { updated, notUpdated } = await client.updateFileNodes(batch);
        migrated += updated.length;
        const failedIds = Object.keys(notUpdated);
        if (failedIds.length > 0 && !firstError) firstError = notUpdated[failedIds[0]];
        for (const id of failedIds) {
          console.error('[Files] migration: server rejected node', id, '→', notUpdated[id]);
        }
      } catch (err) {
        const msg = errorMessage(err);
        if (!firstError) firstError = msg;
        console.error('[Files] migration: batch failed →', msg);
      }
      onProgress({ current: Math.min(i + CHUNK, updateIds.length), total: updateIds.length });
    }
  } finally {
    onProgress(null);
  }
  return { migrated, firstError };
}

export interface LegacyMigrationResult {
  /** Whether anything changed on the server. */
  changed: boolean;
  /** Whether nothing is left to migrate. False: try again on the next visit. */
  complete: boolean;
}

/**
 * Rebuilds the hierarchy of legacy flat nodes and folder markers.
 * `onProgress` follows the batched moves (null when done). Nothing is deleted
 * unless the real folders are in place.
 */
export async function migrateLegacyFlatNodes(
  client: IJMAPClient,
  onProgress: (progress: { current: number; total: number } | null) => void,
): Promise<LegacyMigrationResult> {
  let allNodes: FileNode[];
  try {
    allNodes = (await client.listAllFileNodes()).map(withOldName);
  } catch {
    return { changed: false, complete: false };
  }

  const legacy = allNodes.filter(n => lastLegacySepIndex(n.name) >= 0);
  const markers = allNodes.filter(isLegacyDirMarker);
  if (legacy.length === 0 && markers.length === 0) return { changed: false, complete: true };

  const pathOf = fullPaths(allNodes);
  const plan = new FolderPlan(client, allNodes, pathOf);
  const renamedMarkers = await setAsideMarkers(client, markers);

  // Recreate folders that existed only as markers, reparent any real folders
  // that still carry an encoded name, then reparent the content files.
  const withoutFolder = new Set<string>();
  for (const m of markers) {
    const segs = pathOf(m);
    if (segs.length > 0 && !await plan.placeDir(segs, m.name)) withoutFolder.add(m.id);
  }
  for (const node of legacy) {
    if (!isFolder(node) || isLegacyDirMarker(node)) continue;
    const segs = pathOf(node);
    if (segs.length > 0) await plan.placeDir(segs, node.name);
  }
  for (const node of legacy) {
    if (isFolder(node) || isLegacyDirMarker(node)) continue;
    await plan.placeFile(node);
  }

  // If folder creation is fundamentally broken, restore the markers we set
  // aside and bail out without deleting or reparenting anything. No data lost.
  if (plan.creationBroken) {
    console.error('[Files] migration aborted: the server did not return real folders ' +
      '(createFileDirectory produced blob-backed nodes). Restoring markers; nothing was deleted.');
    await restoreMarkers(client, renamedMarkers);
    onProgress(null);
    return { changed: false, complete: false };
  }

  const { migrated, firstError } = await applyMoves(client, plan.updates, onProgress);

  // A marker whose folder could not be made is all there is of it: it stays,
  // under its old name, for the next visit. The others are empty and their
  // folders exist, so they are deleted. Done last, on purpose: until here
  // nothing irreversible has happened.
  await restoreMarkers(client, renamedMarkers.filter(m => withoutFolder.has(m.id)));
  const replacedMarkers = renamedMarkers.filter(m => !withoutFolder.has(m.id));
  let removedMarkers = 0;
  if (replacedMarkers.length > 0) {
    try {
      const { destroyed } = await client.destroyFileNodes(replacedMarkers.map(m => m.id));
      removedMarkers = destroyed.length;
    } catch (err) {
      console.warn('[Files] migration: could not remove emptied markers →', errorMessage(err));
    }
  }

  const { skipped, createdDirs } = plan;
  const didWork = migrated > 0 || createdDirs > 0 || removedMarkers > 0;
  if (!didWork && (legacy.length > 0 || markers.length > 0)) {
    console.error(`[Files] migration found ${legacy.length} legacy node(s) but changed nothing ` +
      `(skipped ${skipped}, first error: ${firstError ?? 'none'}).`);
  } else if (didWork) {
    console.info(`[Files] migration reparented ${migrated} file(s), created ${createdDirs} folder(s), ` +
      `removed ${removedMarkers} legacy marker(s) (skipped ${skipped}).`);
  }
  return {
    changed: didWork,
    complete: skipped === 0 && migrated === Object.keys(plan.updates).length && removedMarkers === markers.length,
  };
}
