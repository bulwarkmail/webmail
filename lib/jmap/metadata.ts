/**
 * Bulwark metadata on mailboxes (Stalwart's mailbox metadata extension):
 * reading, setting and patching the private and shared entries, and the
 * settings kept on the Inbox.
 */
import { invoke, sendBatch, call } from "./core/batch";
import { advertisesMailboxMetadata, advertisesPrivateMailboxMetadata, type BulwarkMetadataChange, bulwarkEntries, metadataChangePath, MAX_METADATA_ENTRY_BYTES, METADATA_CAPABILITY, MetadataChangedError, MetadataPatchError, MetadataRefusedError, MetadataTooLargeError, MetadataUnsupportedError, metadataValueBytes, namespaceFor } from "./bulwark-metadata";
import { jmapErrorType } from "./core/errors";
import { debug } from "@/lib/debug";
import type { ClientHost } from "./client-host";
import { pointerToken } from "./patch-pointer";

export class MetadataSteps {
  constructor(private readonly c: ClientHost) {}

  /**
   * Accounts whose metadata request failed, with when: not asked again for
   * ten minutes. A dropped connection (the pre-release 1.0 build) looks the
   * same as a network blip, so the pause is not for the whole session.
   */
  private metadataUnsupported = new Map<string, number>();
  /** Whether Bulwark may keep data in this account's Inbox metadata (lib/jmap/bulwark-metadata.ts). */
  supportsBulwarkMetadata(accountId?: string): boolean {
    const id = accountId || this.c.accountId;
    const failedAt = this.metadataUnsupported.get(id);
    if (failedAt !== undefined && Date.now() - failedAt < 10 * 60_000) return false;
    return advertisesMailboxMetadata(this.c.accounts[id]?.accountCapabilities as Record<string, unknown> | undefined);
  }
  /**
   * Bulwark's metadata entries of the account's Inbox, by key, shared or the
   * user's private ones. Null when the server has no usable metadata.
   */
  async getBulwarkMetadata(accountId?: string, options?: { private?: boolean }): Promise<Record<string, unknown> | null> {
    const id = accountId || this.c.accountId;
    if (!this.supportsBulwarkMetadata(id)) return null;
    const property = options?.private ? "privateMetadata" : "metadata";
    try {
      // A request of its own: a server that can't answer it must not take
      // other calls down with it.
      const response = await sendBatch(this.c.transport, [
        call("Mailbox/query", { accountId: id, filter: { role: "inbox" } }, "q"),
        call("Mailbox/get", { accountId: id, "#ids": { resultOf: "q", name: "Mailbox/query", path: "/ids" }, properties: ["id", property] }, "g"),
      ], ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", METADATA_CAPABILITY]);
      const get = response.methodResponses?.find((r) => r[0] === "Mailbox/get");
      const inbox = (get?.[1] as { list?: Array<Record<string, unknown>> } | undefined)?.list?.[0];
      // An answer without the property is a server that doesn't keep it,
      // never "every entry was removed".
      if (!inbox || !(property in inbox)) throw new MetadataUnsupportedError("No Inbox metadata in the answer");
      this.metadataInboxIds.set(id, inbox.id as string);
      this.metadataUnsupported.delete(id);
      const entries = bulwarkEntries(inbox[property]);
      const state = (get?.[1] as { state?: unknown }).state;
      if (typeof state === "string") this.metadataStates.set(entries, state);
      return entries;
    } catch (error) {
      debug.warn('jmap', `Metadata unavailable for account ${id}:`, error);
      // Without a connection the failure says nothing about the server.
      if (typeof navigator === "undefined" || navigator.onLine !== false) this.metadataUnsupported.set(id, Date.now());
      return null;
    }
  }
  private metadataInboxIds = new Map<string, string>();
  /** The Mailbox state each answer of getBulwarkMetadata was read at. */
  private metadataStates = new WeakMap<object, string>();
  /**
   * Writes one Bulwark metadata entry of the account's Inbox (null removes
   * it), leaving every other entry as it is. Throws MetadataTooLargeError
   * when the server refuses the size, MetadataUnsupportedError when the
   * account has no metadata.
   */
  async setBulwarkMetadata(accountId: string | undefined, key: string, value: unknown, options?: { private?: boolean }): Promise<void> {
    const id = accountId || this.c.accountId;
    if (!this.supportsBulwarkMetadata(id)) throw new MetadataUnsupportedError();
    const property = options?.private ? "privateMetadata" : "metadata";
    if (value !== null && metadataValueBytes(value) > MAX_METADATA_ENTRY_BYTES) {
      throw new MetadataTooLargeError(`The entry is larger than ${MAX_METADATA_ENTRY_BYTES} bytes`);
    }
    await this.#updateInboxMetadata(id, { [`${property}/${namespaceFor(key)}`]: value }, options);
  }
  /**
   * Whether the account advertises vendor metadata on mailboxes, whatever
   * its last request did (supportsBulwarkMetadata also pauses after a
   * failure). False means the server keeps no metadata for this account.
   */
  advertisesBulwarkMetadata(accountId?: string): boolean {
    const id = accountId || this.c.accountId;
    return advertisesMailboxMetadata(this.c.accounts[id]?.accountCapabilities as Record<string, unknown> | undefined);
  }
  /**
   * Changes values inside one Bulwark metadata entry of the account's Inbox
   * and nothing else: each patch path (segments, escaped here) is set, null
   * removes it, an empty path is the whole entry. Returns the Mailbox state
   * after the change, so a caller can recognise the push of its own write.
   * Throws MetadataTooLargeError (the server's size limit),
   * MetadataPatchError (a parent of a path doesn't exist) and
   * MetadataUnsupportedError. With `since`, an answer of getBulwarkMetadata,
   * the server takes the change only when the mailboxes are still as they
   * were then, for an entry written whole; else MetadataChangedError.
   */
  async patchBulwarkMetadata(accountId: string | undefined, key: string, patches: Array<{ path: string[]; value: unknown }>, options?: { since?: Record<string, unknown> }): Promise<{ newState?: string }> {
    const id = accountId || this.c.accountId;
    if (!this.supportsBulwarkMetadata(id)) throw new MetadataUnsupportedError();
    const update: Record<string, unknown> = {};
    for (const { path, value } of patches) {
      update[[`metadata/${namespaceFor(key)}`, ...path.map(pointerToken)].join("/")] = value;
    }
    if (!options?.since) return { newState: await this.#updateInboxMetadata(id, update) };
    const ifInState = this.metadataStates.get(options.since);
    try {
      return { newState: await this.#updateInboxMetadata(id, update, { ifInState }) };
    } catch (error) {
      if (jmapErrorType(error) === "stateMismatch") throw new MetadataChangedError();
      throw error;
    }
  }
  /** Whether the account advertises the user's own (private) metadata on mailboxes. */
  advertisesPrivateBulwarkMetadata(accountId?: string): boolean {
    const id = accountId || this.c.accountId;
    return advertisesPrivateMailboxMetadata(this.c.accounts[id]?.accountCapabilities as Record<string, unknown> | undefined);
  }
  /**
   * Applies several changes to the account's Inbox metadata in one update,
   * all or none: whole entries, or single members of entries that exist.
   * Other entries and members stay as they are. Returns the Mailbox state
   * after the change. Throws like patchBulwarkMetadata.
   */
  async updateBulwarkMetadata(accountId: string | undefined, changes: BulwarkMetadataChange[], options?: { private?: boolean }): Promise<{ newState?: string }> {
    const id = accountId || this.c.accountId;
    if (!this.supportsBulwarkMetadata(id)) throw new MetadataUnsupportedError();
    if (changes.length === 0) return {};
    const update: Record<string, unknown> = {};
    for (const change of changes) update[metadataChangePath(change, options)] = change.value;
    return { newState: await this.#updateInboxMetadata(id, update, options) };
  }
  /** One Mailbox/set of the Inbox's metadata; answers the new Mailbox state. */
  async #updateInboxMetadata(id: string, update: Record<string, unknown>, options?: { private?: boolean; ifInState?: string }): Promise<string | undefined> {
    let inboxId = this.metadataInboxIds.get(id);
    if (!inboxId) {
      await this.getBulwarkMetadata(id, options);
      inboxId = this.metadataInboxIds.get(id);
      if (!inboxId) throw new MetadataUnsupportedError();
    }
    const result = await invoke(this.c.transport,
      call("Mailbox/set", { accountId: id, ...(options?.ifInState ? { ifInState: options.ifInState } : {}), update: { [inboxId]: update } }),
      { onError: 'throw', message: "Failed to save metadata", serverReason: 'description', jmap: true }, ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", METADATA_CAPABILITY],
    );
    const notUpdated = result.notUpdated?.[inboxId];
    if (notUpdated) {
      if (/exceeds the maximum/i.test(notUpdated.description ?? "")) throw new MetadataTooLargeError(notUpdated.description!);
      if (notUpdated.type === "invalidPatch") throw new MetadataPatchError(notUpdated.description || "A parent of the patched value does not exist");
      throw new MetadataRefusedError(notUpdated.type ?? "unknown", notUpdated.description || `Failed to save metadata (${notUpdated.type ?? "unknown"})`);
    }
    const newState = (result as { newState?: unknown }).newState;
    return typeof newState === "string" ? newState : undefined;
  }
}
