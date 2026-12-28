/**
 * What the Bulwark layer's domain modules read from the client: the
 * transport, the session state, the public API for calls into another
 * domain, and the few private steps more than one domain shares.
 */
import type { SetMethod } from "./core/batch";
import type { IJMAPClient } from './client-interface';
import type { JmapAccount, JmapSession } from './core/protocol';
import type { JmapTransport } from './core/transport';
import type { Email } from './types';

/**
 * Calls inside one module go to the module itself, not through the client:
 * a spy on the client catches only calls from one domain to another. To stub
 * a module's own step, build the module over clientHostOf(client).
 */
export interface ClientHost {
  readonly transport: JmapTransport;
  /** `transport` for work nobody waits on: it goes after what someone waits for (RequestSlots). */
  readonly backgroundTransport: JmapTransport;
  readonly serverUrl: string;
  readonly accountId: string;
  readonly username: string;
  readonly session: JmapSession | null;
  readonly accounts: Record<string, JmapAccount>;
  /** Offline mode answers every call (signed in without a network). */
  readonly offlineOnly: boolean;
  /** The session's server-wide capabilities. */
  readonly capabilities: Record<string, unknown>;
  /** The client's public API. */
  readonly api: IJMAPClient;
  /** Refetches the body values a list fetch cut short (see getEmail). */
  refetchTruncatedBodyValues(emails: Email[], accountId: string): Promise<void>;
  /** `primaryId` first, then the other accounts that support `capability`. */
  capableAccountIds(capability: string, primaryId: string): string[];
  /** `using` for `capability`, with the principals owner capability when the server has it. */
  usingWithOwner(capability: string): string[];
  /** Makes `id` the default through `method`'s onSuccessSetIsDefault. */
  setDefaultIn(method: SetMethod, accountId: string, id: string, using: string[], failure: string): Promise<void>;
  /** `using` for calendar calls. */
  calendarUsing(): string[];
  /** `using` for FileNode calls. */
  fileUsing(): string[];
  /** Sets one principal's rights in an object's shareWith through `method` (Calendar/set, FileNode/set ...). */
  setShareWith(method: SetMethod, accountId: string, id: string, principalId: string, rights: unknown, using: string[], failure: string): Promise<void>;
  /** Keeps folders out of the folder tree (a team mailbox's notes folder). */
  hideFolders(accountId: string, ids: readonly string[]): void;
  /** Hold limits learned from a rejected submission or probe, keyed by submission accountId. */
  readonly learnedMaxDelayedSend: Map<string, number>;
  /** Accounts whose server refused ContactCard media blobId at runtime. */
  readonly contactBlobMediaRejected: Set<string>;
}
