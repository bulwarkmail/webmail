/**
 * Files (the JMAP FileNode draft) in the Bulwark layer: listings across
 * shared accounts, folders and copies, the draft's create form for older
 * servers, and the name rules and depth limit the server sets.
 */
import type { FileNode, FileNodeRights } from "./types";
import type { FileNodeListings } from "./client-interface";
import { batched } from "./core/request-limits";
import { fileNodeKind, fromDraftFileNode, toDraftFileNodeCreate } from "./filenode-kind";
import { fileNodeDepth } from "./filenode-depth";
import { jmapError } from "./core/errors";
import type { ClientHost } from "./client-host";
import { scopedId, splitScopedId } from "./scoped-ids";
import { FILENODE_CAPABILITY, PRINCIPALS_OWNER_CAPABILITY, usingCapabilities, type JmapMethodCall } from "./core/protocol";
import { answerAt } from "./core/calls";
import { acceptedFileName, fileNameRulesFrom, type FileNameRules } from "@/lib/file-name-rules";
import { folderDepthError, partialCopyError } from "@/lib/file-errors";
import { mediaTypeEssence, OCTET_STREAM } from "@/lib/media-type";
import { FILE_NODE_MAX_IDS, FILE_NODE_QUERY_PAGE, fromWireFileNode, isDiscoverableOnly, numberedFileName, toLegacyRights, withDecodedName } from "./filenode-wire";

export class FileSteps {
  constructor(private readonly c: ClientHost) {}

