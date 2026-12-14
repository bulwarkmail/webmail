/**
 * FileNodes as the server sends and takes them, and the listing limits.
 */
import { fromDraftFileNode } from './filenode-kind';
import { decodeFileNodeName } from './filenode-name';
import type { FileNode, FileNodeRights } from './types';

// Names of nodes created over WebDAV come back percent-encoded from
// FileNode/get (see decodeFileNodeName / #869). Normalize at the boundary so
// every consumer (browser, sidebar, breadcrumbs, path resolution) sees the
// human-readable name.
export function withDecodedName<T extends Pick<FileNode, 'name'>>(node: T): T {
  const name = decodeFileNodeName(node.name);
  return name === node.name ? node : { ...node, name };
}

type LegacyFileNodeRights = { mayRead?: boolean; mayWrite?: boolean; mayShare?: boolean };

/**
 * Stalwart before 0.16.6 implements an older JMAP File Storage draft whose
 * rights are just mayRead / mayWrite / mayShare. Spread mayWrite over the
 * finer rights the UI checks.
 */
function fromLegacyRights(rights: FileNodeRights | LegacyFileNodeRights | undefined): FileNodeRights | undefined {
  if (!rights || !('mayWrite' in rights)) return rights as FileNodeRights | undefined;
  const write = !!rights.mayWrite;
  return {
    mayRead: !!rights.mayRead,
    mayAddChildren: write,
    mayRename: write,
    mayDelete: write,
    mayModifyContent: write,
    mayShare: !!rights.mayShare,
  };
}

export function toLegacyRights(rights: FileNodeRights): LegacyFileNodeRights {
  return {
    mayRead: rights.mayRead,
    mayWrite: rights.mayAddChildren || rights.mayRename || rights.mayDelete || rights.mayModifyContent,
    mayShare: rights.mayShare,
  };
}

/** A FileNode as the server sent it, normalized for the UI. */
export function fromWireFileNode(node: FileNode): FileNode {
  const decoded = withDecodedName(fromDraftFileNode(node));
  if (!decoded.myRights && !decoded.shareWith) return decoded;
  return {
    ...decoded,
    myRights: fromLegacyRights(decoded.myRights),
    shareWith: decoded.shareWith
      ? Object.fromEntries(Object.entries(decoded.shareWith).map(([p, r]) => [p, fromLegacyRights(r) as FileNodeRights]))
      : decoded.shareWith,
  };
}

/**
 * A folder Stalwart 1.0 lists only as the way down to something shared
 * with the user: the ancestors of a shared node come back with a name and
 * parent but no dates and every right false. A node the user may read always
 * has both dates, and 0.16 never leaves `modified` out.
 */
export function isDiscoverableOnly(node: FileNode): boolean {
  const rights = node.myRights;
  return node.modified == null && node.created == null
    && !!rights && Object.values(rights).every(granted => !granted);
}

/** Ids asked for per FileNode/query page; Stalwart clamps it to queryMaxResults (5000 by default). */
export const FILE_NODE_QUERY_PAGE = 5000;

/** Safety bound on how many FileNode ids one listing pages through. */
export const FILE_NODE_MAX_IDS = 200_000;

/** "report.pdf" -> "report (2).pdf", the way Stalwart's onExists "rename" names copies. */
export function numberedFileName(name: string, n: number): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
}
