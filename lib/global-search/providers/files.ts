import { matchesTerms, type ParsedQuery } from '@/lib/global-search/query-parser';
import type { FileHit, SearchAccount, SearchProvider } from '@/lib/global-search/types';
import type { FileContentMatches, FileContentSearch } from '@/lib/jmap/files';
import type { FileNode } from '@/lib/jmap/types';
import { debug } from '@/lib/debug';
import { fileNodeKind } from '@/lib/jmap/filenode-kind';
import { findTrashFolder, trashSubtreeIds } from '@/lib/files-trash';
import { useFileStore } from '@/stores/file-store';

/**
 * Names are found in the full listing the Files app fetches anyway
 * (`FileNode/get {ids: null}`), cached per login for a short while: the
 * server's `name` is the whole name, and what `text` finds in names differs
 * between versions. Thousands of nodes filter client-side without noticeable
 * cost. What is inside the files the server finds (searchFileContents).
 */
export const FILE_LISTING_TTL_MS = 60_000;

interface CachedListing {
  fetchedAt: number;
  promise: Promise<FileNode[]>;
  nodes: FileNode[] | null;
}

const listings = new Map<string, CachedListing>();

export function invalidateFileSearchCache(localAccountId?: string): void {
  if (localAccountId) listings.delete(localAccountId);
  else listings.clear();
}

/** Mutations through the Files app (move/delete/upload/rename) leave a stale listing behind. */
let subscribed = false;
function subscribeToFileMutations(): void {
  if (subscribed) return;
  subscribed = true;
  useFileStore.subscribe((state, previous) => {
    if (state.lastAction !== previous.lastAction
      || (previous.uploadProgress !== null && state.uploadProgress === null)
      || (previous.isLoading && !state.isLoading)) {
      invalidateFileSearchCache(state.currentAccountId ?? undefined);
    }
  });
}

function loadListing({ localAccountId, client }: Pick<SearchAccount, 'localAccountId' | 'client'>): CachedListing {
  subscribeToFileMutations();
  const cached = listings.get(localAccountId);
  const now = Date.now();
  if (cached && now - cached.fetchedAt < FILE_LISTING_TTL_MS) return cached;
  const entry: CachedListing = {
    fetchedAt: now,
    nodes: null,
    promise: client.listAllFileNodesAcrossAccounts().then((nodes) => {
      entry.nodes = nodes;
      return nodes;
    }, (error) => {
      // A failed fetch must not be served as "no files" for a minute.
      if (listings.get(localAccountId) === entry) listings.delete(localAccountId);
      throw error;
    }),
  };
  listings.set(localAccountId, entry);
  return entry;
}

/** Every file and folder a login can see, from the cache or the server. */
export function loadFileListing(login: Pick<SearchAccount, 'localAccountId' | 'client'>): Promise<FileNode[]> {
  return loadListing(login).promise;
}

export interface FilesFoundInside extends Omit<FileContentMatches, 'ids'> {
  /** Newest first. */
  found: FileNode[];
  /** The listing they are from, for their folders. */
  nodes: FileNode[];
}

/** The files of a login with the words of `query` inside them, without the Files trash. */
export async function findInsideFiles(
  login: Pick<SearchAccount, 'localAccountId' | 'client'>,
  query: string,
  options: Omit<FileContentSearch, 'exceptFolderId'>,
): Promise<FilesFoundInside> {
  let nodes = await loadFileListing(login);
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { found: [], nodes, hasMore: false, supported: false, failed: false };
  const { ids, ...rest } = await login.client.searchFileContents(query, { ...options, exceptFolderId: findTrashFolder(nodes)?.id });
  let byId = nodesById(nodes);
  // A file added since the listing.
  if (ids.some((id) => !byId.has(id))) {
    invalidateFileSearchCache(login.localAccountId);
    nodes = await loadFileListing(login);
    byId = nodesById(nodes);
  }
  const found = ids.flatMap((id) => byId.get(id) ?? [])
    .sort((a, b) => (b.modified || b.created || '').localeCompare(a.modified || a.created || ''));
  return { ...rest, found, nodes };
}

/** Cached nodes for a login when they are already in memory (the palette's synchronous pass). */
export function peekFileListing(localAccountId: string): FileNode[] | null {
  const cached = listings.get(localAccountId);
  return cached?.nodes ?? null;
}