  // RFC 9670 places principals:owner in accountCapabilities rather than the
  // session capabilities, so it is only added on servers that also
  // advertise it in the session. The filenode capability is left out of a
  // session that doesn't advertise it (probeFileNodeSupport).
  fileUsing(): string[] {
    if (this.c.api.hasCapability(FILENODE_CAPABILITY)) return this.c.usingWithOwner(FILENODE_CAPABILITY);
    return this.c.api.hasCapability(PRINCIPALS_OWNER_CAPABILITY) ? usingCapabilities(PRINCIPALS_OWNER_CAPABILITY) : usingCapabilities();
  }
  private static FILE_NODE_PROPERTIES = [
    "id", "parentId", "name", "type", "blobId", "size", "created", "modified",
    // Tells 1.0's symlinks from folders (see fileNodeKind).
    "nodeType",
    // `nodeType` and `type` as Stalwart 1.0.0 names them (see fromDraftFileNode).
    "@type", "mediaType",
    // Stalwart omits shareWith/myRights from FileNode/get unless requested
    // explicitly, so the share dialog and indicators can't see existing
    // shares without naming them here (same as CALENDAR_PROPERTIES).
    "shareWith", "myRights",
  ];
  // Accounts (primary + shared/group) that can hold FileNodes.
  private getFilesCapableAccountIds(): string[] {
    return this.c.capableAccountIds(FILENODE_CAPABILITY, this.c.api.getFilesAccountId());
  }
  async getFileNodes(ids: string[] | null, properties?: string[]): Promise<FileNode[]> {
    // A node of a shared drive is known as "accountId:nodeId" (namespaceFileNode):
    // read it in its owner's account and hand it back under the same name.
    const shared = ids && ids.length > 0 ? this.resolveFileNodeId(ids[0]) : null;
    if (shared && shared.accountId !== this.c.api.getFilesAccountId()) {
      const rawIds = ids!.map((id) => this.resolveFileNodeId(id)).filter((node) => node.accountId === shared.accountId).map((node) => node.id as string);
      const response = await this.c.transport.request(
        [["FileNode/get", { accountId: shared.accountId, ids: rawIds, properties: properties || FileSteps.FILE_NODE_PROPERTIES }, "fn0"]],
        this.fileUsing(),
      );
      const result = answerAt(response);
      if (!result || result[0] === "error") {
        throw new Error(result?.[1]?.description || "FileNode/get failed");
      }
      return ((result[1].list || []) as FileNode[]).map((node) => this.namespaceFileNode(fromWireFileNode(node), shared.accountId));
    }
    const accountId = this.c.api.getFilesAccountId();
    const args: Record<string, unknown> = { accountId, ids, properties: properties || FileSteps.FILE_NODE_PROPERTIES };

    const response = await this.c.transport.request(
      [["FileNode/get", args, "fn0"]],
      this.fileUsing(),
    );

    const result = answerAt(response);
    if (!result || result[0] === "error") {
      throw new Error(result?.[1]?.description || "FileNode/get failed");
    }
    return ((result[1].list || []) as FileNode[]).map(fromWireFileNode);
  }
  async listFileNodes(parentId: string | null): Promise<FileNode[]> {
    // FileNode/query omits folder nodes on older Stalwart (see listAllFileNodes),
    // so we enumerate the whole account and filter children client-side.
    const all = await this.listAllFileNodes();
    return all.filter(n => (n.parentId ?? null) === parentId);
  }
  /**
   * Fetch every FileNode in the account, files AND folders, to build the folder
   * hierarchy client-side from parentId links.
   *
   * IMPORTANT: this starts from `FileNode/get` with `ids: null` (return-all),
   * NOT `FileNode/query`. Before Stalwart 0.16.6, FileNode/query only returns
   * leaf files - it omits container (folder) nodes entirely - so a query-based
   * listing made every folder invisible (the whole account looked like a
   * single root file).
   */
  async listAllFileNodes(): Promise<FileNode[]> {
    const nodes = await this.fetchAllFileNodes(this.c.api.getFilesAccountId());
    return nodes.map(fromWireFileNode);
  }
  /**
   * Every raw FileNode of one account, past the server's /get ceiling.
   *
   * `FileNode/get { ids: null }` stops at maxObjectsInGet (500 by default) and
   * Stalwart gives no sign that the list was cut, so larger accounts silently
   * lost files (#1069). A full first page therefore counts as truncated: the
   * remaining ids come from paging FileNode/query and are fetched in /get-sized
   * batches. Stalwart before 0.16.6 leaves folders out of FileNode/query, so
   * parents that are still unknown afterwards are fetched by id.
   */
  private async fetchAllFileNodes(accountId: string): Promise<FileNode[]> {
    const using = this.fileUsing();
    const properties = FileSteps.FILE_NODE_PROPERTIES;

    const response = await this.c.transport.request(
      [["FileNode/get", { accountId, ids: null, properties }, "fng0"]],
      using,
    );

    const getResult = response.methodResponses?.find(r => r[0] === "FileNode/get" || (r[0] === "error" && r[2] === "fng0"));
    // Stalwart 1.0 refuses the return-all /get instead of cutting it short
    // (#1385); then every node comes from the query below.
    const tooMany = getResult?.[0] === "error" && getResult[1]?.type === "requestTooLarge";
    if (!getResult || (getResult[0] === "error" && !tooMany)) {
      console.error('[Files] FileNode/get error:', getResult?.[1]);
      throw new Error(getResult?.[1]?.description || "FileNode list failed");
    }
    const firstPage = tooMany ? [] : ((getResult[1].list || []) as FileNode[]).map(fromDraftFileNode);
    const maxObjects = this.c.api.getMaxObjectsInGet();
    if (!tooMany && firstPage.length < maxObjects) return firstPage;

    const known = new Map(firstPage.map(node => [node.id, node]));
    // Several /get calls share one request, so a large account costs a few
    // round trips rather than one per batch - the tree is re-read on every
    // navigation.
    const fetchByIds = async (ids: string[]) => {
      const calls = batched(ids, maxObjects).map((batch, i): JmapMethodCall =>
        ["FileNode/get", { accountId, ids: batch, properties }, `fng${i + 1}`]);
      for (const group of batched(calls, this.c.api.getMaxCallsInRequest())) {
        const batchResponse = await this.c.transport.request(group, using);
        for (const result of batchResponse.methodResponses || []) {
          if (result[0] !== "FileNode/get") {
            throw new Error(result[1]?.description || "FileNode/get failed");
          }
          for (const node of (result[1].list || []) as FileNode[]) known.set(node.id, fromDraftFileNode(node));
        }
      }
    };

    try {
      const missing = new Set<string>();
      for (let position = 0; position < FILE_NODE_MAX_IDS;) {
        const queryResponse = await this.c.transport.request(
          [["FileNode/query", { accountId, filter: {}, position, limit: FILE_NODE_QUERY_PAGE, calculateTotal: true }, "fnq0"]],
          using,
        );
        const queryResult = answerAt(queryResponse);
        if (!queryResult || queryResult[0] !== "FileNode/query") {
          throw new Error(queryResult?.[1]?.description || "FileNode/query failed");
        }
        // The server may clamp `limit`, so only an empty page or a reached
        // total ends the listing - never a page shorter than the one asked for.
        const pageIds = (queryResult[1].ids || []) as string[];
        if (pageIds.length === 0) break;
        for (const id of pageIds) {
          if (!known.has(id)) missing.add(id);
        }
        position += pageIds.length;
        const total = queryResult[1].total;
        if (typeof total === "number" && position >= total) break;
      }
      await fetchByIds([...missing]);

      const asked = new Set<string>();
      for (;;) {
        const parents = new Set<string>();
        for (const node of known.values()) {
          if (node.parentId && !known.has(node.parentId) && !asked.has(node.parentId)) parents.add(node.parentId);
        }
        if (parents.size === 0) break;
        for (const id of parents) asked.add(id);
        await fetchByIds([...parents]);
      }
    } catch (error) {
      // A partial tree beats none: keep what was read, as before #1069.
      // With nothing read there is no tree to show, so say why.
      if (known.size === 0) throw error;
      console.warn(`[Files] Listing for account ${accountId} is incomplete past ${maxObjects} nodes:`, error);
    }

    return [...known.values()];
  }
  /**
   * Fetch every FileNode the logged-in user can see across all connected and
   * shared accounts. Nodes owned by another principal (shared with the user)
   * are tagged with `isShared: true` and the owning `accountId`/`accountName`,
   * and their ids are namespaced `accountId:nodeId` so they don't collide with
   * the primary account's ids. Folders listed only as the way down to a shared
   * node are marked `discoverableOnly`. Mirrors getAllCalendars().
   */
  async listAllFileNodesAcrossAccounts(): Promise<FileNode[]> {
    const primaryId = this.c.api.getFilesAccountId();
    const accountIds = this.getFilesCapableAccountIds();
    const all: FileNode[] = [];

    for (const accountId of accountIds) {
      const isPrimary = accountId === primaryId;
      const account = this.c.accounts[accountId];
      try {
        const nodes = await this.fetchAllFileNodes(accountId);
        for (const node of nodes) {
          const wire = fromWireFileNode(node);
          all.push({
            ...wire,
            id: isPrimary ? node.id : scopedId(accountId, node.id),
            parentId: node.parentId == null
              ? null
              : (isPrimary ? node.parentId : scopedId(accountId, node.parentId)),
            accountId,
            accountName: account?.name || (isPrimary ? this.c.username : accountId),
            isShared: !isPrimary,
            ...(!isPrimary && isDiscoverableOnly(wire) ? { discoverableOnly: true } : {}),
          });
        }
      } catch (error) {
        console.error(`[Files] Failed to fetch FileNodes for account ${accountId}:`, error);
      }
    }

    return all;
  }
  /**
   * Add, update, or remove a principal's rights on a FileNode (file or folder).
   * Pass `rights: null` to revoke access. Mirrors setCalendarShare /
   * setAddressBookShare; Stalwart applies it via a `shareWith/{principalId}`
   * patch on FileNode/set.
   */
  async setFileNodeShare(
    fileNodeId: string,
    principalId: string,
    rights: FileNodeRights | null,
    targetAccountId?: string,
  ): Promise<void> {
    const node = targetAccountId
      ? { accountId: targetAccountId, id: fileNodeId }
      : this.resolveFileNodeId(fileNodeId);
    const accountId = node.accountId;
    const wireRights = rights && this.isLegacyFileNodeServer(accountId) ? toLegacyRights(rights) : rights;
    await this.c.setShareWith("FileNode/set", accountId, node.id as string, principalId, wireRights, this.fileUsing(), "Failed to update file share");
  }
  /**
   * The account and bare id behind a FileNode id. Nodes of shared drives are
   * listed as "<accountId>:<nodeId>" (listAllFileNodesAcrossAccounts; JMAP ids
   * never contain ':'), and a write must go to that account with the bare id.
   * `null` is the primary account's root.
   */
  private resolveFileNodeId(id: string | null): { accountId: string; id: string | null } {
    const primary = this.c.api.getFilesAccountId();
    if (id === null) return { accountId: primary, id: null };
    const scoped = splitScopedId(id);
    if (scoped && scoped.accountId !== primary && this.getFilesCapableAccountIds().includes(scoped.accountId)) {
      return scoped;
    }
    return { accountId: primary, id };
  }
  private fileNodeCapability(accountId: string): Record<string, unknown> | undefined {
    return this.c.api.getAccountCapability("urn:ietf:params:jmap:filenode", accountId) as Record<string, unknown> | undefined;
  }
  /**
   * The filenode capability whose limits apply in `accountId`. Stalwart
   * publishes the same ones for every account, and a shared account may
   * come without any (see getFilesCapableAccountIds), so the user's own
   * files account stands in.
   */
  private fileNodeLimits(accountId?: string): Record<string, unknown> | undefined {
    const own = this.c.api.getFilesAccountId();
    return this.fileNodeCapability(accountId || own) ?? this.fileNodeCapability(own);
  }
  /**
   * Stalwart before 0.16.6 implements an older File Storage draft (old
   * rights names, 30-character MIME types, no naming rules). The draft update
   * added `forbiddenNameChars` to the capability, which tells them apart.
   */
  isLegacyFileNodeServer(accountId: string): boolean {
    const cap = this.fileNodeCapability(accountId);
    return !!cap && !("forbiddenNameChars" in cap);
  }
  /**
   * Stalwart 1.0 implements File Storage draft 18, which wants `@type` and
   * `mediaType` in a create (see toDraftFileNodeCreate). Of the drafts
   * Stalwart has shipped, only that one lists `supportedNodeTypes`.
   */
  private usesDraftFileNodeCreate(accountId: string): boolean {
    const limits = this.fileNodeLimits(accountId);
    return !!limits && "supportedNodeTypes" in limits;
  }
  /** Naming rules for new FileNodes in `accountId`, if the server publishes any. */
  getFileNameRules(accountId?: string): FileNameRules | null {
    return fileNameRulesFrom(this.fileNodeLimits(accountId));
  }
  /**
   * How deep a node may sit (`maxFileNodeDepth`: 64 on Stalwart 1.0), or
   * null for no limit (0.16 advertises null).
   */
  getMaxFileNodeDepth(accountId?: string): number | null {
    const depth = this.fileNodeLimits(accountId)?.maxFileNodeDepth;
    return typeof depth === 'number' && depth > 0 ? depth : null;
  }
  /** The `type` to create a file node in `accountId` with. */
  private fileNodeType(accountId: string, type: string | null | undefined): string {
    // Stalwart 1.0 only takes a bare, valid media type; servers before
    // 0.16.6 refuse more than 30 characters (most OOXML types).
    const essence = mediaTypeEssence(type);
    return this.isLegacyFileNodeServer(accountId) && essence.length > 30 ? OCTET_STREAM : essence;
  }
  /** Namespace a node created in `accountId` the way the listings do. */
  private namespaceFileNode(node: FileNode, accountId: string): FileNode {
    if (accountId === this.c.api.getFilesAccountId()) return node;
    return {
      ...node,
      id: scopedId(accountId, node.id),
      parentId: node.parentId == null ? null : scopedId(accountId, node.parentId),
    };
  }
  /**
   * Resolve a parent for a node that lives in `accountId`. Folders only hold
   * nodes of their own account, so a parent in another account is refused
   * instead of being sent (the server would read it as a local id).
   */
  private parentInAccount(parentId: string | null, accountId: string): string | null {
    const parent = this.resolveFileNodeId(parentId);
    if (parent.accountId !== accountId) {
      throw new Error('Files cannot be moved between accounts');
    }
    return parent.id;
  }
  /**
   * FileNode/set `create` of one node. `onExists: "rename"` (Stalwart 0.16.6+,
   * ignored before) turns a name clash into "name (2)" instead of a failure.
   */
  private async createFileNodeIn(
    accountId: string,
    props: Record<string, unknown>,
    what: string,
  ): Promise<FileNode> {
    // Names from the local file system (uploads) may hold characters the
    // server refuses; store an accepted variant instead of failing the batch.
    const baseName = acceptedFileName(String(props.name ?? ''), this.getFileNameRules(accountId));
    for (let attempt = 1; ; attempt++) {
      const name = attempt === 1 ? baseName : numberedFileName(baseName, attempt);
      const wire = this.usesDraftFileNodeCreate(accountId)
        ? toDraftFileNodeCreate({ ...props, name })
        : { ...props, name };
      const response = await this.c.transport.request(
        [["FileNode/set", { accountId, onExists: "rename", create: { n0: wire } }, "fns0"]],
        this.fileUsing(),
      );
      const result = answerAt(response);
      if (!result || result[0] === "error") {
        throw jmapError(result?.[1]?.description || "FileNode/set create failed", result?.[1]);
      }
      const created = result[1].created?.n0;
      if (created) {
        // The create response carries only server-set properties; keep the
        // ones sent so callers can rely on name/parentId/type.
        return withDecodedName(fromDraftFileNode({ ...wire, ...created } as FileNode));
      }
      const err = result[1].notCreated?.n0;
      // Servers before 0.16.6 ignore onExists and refuse the clash instead.
      if (attempt < 20 && /already exists/i.test(err?.description ?? '')) continue;
      throw jmapError(err?.description || `Failed to create ${what}`, err);
    }
  }
  async createFileDirectory(name: string, parentId: string | null): Promise<FileNode> {
    const parent = this.resolveFileNodeId(parentId);

    // A FileNode is a folder (container) only when it has no content - i.e. no
    // blobId, type or size, so the server stores it with `file == null`. Sending
    // any of those - as older builds did (type "d" + an empty blob) - makes it a
    // 0-byte FILE that nothing can ever be parented under, which is what caused
    // "Parent ID does not exist or is not a folder" during the #379 migration.
    const dirProps: Record<string, unknown> = { name };
    if (parent.id !== null) {
      dirProps.parentId = parent.id;
    }

    const created = await this.createFileNodeIn(parent.accountId, dirProps, 'directory');
    return this.namespaceFileNode(created, parent.accountId);
  }
  /**
   * `size` is not sent: every server works it out from the blob, and
   * Stalwart 1.0 refuses a create whose size differs from the blob's.
   */
  async copyBlobs(fromAccountId: string, blobIds: string[], toAccountId: string): Promise<Record<string, string>> {
    if (blobIds.length === 0 || fromAccountId === toAccountId) {
      return Object.fromEntries(blobIds.map((id) => [id, id]));
    }
    const response = await this.c.transport.request([
      ["Blob/copy", { fromAccountId, accountId: toAccountId, blobIds }, "bc0"],
    ]);
    const [name, result] = answerAt(response) ?? [];
    if (name !== "Blob/copy" || !result) {
      throw jmapError(result?.description || result?.type || "Blob/copy failed", result);
    }
    const copied = (result.copied ?? {}) as Record<string, string>;
    const missing = blobIds.filter((id) => !copied[id]);
    if (missing.length > 0) {
      const error = (result.notCopied ?? {})[missing[0]];
      throw jmapError(error?.description || error?.type || "Blob/copy did not copy the blob", error);
    }
    return copied;
  }
  async createFileNode(name: string, blobId: string, type: string, _size: number, parentId: string | null): Promise<FileNode> {
    const parent = this.resolveFileNodeId(parentId);

    const fileProps: Record<string, unknown> = { name, type: this.fileNodeType(parent.accountId, type), blobId };
    if (parent.id !== null) {
      fileProps.parentId = parent.id;
    }

    const created = await this.createFileNodeIn(parent.accountId, fileProps, 'file node');
    return this.namespaceFileNode(created, parent.accountId);
  }
  async updateFileNode(id: string, updates: Partial<Pick<FileNode, 'name' | 'parentId'>>): Promise<void> {
    const node = this.resolveFileNodeId(id);
    const patch: Record<string, unknown> = { ...updates };
    if ('parentId' in updates) {
      patch.parentId = this.parentInAccount(updates.parentId ?? null, node.accountId);
    }

    const response = await this.c.transport.request(
      [["FileNode/set", {
        accountId: node.accountId,
        update: { [node.id as string]: patch },
      }, "fns0"]],
      this.fileUsing(),
    );

    const result = answerAt(response);
    if (!result || result[0] === "error") {
      throw jmapError(result?.[1]?.description || "FileNode/set update failed", result?.[1]);
    }
    const refused = result[1].notUpdated?.[node.id as string];
    if (refused) {
      throw jmapError(refused.description || "Failed to update file node", refused);
    }
  }
  async replaceFileNodeBlob(id: string, blobId: string): Promise<void> {
    const node = this.resolveFileNodeId(id);
    const response = await this.c.transport.request(
      [["FileNode/set", {
        accountId: node.accountId,
        // `modified: null` has the server stamp the change: Stalwart 1.0
        // leaves a client-set `modified` alone on a content change (see
        // updateFileNodeBlob in lib/wopi/files.ts); 0.16 bumps it anyway.
        update: { [node.id as string]: { blobId, modified: null } },
      }, "fns0"]],
      this.fileUsing(),
    );

    const result = answerAt(response);
    if (!result || result[0] === "error") {
      throw jmapError(result?.[1]?.description || "FileNode/set update failed", result?.[1]);
    }
    const refused = result[1].notUpdated?.[node.id as string];
    if (refused) {
      throw jmapError(refused.description || "Failed to replace the file's content", refused);
    }
  }
  /** Group FileNode ids by the account that owns them. */
  private groupFileNodeIds<T>(entries: Array<[string, T]>): Map<string, Array<{ id: string; rawId: string; value: T }>> {
    const groups = new Map<string, Array<{ id: string; rawId: string; value: T }>>();
    for (const [id, value] of entries) {
      const node = this.resolveFileNodeId(id);
      const list = groups.get(node.accountId) ?? [];
      list.push({ id, rawId: node.id as string, value });
      groups.set(node.accountId, list);
    }
    return groups;
  }
  /**
   * Update many FileNodes in a single FileNode/set call. Returns the ids that
   * were updated and a map of id -> error for any the server rejected. Never
   * throws for per-node failures (only for a whole-method error).
   */
  async updateFileNodes(updates: Record<string, Partial<Pick<FileNode, 'name' | 'parentId'>>>): Promise<{ updated: string[]; notUpdated: Record<string, string> }> {
    const entries = Object.entries(updates);
    if (entries.length === 0) return { updated: [], notUpdated: {} };

    const updated: string[] = [];
    const notUpdated: Record<string, string> = {};

    for (const [accountId, nodes] of this.groupFileNodeIds(entries)) {
      for (const batch of batched(nodes, this.c.api.getMaxObjectsInSet())) {
        const byRawId = new Map(batch.map(n => [n.rawId, n.id]));
        const update: Record<string, Record<string, unknown>> = {};
        for (const n of batch) {
          const patch: Record<string, unknown> = { ...n.value };
          if ('parentId' in n.value) {
            try {
              patch.parentId = this.parentInAccount(n.value.parentId ?? null, accountId);
            } catch (error) {
              notUpdated[n.id] = error instanceof Error ? error.message : 'not updated';
              continue;
            }
          }
          update[n.rawId] = patch;
        }
        if (Object.keys(update).length === 0) continue;

        const response = await this.c.transport.request(
          [["FileNode/set", { accountId, update }, "fns0"]],
          this.fileUsing(),
        );

        const result = answerAt(response);
        if (!result || result[0] === "error") {
          throw new Error(result?.[1]?.description || "FileNode/set update failed");
        }

        const updatedMap: Record<string, unknown> = result[1].updated || {};
        const notUpdatedMap: Record<string, { description?: string }> = result[1].notUpdated || {};
        for (const rawId of Object.keys(notUpdatedMap)) {
          notUpdated[byRawId.get(rawId) ?? rawId] = notUpdatedMap[rawId]?.description || 'not updated';
        }
        // Servers may omit the `updated` map; treat anything not rejected as updated.
        const done = Object.keys(updatedMap).length > 0
          ? Object.keys(updatedMap).map(rawId => byRawId.get(rawId) ?? rawId)
          : Object.keys(update).map(rawId => byRawId.get(rawId) as string).filter(id => !(id in notUpdated));
        updated.push(...done);
      }
    }

    return { updated, notUpdated };
  }
  async destroyFileNodes(ids: string[]): Promise<{ destroyed: string[]; notDestroyed: string[] }> {
    const destroyed: string[] = [];

    for (const [accountId, nodes] of this.groupFileNodeIds(ids.map(id => [id, null] as [string, null]))) {
      for (const batch of batched(nodes, this.c.api.getMaxObjectsInSet())) {
        const byRawId = new Map(batch.map(n => [n.rawId, n.id]));
        const response = await this.c.transport.request(
          [["FileNode/set", {
            accountId,
            destroy: batch.map(n => n.rawId),
            onDestroyRemoveChildren: true,
          }, "fns0"]],
          this.fileUsing(),
        );

        const result = answerAt(response);
        if (!result || result[0] === "error") {
          throw jmapError(result?.[1]?.description || "FileNode/set destroy failed", result?.[1]);
        }

        const notDestroyedMap: Record<string, { type?: string; description?: string }> = result[1].notDestroyed || {};
        const notDestroyedIds = Object.keys(notDestroyedMap);

        if (notDestroyedIds.length > 0) {
          const firstError = notDestroyedMap[notDestroyedIds[0]];
          throw jmapError(firstError?.description || `Failed to delete ${notDestroyedIds.length} file(s)`, firstError);
        }

        destroyed.push(...((result[1].destroyed || []) as string[]).map(rawId => byRawId.get(rawId) ?? rawId));
      }
    }

    return { destroyed, notDestroyed: [] };
  }
  /**
   * Copy a file, or a folder with everything in it, into `parentId` (which
   * may be in another account). A folder node carries no content, so creating
   * one "copy" node would only make an empty folder: the subtree is recreated
   * level by level.
   *
   * The copies point at the source's blobs. Stalwart lets anyone who may read
   * a FileNode use its blobId in any account, so this works both ways between
   * drives. Blob/copy reserved the content to the target account, which only
   * that account's members may use: copying into someone else's shared drive
   * failed with it.
   *
   * `listings` lets the copies of one paste share the trees they read.
   */
  async copyFileNode(id: string, newName: string, parentId: string | null, listings?: FileNodeListings): Promise<FileNode> {
    const source = this.resolveFileNodeId(id);
    const target = this.resolveFileNodeId(parentId);
    const listing = (accountId: string): Promise<FileNode[]> => {
      let nodes = listings?.get(accountId);
      if (!nodes) {
        nodes = this.fetchAllFileNodes(accountId);
        listings?.set(accountId, nodes);
      }
      return nodes;
    };

    const tree = await listing(source.accountId);
    const original = tree.find(n => n.id === source.id);
    if (!original) throw new Error('File node not found');
    // Symlinks (Stalwart 1.0) are left out: there is no content to copy, and
    // the blobId rule used to recreate them as empty folders.
    if (fileNodeKind(original) === 'symlink') throw new Error('Symbolic links cannot be copied');
    const isFolderNode = (n: FileNode) => fileNodeKind(n) === 'directory';

    // The whole subtree is laid out from one listing and checked before the
    // first create.
    const childrenOf = new Map<string, FileNode[]>();
    for (const node of tree) {
      if (node.parentId == null) continue;
      const siblings = childrenOf.get(node.parentId);
      if (siblings) siblings.push(node);
      else childrenOf.set(node.parentId, [node]);
    }
    type CopyEntry = { node: FileNode; children: CopyEntry[] };
    const seen = new Set<string>();
    const collect = (node: FileNode): CopyEntry => {
      seen.add(node.id);
      const below = isFolderNode(node) ? childrenOf.get(node.id) ?? [] : [];
      return {
        node: withDecodedName(node),
        children: below
          .filter(child => !seen.has(child.id) && fileNodeKind(child) !== 'symlink')
          .map(collect),
      };
    };
    const plan = collect(original);

    // Stalwart 1.0 refuses nodes below maxFileNodeDepth; a copy that would
    // reach past it fails here rather than part-way.
    const maxDepth = this.getMaxFileNodeDepth(target.accountId);
    if (maxDepth !== null) {
      const height = (entry: CopyEntry): number =>
        1 + entry.children.reduce((tallest, child) => Math.max(tallest, height(child)), 0);
      const targetTree = target.accountId === source.accountId
        ? tree
        : await listing(target.accountId).catch(() => null);
      if (targetTree && fileNodeDepth(targetTree, target.id) + height(plan) > maxDepth) {
        throw folderDepthError();
      }
    }

    // The ids this copy creates, by level below the copy (0 is the copy
    // itself), so that a failure takes back exactly those.
    const made: string[][] = [];
    const createCopy = async (node: FileNode, name: string, parent: string | null, level: number): Promise<FileNode> => {
      const props: Record<string, unknown> = { name };
      if (parent !== null) props.parentId = parent;
      if (!isFolderNode(node)) {
        props.type = this.fileNodeType(target.accountId, node.type);
        props.blobId = node.blobId;
      }
      const created = await this.createFileNodeIn(target.accountId, props, 'copy');
      (made[level] ??= []).push(created.id);
      return created;
    };
    const copyChildren = async (entry: CopyEntry, parent: string, level: number): Promise<void> => {
      for (const child of entry.children) {
        const created = await createCopy(child.node, child.node.name, parent, level);
        await copyChildren(child, created.id, level + 1);
      }
    };

    const root = await createCopy(plan.node, newName, target.id, 0);
    const copy = this.namespaceFileNode(root, target.accountId);
    try {
      await copyChildren(plan, root.id, 1);
    } catch (error) {
      // Take the half-made copy away again and report what stopped it. A
      // large copy runs for minutes: whatever someone put into its folders
      // meanwhile stays, and so do the folders holding it.
      const kept = await this.destroyFileNodesBottomUp(target.accountId, made);
      if (kept > 0) {
        console.warn(`[Files] ${kept} node(s) of a failed copy were left in place`);
        throw partialCopyError(error);
      }
      throw error;
    }
    return copy;
  }
  /**
   * Destroy nodes of one account level by level, the deepest first, without
   * onDestroyRemoveChildren, so a folder that holds anything else is refused
   * (`nodeHasChildren`) and stays. Stalwart 0.16 checks a destroy against the
   * tree as it was before the call and refuses a folder whose children go in
   * the same call (`willDestroy`), hence one call per level. Returns how many
   * of the nodes are still there.
   */
  private async destroyFileNodesBottomUp(accountId: string, levels: string[][]): Promise<number> {
    let kept = 0;
    for (let level = levels.length - 1; level >= 0; level--) {
      for (const batch of batched(levels[level] ?? [], this.c.api.getMaxObjectsInSet())) {
        try {
          const response = await this.c.transport.request(
            [["FileNode/set", { accountId, destroy: batch }, "fns0"]],
            this.fileUsing(),
          );
          const result = answerAt(response);
          if (!result || result[0] === "error") {
            kept += batch.length;
            continue;
          }
          const refused = Object.values(result[1].notDestroyed || {}) as Array<{ type?: string } | null>;
          // Gone already is as good as destroyed.
          kept += refused.filter(err => err?.type !== "notFound").length;
        } catch {
          kept += batch.length;
        }
      }
    }
    return kept;
  }
}
