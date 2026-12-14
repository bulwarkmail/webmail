import { createDemoSharedMetadata } from './fixtures/shared-metadata';
import {
  MAX_METADATA_ENTRY_BYTES, MetadataPatchError, MetadataTooLargeError, MetadataUnsupportedError, metadataValueBytes,
} from '@/lib/jmap/bulwark-metadata';
import { generateDemoId } from './demo-utils';
import { DemoDomain } from './demo-domain';

export class DemoMetadata extends DemoDomain {
  /** Bulwark's shared Inbox metadata by account and key; only accounts listed here have any. */
  private metadata: Record<string, Record<string, unknown>> = this.isPersonal ? {} : createDemoSharedMetadata();
  /** The same for each account's private metadata. */
  private ownMetadata: Record<string, Record<string, unknown>> = {};

  // ── Bulwark data in Inbox metadata (urn:ietf:params:jmap:metadata) ──
  // Only the Support group keeps any (fixtures/shared-metadata.ts): its
  // shared tags and the team inbox plugin's names. Keys are without the
  // `org.bulwarkmail.` namespace, as JMAPClient hands them out.

  supportsBulwarkMetadata(accountId?: string): boolean {
    return !!accountId && Object.prototype.hasOwnProperty.call(this.metadata, accountId);
  }

  advertisesBulwarkMetadata(accountId?: string): boolean {
    return this.host.api.supportsBulwarkMetadata(accountId);
  }

  async getBulwarkMetadata(accountId?: string, options?: { private?: boolean }): Promise<Record<string, unknown> | null> {
    if (!this.host.api.supportsBulwarkMetadata(accountId)) return null;
    const store = options?.private ? this.ownMetadata : this.metadata;
    return structuredClone(store[accountId!] ?? {});
  }

  async setBulwarkMetadata(accountId: string | undefined, key: string, value: unknown, options?: { private?: boolean }): Promise<void> {
    if (!this.host.api.supportsBulwarkMetadata(accountId)) throw new MetadataUnsupportedError();
    if (value !== null && metadataValueBytes(value) > MAX_METADATA_ENTRY_BYTES) {
      throw new MetadataTooLargeError(`The entry is larger than ${MAX_METADATA_ENTRY_BYTES} bytes`);
    }
    const store = options?.private ? this.ownMetadata : this.metadata;
    const entries = (store[accountId!] ??= {});
    if (value === null) delete entries[key];
    else entries[key] = structuredClone(value);
    this.#notifyMailboxChange(accountId!);
  }

  /** Sets (null: removes) values inside one entry; a path whose parent is missing fails as on Stalwart. */
  async patchBulwarkMetadata(accountId: string | undefined, key: string, patches: Array<{ path: string[]; value: unknown }>): Promise<{ newState?: string }> {
    if (!this.host.api.supportsBulwarkMetadata(accountId)) throw new MetadataUnsupportedError();
    const entries = this.metadata[accountId!];
    const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
    let result: unknown = structuredClone(entries[key]);
    for (const { path, value } of patches) {
      if (path.length === 0) { result = structuredClone(value); continue; }
      let node: unknown = result;
      for (const segment of path.slice(0, -1)) node = isObject(node) ? node[segment] : undefined;
      if (!isObject(node)) throw new MetadataPatchError('A parent of the patched value does not exist');
      const last = path[path.length - 1];
      if (value === null) delete node[last];
      else node[last] = structuredClone(value);
    }
    if (result !== null && result !== undefined && metadataValueBytes(result) > MAX_METADATA_ENTRY_BYTES) {
      throw new MetadataTooLargeError(`The entry is larger than ${MAX_METADATA_ENTRY_BYTES} bytes`);
    }
    if (result === null || result === undefined) delete entries[key];
    else entries[key] = result;
    return { newState: this.#notifyMailboxChange(accountId!) };
  }

  /** A metadata change bumps the account's Mailbox state, as Stalwart does; returns the new state. */
  #notifyMailboxChange(accountId: string): string {
    const state = generateDemoId('state');
    this.host.emit({ '@type': 'StateChange', changed: { [accountId]: { Mailbox: state } } });
    return state;
  }
}
