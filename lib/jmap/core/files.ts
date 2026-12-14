/** Files (the JMAP FileNode draft): the node as the server stores it. */

export type JmapFileNodeType = 'file' | 'directory' | 'symlink';

export interface JmapFileNode {
  id: string;
  parentId: string | null;
  name: string;
  type: string; // "d" for directory, MIME type for files
  // The kind, from the server's `@type` (fromDraftFileNode). Read it
  // through fileNodeKind(), and never send it in FileNode/set.
  nodeType?: JmapFileNodeType;
  blobId: string | null;
  size: number;
  created: string;
  // Last content/metadata change, server-maintained. The property is named
  // `modified` in draft-ietf-jmap-filenode and in Stalwart - there is no
  // `updated` on a FileNode. Asking for the wrong name silently yields
  // undefined, which made the UI show the creation date forever.
  modified: string;
  // JMAP Sharing (RFC 9670). Populated only when the server advertises the
  // filenode capability and the properties are explicitly requested. A node is
  // shared-out when `shareWith` has entries; `myRights` describes what the
  // viewer may do (always full rights on owned nodes).
  myRights?: JmapFileNodeRights;
  shareWith?: Record<string, JmapFileNodeRights> | null;
}

// FileNode rights as defined by Stalwart's JmapSharedObject implementation.
export interface JmapFileNodeRights {
  mayRead: boolean;
  mayAddChildren: boolean;
  mayRename: boolean;
  mayDelete: boolean;
  mayModifyContent: boolean;
  mayShare: boolean;
}

export interface JmapFileNodeFilter {
  parentId?: string | null;
  name?: string;
  type?: string;
}
