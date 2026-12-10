/**
 * What the Bulwark layer's domain modules read from the client: the
 * transport, the session state, the public API for calls into another
 * domain, and the few private steps more than one domain shares.
 */
import type { IJMAPClient } from './client-interface';
import type { JmapAccount, JmapSession } from './core/protocol';
import type { JmapTransport } from './core/transport';
import type { Email } from './types';

export interface ClientHost {
  readonly transport: JmapTransport;
  readonly accountId: string;
  readonly username: string;
  readonly session: JmapSession | null;
  readonly accounts: Record<string, JmapAccount>;
  /** Offline mode answers every call (signed in without a network). */
  readonly offlineOnly: boolean;
  /** The client's public API. */
  readonly api: IJMAPClient;
  /** Refetches the body values a list fetch cut short (see getEmail). */
  refetchTruncatedBodyValues(emails: Email[], accountId: string): Promise<void>;
}