/** The nodes by id, to make once for the paths of many of them (pathOfNode). */
export function nodesById(nodes: readonly FileNode[]): ReadonlyMap<string, FileNode> {
  return new Map(nodes.map((n) => [n.id, n]));
}

/** Inverse of the Files store's `resolvePathToId`: the folder path a node lives in. */
export function pathOfNode(byId: ReadonlyMap<string, FileNode>, node: FileNode): string {
  const segments: string[] = [];
  const seen = new Set<string>();
  let parentId = node.parentId;
  while (parentId != null && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    segments.unshift(parent.name);
    parentId = parent.parentId;
  }
  return `/${segments.join('/')}`;
}

/** Raw server id of a node (`listAllFileNodesAcrossAccounts` namespaces shared ones as `${owner}:${id}`). */
export function rawFileNodeId(node: FileNode): string {
  if (node.isShared && node.accountId && node.id.startsWith(`${node.accountId}:`)) {
    return node.id.slice(node.accountId.length + 1);
  }
  return node.id;
}

function toHit(node: FileNode, byId: ReadonlyMap<string, FileNode>, account: SearchAccount, source: 'local' | 'remote'): FileHit {
  const folderPath = pathOfNode(byId, node);
  return {
    kind: 'files',
    serverUrl: account.serverUrl,
    localAccountId: account.localAccountId,
    jmapAccountId: node.accountId ?? account.client.getFilesAccountId(),
    id: rawFileNodeId(node),
    accountLabel: account.label,
    title: node.name,
    subtitle: [node.isShared && node.accountName ? node.accountName : '', folderPath].filter(Boolean).join(' · '),
    date: node.modified || node.created || null,
    source,
    node,
    folderPath,
    isFolder: fileNodeKind(node) === 'directory',
  };
}

function filterNodes(parsed: ParsedQuery, nodes: FileNode[], account: SearchAccount, limit: number, source: 'local' | 'remote'): FileHit[] {
  const hits: FileHit[] = [];
  // The Files trash (.Trash, one folder per delete, what was deleted) is no hit.
  const trashed = trashSubtreeIds(nodes, findTrashFolder(nodes)?.id);
  const byId = nodesById(nodes);
  for (const node of nodes) {
    // The owner's folders above a shared node only feed the path below.
    if (node.discoverableOnly || trashed.has(node.id)) continue;
    const kind = fileNodeKind(node);
    // A symlink has nothing a hit could open.
    if (kind === 'symlink') continue;
    if (!matchesTerms(parsed.terms, [node.name, kind === 'directory' ? 'folder' : node.type])) continue;
    hits.push(toHit(node, byId, account, source));
    if (hits.length >= limit) break;
  }
  return hits;
}

export const filesProvider: SearchProvider = {
  kind: 'files',

  supports: (account) => account.client.supportsFiles(),

  local: (parsed, accounts, limit) => {
    const hits: FileHit[] = [];
    for (const account of accounts) {
      const nodes = peekFileListing(account.localAccountId);
      if (!nodes) continue;
      hits.push(...filterNodes(parsed, nodes, account, limit - hits.length, 'local'));
      if (hits.length >= limit) break;
    }
    return hits;
  },

  remote: async (parsed, account, { limit, signal }) => {
    let nodes = await loadFileListing(account);
    let inside: FilesFoundInside | null = null;
    let failure: unknown = null;
    try {
      inside = await findInsideFiles(account, parsed.text, { limit, signal });
      nodes = inside.nodes;
      if (inside.failed) failure = new Error('An account could not search inside its files');
    } catch (error) {
      debug.warn('files', 'Search inside files failed; showing names only', error);
      failure = error;
    }
    if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    const named = filterNodes(parsed, nodes, account, limit + 1, 'remote');
    const byName = new Set(named.map((hit) => hit.node.id));
    const byId = nodesById(nodes);
    const found = (inside?.found ?? []).filter((node) => !byName.has(node.id))
      .map((node): FileHit => ({ ...toHit(node, byId, account, 'remote'), foundInside: true }));
    return {
      hits: [...named.slice(0, limit), ...found],
      hasMore: named.length > limit || !!inside?.hasMore,
      ...(failure ? { error: failure } : {}),
    };
  },
};
