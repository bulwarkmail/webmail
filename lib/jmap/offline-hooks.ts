/**
 * Where the JMAP client hands over to offline mode (#523, lib/offline/),
 * as the core's request and blob interceptor (offlineInterceptor). The
 * client knows nothing about the local store: it asks these hooks whether
 * to skip the network, gives them what the server answered, and asks them for
 * an answer when the network is gone. Nothing is registered while offline
 * mode is off for every account, so the client then behaves as before.
 *
 * Kept on globalThis: Next can bundle the client module more than once, and
 * every copy has to find the same hooks.
 */
import type { JmapMethodCall, JmapResponse } from './core/protocol';
import { type InterceptedClient, type JmapInterceptor } from './core/interceptor';
import { isLocalBlobId } from '@/lib/store/outbox/items';
import { standInsIn, withRealIds, type RealRecord } from './stand-in-ids';

const KEY = '__bulwarkOfflineHooks';

type HookGlobal = typeof globalThis & { [KEY]?: OfflineHooks | null };

export function setOfflineHooks(hooks: OfflineHooks | null): void {
  (globalThis as HookGlobal)[KEY] = hooks;
}

export function getOfflineHooks(): OfflineHooks | null {
  return (globalThis as HookGlobal)[KEY] ?? null;
}

/**
 * Tells the kept offline copy (when offline mode is running) that a calendar
 * account's events may have changed on the server without `hooks.record` seeing
 * a `/set` response (for example after a UID-recovered or uncertain cross-account move).
 */
export function notifyOfflineCalendarChanged(client: OfflineClientRef, jmapAccountId?: string): void {
  try {
    const jmap = jmapAccountId || client.getAccountId();
    getOfflineHooks()?.stateChange?.(client, { changed: { [jmap]: { CalendarEvent: String(Date.now()) } } });
  } catch {
    // Ignore when offline mode isn't attached or client is a minimal test double.
  }
}

/** What the hooks need to know about the client asking. */
export type OfflineClientRef = InterceptedClient;

export interface OfflineHooks {
  /** Answer without trying the network: the browser says it is offline (or the client was started offline). */
  skipNetwork(client: OfflineClientRef): boolean;
  /**
   * An answer from the device for a request the network couldn't take, or null.
   * `networkTried`: the request went out and its connection broke, so the server
   * may have taken it even though no answer came.
   */
  answer(client: OfflineClientRef, methodCalls: JmapMethodCall[], options?: { networkTried?: boolean }): Promise<JmapResponse | null>;
  /** What the server answered, for the cache. */
  record(client: OfflineClientRef, methodCalls: JmapMethodCall[], response: JmapResponse): void;
  /** A request reached the server (true) or failed on the network (false). */
  noteNetwork(client: OfflineClientRef, reachable: boolean): void;
  /**
   * After a request failed on the network: whether the server can't be
   * reached at all (then the device answers), or it only refused that
   * request (then it stays an error). `error` is what the request failed with.
   */
  serverGone(client: OfflineClientRef, error?: unknown): Promise<boolean>;
  /** The server pushed new states, for the local store to catch up. */
  stateChange?(client: OfflineClientRef, change: { changed?: Record<string, Record<string, string>> }): void;
  /** A blob kept on the device, or null. */
  blob(client: OfflineClientRef, blobId: string, accountId: string): Promise<Blob | null>;
  /** A blob the server sent, for the cache. */
  recordBlob(client: OfflineClientRef, blobId: string, accountId: string, blob: Blob): void;
  /** Keep a file to upload later; the stand-in blob id, or null when offline mode doesn't cover the client. */
  holdUpload(client: OfflineClientRef, file: File, accountId: string): Promise<{ blobId: string; size: number; type: string } | null>;
  /**
   * Search calls answered from the local store while the server is asked too
   * (lib/jmap/search-merge.ts). Null when the store doesn't cover the client.
   * Left out when there is no store, and searches then go to the server alone.
   */
  searchLocal?(client: OfflineClientRef, methodCalls: JmapMethodCall[]): Promise<JmapResponse | null>;
  /**
   * What stand-in ids the page still holds became (lib/jmap/stand-in-ids.ts), or
   * null for one that hasn't reached the server yet. Without it the client sends
   * ids as they are.
   */
  resolveStandIns?(client: OfflineClientRef, ids: string[]): Promise<Record<string, RealRecord | null>>;
  /**
   * Files attached offline, uploaded now that the server answers, for a save
   * that names them. Throws SendNotStartedError when the upload hits an outage.
   */
  resolveHeldAttachments?<T extends { blobId: string }>(client: OfflineClientRef, attachments: T[], accountId?: string): Promise<T[]>;
  /** The user opened this file: the local store keeps recently opened files. */
  fileOpened?(client: OfflineClientRef, accountId: string, id: string): void;
}

/** The connection is fine and a proxy answered: the mail server behind it is what's gone. */
export function isServerOutage(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'GatewayError') return true;
  return error.name === 'SendNotStartedError' && (error as SendNotStartedError).cause instanceof Error && ((error as SendNotStartedError).cause as Error).name === 'GatewayError';
}

/**
 * A send failed before its submission request reached the network: nothing
 * left, so the offline outbox may keep it and try again. Any other
 * failure of a send may have come after the server took the message.
 */
export class SendNotStartedError extends Error {
  constructor(readonly cause?: unknown) {
    super(cause instanceof Error ? cause.message : 'The send did not start');
    this.name = 'SendNotStartedError';
  }
}

/**
 * Offline mode as the client's interceptor. With no hooks registered it
 * answers nothing and keeps nothing, and only says that a blob attached
 * offline never comes from the server.
 */
export function offlineInterceptor(): JmapInterceptor {
  return {
    // A stand-in id from an event or a draft created offline, still held by an
    // open dialog or a list: the server knows it by its real id, or not yet at
    // all. The store files what reached the server under the real id too.
    prepare: (client, calls) => {
      const hooks = getOfflineHooks();
      const standIns = hooks?.resolveStandIns ? standInsIn(calls) : [];
      // Nothing to look up: the request goes out at once, as without offline mode.
      if (standIns.length === 0) return { calls };
      return hooks!.resolveStandIns!(client, standIns).then((resolved) => {
        const swapped = withRealIds(calls, resolved, client.getAccountId());
        return { calls: swapped.calls, localOnly: swapped.left, restore: swapped.restore };
      });
    },
    bypassNetwork: (client) => getOfflineHooks()?.skipNetwork(client) ?? false,
    answer: async (client, calls: JmapMethodCall[], info) => {
      const hooks = getOfflineHooks();
      if (!hooks) return null;
      return info.networkFailed ? hooks.answer(client, calls, { networkTried: true }) : hooks.answer(client, calls);
    },
    unreachable: (client, error) => {
      const hooks = getOfflineHooks();
      return hooks ? hooks.serverGone(client, error) : false;
    },
    answered: (client, calls, response, info) => {
      const hooks = getOfflineHooks();
      if (!hooks) return;
      hooks.noteNetwork(client, true);
      if (info.keep) hooks.record(client, calls, response);
    },
    stateChange: (client, change) => getOfflineHooks()?.stateChange?.(client, change as { changed?: Record<string, Record<string, string>> }),
    localBlob: isLocalBlobId,
    blob: async (client, blobId, accountId) => getOfflineHooks()?.blob(client, blobId, accountId) ?? null,
    blobFetched: (client, blobId, accountId, blob) => getOfflineHooks()?.recordBlob(client, blobId, accountId, blob),
    holdUpload: async (client, file, accountId) => getOfflineHooks()?.holdUpload(client, file, accountId) ?? null,
  };
}
