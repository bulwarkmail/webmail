/**
 * FileNodes as the server sends and takes them, and the listing limits.
 */
import { fromDraftFileNode } from './filenode-kind';
import { decodeFileNodeName } from './filenode-name';
import type { FileNode } from './types';

// Names of nodes created over WebDAV come back percent-encoded from
// FileNode/get (see decodeFileNodeName / #869). Normalize at the boundary so
// every consumer (browser, sidebar, breadcrumbs, path resolution) sees the
// human-readable name.
export function withDecodedName<T extends Pick<FileNode, 'name'>>(node: T): T {
  const name = decodeFileNodeName(node.name);
  return name === node.name ? node : { ...node, name };
}

/** A FileNode as the server sent it, normalized for the UI. */
export function fromWireFileNode(node: FileNode): FileNode {
  return withDecodedName(fromDraftFileNode(node));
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
