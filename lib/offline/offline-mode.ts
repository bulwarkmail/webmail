/**
 * Offline mode (#523): "Keep mail on this device".
 *
 * - Opt-in per account and per browser (state.ts), off by default, hidden
 *   and wiped when the organisation forbids it (policy.json
 *   `organisation.devices.noOffline`, per account) and in Lite.
 * - While on, the local store (lib/store, a database in a worker) keeps the
 *   account's mail in sync by itself, and the JMAP client asks it when the
 *   network is gone. This file is the orchestration around it: who may use
 *   it, when it syncs and flushes, the wipes.
 * - Changes and sends made offline wait in the store's outbox and go out in
 *   order once the server answers again and the organisation's policy was
 *   fetched afresh (flush.ts).
 * - Everything is wiped at a full sign-out, by lib/sign-out-cleanup.ts; for one
 *   account when it signs out, is removed or switches offline mode off, and when
 *   the organisation forbids it (checked on every policy fetch). An account the
 *   app drops by itself keeps its data for 30 days or the next sign-in, hidden from
 *   everyone else: when it couldn't confirm the login (an outage, an unknown
 *   refusal, a session cookie that ran out), at the organisation's session limit,
 *   and when the server refuses the login (`invalid_grant`, a lasting 401), unless
 *   the organisation asks for deletion at once (lib/offline/device-wipe.ts). Unsent
 *   messages a sign-out deletes without the user's word are named (lost.ts).
 */

import { reportNotTold } from '@/lib/jmap/not-told';
import { onStoreKeyMissing, storeKeyLayers } from '@/lib/app-lock/controller';
import { IS_LITE } from '@/lib/lite';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { ReplyAnswer } from '@/lib/outgoing/composer-send-options';
import { debug } from '@/lib/debug';
import { errorMessage } from '@/lib/error-message';
import { NO_SESSION_YET } from '@/lib/store/worker/protocol';
import { JMAPClient } from '@/lib/jmap/client';
import { listAccountRecords } from '@/lib/store/client/keys';
import { rescuedDraftsOf } from '@/lib/popout/rescued-drafts';
import { generateUUID } from '@/lib/uuid';
import { forgetBeside, hasUnsentBeside, moveBeside } from './beside-store';
import { isPopoutWindow } from '@/lib/popout/window-role';
import { webLocks } from '@/lib/web-locks';
import { desktopJmapBase } from '@/lib/desktop/jmap-route';
import { devicesForAccount, devicesForNoOne, signedInAccountIds } from '@/lib/device-policy';
import { useAccountSubjects } from '@/lib/org/account-subjects';
import { labelsPolicyFor } from '@/lib/outgoing/classification';
import { getSendGuardSource, guardState, guardsSending } from '@/lib/plugin-send-guards';
import { emitPushStateChange } from '@/lib/push-events';
import { requestOutboxSync } from '@/lib/pwa-notify/outbox-sync';
import { emitStoreEvent } from '@/lib/offline/store-events';
import { STORAGE_ERROR_AREA, type StoreEvent, type StoreScope, type StoreUsage } from '@/lib/store/area';
import type { DraftError } from '@/lib/store/drafts/pending';
import { configureStore, getStore, type StorePageHooks } from '@/lib/store/client/api';
import { headerValue, type RawHeader } from '@/lib/store/mail/headers';
import { purgeStoreFiles } from '@/lib/store/client/purge';
import type { StoreSession } from '@/lib/store/engine/transport';
import { onAccountRemoved, useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { usePolicyStore, whenPolicySettled } from '@/stores/policy-store';
import { onBeforeSignOut, onFullSignOut } from '@/lib/sign-out-cleanup';
import { accountRefusedByDesktopPolicy } from '@/lib/desktop/refused-accounts';
import { generateMessageId } from '@/lib/jmap/email-submission';
import { setOfflineHooks } from '@/lib/jmap/offline-hooks';
import { isNetworkFailure } from '@/lib/jmap/core/interceptor';
import { SendNotStartedError, type OfflineClientRef, type OfflineHooks } from '@/lib/jmap/offline-hooks';
import type { JmapMethodCall as OfflineMethodCall, JmapResponse as OfflineResponse } from '@/lib/jmap/core/protocol';
import type { TellingReason } from '@/lib/jmap/not-told';
import type { RealRecord } from '@/lib/jmap/stand-in-ids';
import type { SendEmailResult } from '@/lib/jmap/types';
import { setOutboxHooks, type OutboxHooks } from './outbox-hooks';
import {
  heldFile,
  holdFile,
  queueSend,
  readLocalDrafts,
  readQueue,
  type OutboxEntry,
} from './queue';
import { isLocalBlobId, type OutboxError, type OutboxSummary, type PolicyFingerprint, type SendItem } from '@/lib/store/outbox/items';
import { rulesGotStricter, rulesInForce, senderOf } from './outgoing-rules';
import { clearHandoffs } from '@/lib/launch-handoff';
import {
  clearEvicted,
  EVICTED_KEEP_MS,
  forgetAccountState,
  forgetAllAccountState,
  forgetStoreOwners,
  forgetMailSnapshot,
  isEvicted,
  isOfflineNow,
  OFFLINE_ACCOUNTS_KEY,
  OFFLINE_HEALTH_KEY,
  OFFLINE_SCOPE_KEY,
  readEnabled,
  readEnabledFrom,
  readEvicted,
  readStoredChoices,
  readStoredHealth,
  serverKey,
  setServerDown,
  useOfflineStore,
  visibleAccounts,
  changeEnabled,
  writeChoice,
  writeEnabled,
  writeHealth,
  type AreaConflict,
  type OutboxRow,
  type UserChoice,
  storeIsOf,
  isSameServer,
  ownerOfSession,
  storeOwner,
  type StoreOwner,
  STORAGE_FULL,
  STORE_NOT_CLEARED,
  noteChangedOwner,
  OFFLINE_SET_ASIDE_KEY,
  SET_ASIDE_PREFIX,
  readSetAside,
  holdsWhatIsBeside,
  writeSetAside,
  type SetAside,
} from './state';
import { effectiveScope, offlineDefaultOn, olderThanCap, platformDefault, userChoiceFor, type EffectiveScope } from './scope';
import { keptCopyUsable, offlineActive, offlineAllowed, offlineSupported, policyDecided, scopeDecided } from './availability';
import { deleteDatabase, hasIndexedDb } from '@/lib/idb';
import { isStandaloneDisplayMode } from '@/lib/standalone-display';
import { readPersistence, requestPersistence } from './storage-health';
import { nextProgress } from './sync-progress';
import { flushQueue, LOOKUP_WAIT_MS, SENDING_STALE_MS, settleStaleSends } from './flush';
import { moveLegacyOutbox, strandedLegacyMessages } from './migrate-legacy';
import { LEGACY_DB_NAME } from './legacy-db-name';
import { deleteShellCaches, tellServiceWorker } from './shell';
import { rememberLost } from './lost';
import { forgetEvictedSecrets } from './evicted-secrets';
import { clearDesktopSurfaces } from '@/lib/desktop/bridge';
import { addSleepHandler, reportStoreCreatedMail } from '@/lib/desktop/system-events';

export type OfflineNotice =
  | { kind: 'queued'; subject: string }
  | { kind: 'sent'; subject: string }
  | { kind: 'send-failed'; subject: string; error: OutboxError }
  | { kind: 'held'; subject: string }
  | { kind: 'lost'; subjects: string[] }
  | { kind: 'conflict'; count: number }
  | { kind: 'draft-refused'; subject: string; error: DraftError }
  | { kind: 'draft-conflict'; subject: string }
  | { kind: 'storage-failed' }
  | { kind: 'store-unavailable' }
  | { kind: 'key-unprotected' }
  | { kind: 'rekey-failed' }
  | { kind: 'store-reset'; lost?: number }
  | { kind: 'legacy-stranded' }
  | { kind: 'set-aside'; state: 'checking' | 'own' | 'kept'; waiting: Waiting | null }
  | { kind: 'default-on' }
  | { kind: 'refused-delete' }
  | { kind: 'refused-other' }
  | { kind: 'forbidden' }
  | { kind: 'back-online-reload' };

let notifier: ((notice: OfflineNotice) => void) | null = null;
/**
 * The store opens at a start from the local copy, before the host component has
 * mounted. What it has to say by then, like "this store couldn't be read", waits.
 */
const earlyNotices: OfflineNotice[] = [];
const MOST_EARLY_NOTICES = 10;

export function notify(notice: OfflineNotice): void {
  if (notifier) notifier(notice);
  else if (earlyNotices.length < MOST_EARLY_NOTICES) earlyNotices.push(notice);
}

/** Where the notices go (the host component turns them into toasts). Null: nothing is there at the moment. */
export function setOfflineNotifier(fn: ((notice: OfflineNotice) => void) | null): void {
  notifier = fn;
  if (fn) for (const notice of earlyNotices.splice(0)) fn(notice);
}

// ---- Who may use it ----

/** A dropped account's data isn't judged by the groups of whoever is signed in now. */
function policyOfKept(account: string) {
  return isEvicted(account) ? devicesForNoOne() : devicesForAccount(account);
}

/** What this account keeps here: the organisation's policy over the user's choice over the platform's default. */
export function scopeForAccount(account: string): EffectiveScope {
  return effectiveScope(account, userChoiceFor(account), policyOfKept(account), platformDefault());
}

/** The local account a JMAP client belongs to. */
export function accountForClient(client: OfflineClientRef): string | null {
  const account = listedAccountOf(client);
  if (!account || !useOfflineStore.getState().enabled.includes(account)) return account;
  // One that answers from the store itself has its session from there.
  return client.isOfflineOnly?.() || storeIsOf(account, client) ? account : null;
}

function listedAccountOf(client: OfflineClientRef): string | null {
  const auth = useAuthStore.getState();
  if (client === (auth.client as unknown) && auth.activeAccountId) return auth.activeAccountId;
  for (const [id, c] of auth.getAllConnectedClients()) if ((c as unknown) === client) return id;
  const server = client.getServerUrl().replace(/\/+$/, '');
  const user = client.getUsername();
  const entry = useAccountStore.getState().accounts.find((a) => a.serverUrl.replace(/\/+$/, '') === server && a.username === user);
  return entry?.id ?? null;
}

/** The client everything kept for an account is sent with. None until the store is known to be its. */
function onlineClientFor(account: string) {
  const client = useAuthStore.getState().getClientForAccount(account);
  if (!client || withoutSession(client) || client.isOfflineOnly() || !storeIsOf(account, client)) return null;
  return client;
}

/** The demo's client: no JMAP session behind it, so nothing to keep a copy of. */
function withoutSession(client: IJMAPClient): boolean {
  return client.getClientKind() === 'demo';
}

// ---- The store's way to this tab ----

/** How long a tab that took over the store waits for the policy before going on as if it hadn't heard. */
const OWNER_POLICY_WAIT_MS = 5_000;

/**
 * A policy the server sent this recently is the one this start fetched, and current for a
 * tab taking over the store. A takeover later on (a tab that sat in the background) fetches.
 */
const OWNER_POLICY_FRESH_MS = 10_000;

/** A full disk stays full: once in a while is enough to say so. */
const STORAGE_NOTICE_MS = 30 * 60_000;
let lastStorageNotice = 0;
let lastUnavailableNotice = 0;

/** The store won't open: what waits in it is out of reach, and the user should know why. */
function noteStoreUnavailable(): void {
  if (useOfflineStore.getState().enabled.length === 0) return;
  const now = Date.now();
  if (now - lastUnavailableNotice < STORAGE_NOTICE_MS) return;
  lastUnavailableNotice = now;
  notify({ kind: 'store-unavailable' });
}

const storeHooks: StorePageHooks = {
  keyLayers: storeKeyLayers,
  onKeyWrapFailed() {
    if (useOfflineStore.getState().keyUnprotected) return;
    useOfflineStore.setState({ keyUnprotected: true });
    notify({ kind: 'key-unprotected' });
  },
  onRekeyFailed(account) {
    useOfflineStore.setState((s) => ({ rekey: { ...s.rekey, [account]: 'failed' } }));
    notify({ kind: 'rekey-failed' });
  },
  onKeyLocked: onStoreKeyMissing,
  inputs(account) {
    const client = onlineClientFor(account);
    return {
      session: (client?.getSessionSnapshot() as StoreSession | undefined) ?? null,
      auth: client?.getAuthHeader() || null,
      // Until the policy is known the store keeps its last scope, so a slow
      // start doesn't read as a wider window that has to be fetched.
      scope: scopeDecided(account) ? scopeForAccount(account).scope : undefined,
      invertedKeywordSort: client?.keywordSortInverted() ?? null,
    };
  },
  async refreshAuth(account) {
    const client = onlineClientFor(account);
    if (!client) return null;
    // Through the client: a 401 there runs its token renewal or re-auth.
    await client.requestNetworkOnly([['Core/echo', {}, '0']]);
    return client.getAuthHeader() || null;
  },
  async ownerTaken() {
    void settleSetAside().catch(() => {});
    // This tab may have sat in the background: its policy can be old. Not at a
    // start, where the store usually changes hands while the page's first
    // fetch is on its way or has just answered: that one is current.
    await Promise.race([
      usePolicyStore.getState().fetchPolicyIfOlder(OWNER_POLICY_FRESH_MS),
      new Promise((resolve) => setTimeout(resolve, OWNER_POLICY_WAIT_MS)),
    ]);
  },
  onStoreLost(account) {
    // Whoever is here wasn't signed in to a dropped account: nothing to tell them.
    if (isEvicted(account)) return;
    const lost = useOfflineStore.getState().health[account]?.pending ?? 0;
    useOfflineStore.setState((s) => ({ storeLost: [...new Set([...s.storeLost, account])] }));
    writeHealth(account, { pending: 0, reset: { at: Date.now(), lost } });
    notify({ kind: 'store-reset', lost });
    void refreshQueueState();
  },
  onEvent: onStoreEvent,
};

/** What a store event means for this tab, including one that came from another tab. */
export function onStoreEvent(event: StoreEvent): void {
  emitStoreEvent(event);
  if (event.type === 'created' && event.collection === 'Email') {
    const client = onlineClientFor(event.account);
    if (client) reportStoreCreatedMail(client, event.jmap, event.ids);
  }
  if (event.type === 'notTold') reportNotTold(event.reasons);
  if (event.type === 'synced') {
    useOfflineStore.setState((s) => {
      const { [event.account]: _full, ...storageFull } = s.storageFull;
      const { [event.account]: _progress, ...progress } = s.progress;
      return { lastSyncedAt: { ...s.lastSyncedAt, [event.account]: event.at }, storageFull, progress };
    });
    writeHealth(event.account, { lastSync: event.at });
    forgetMailSnapshot(event.account);
    void refreshUsage();
    // A pass also sends what the calendar and contacts have waiting.
    void refreshQueueState();
  }
  if (event.type === 'rekey') {
    useOfflineStore.setState((s) => {
      const { [event.account]: _before, ...rest } = s.rekey;
      return { rekey: event.percent >= 100 ? rest : { ...rest, [event.account]: event.percent } };
    });
  }
  if (event.type === 'progress') {
    useOfflineStore.setState((s) => ({ progress: { ...s.progress, [event.account]: nextProgress(s.progress[event.account], event, Date.now()) } }));
  }
  if (event.type === 'changed' && event.collections.includes('Outbox')) refreshQueueAfterEvent();
  if (event.type === 'error' && event.area === STORAGE_ERROR_AREA) {
    useOfflineStore.setState((s) => ({ storageFull: { ...s.storageFull, [event.account]: s.storageFull[event.account] ?? Date.now() } }));
    const now = Date.now();
    if (now - lastStorageNotice < STORAGE_NOTICE_MS) return;
    lastStorageNotice = now;
    notify({ kind: 'storage-failed' });
  }
}

// ---- What the client asks and tells ----

/** Parts cut short for a list view aren't what the user opened. */
function hasWholeText(email: { bodyValues?: Record<string, { isTruncated?: boolean }> }): boolean {
  const values = Object.values(email.bodyValues ?? {});
  return values.length > 0 && !values.some((value) => value?.isTruncated);
}

/** Mutating calls the device can't take: a submission, an import, calendar and contact changes. */
const NEEDS_SERVER = /^(EmailSubmission\/set|Email\/import|CalendarEvent\/set|ContactCard\/set|AddressBook\/set|Calendar\/set|Mailbox\/set|FileNode\/set|SieveScript\/set|VacationResponse\/set|Identity\/set)/;
let lastRefusalNotice = 0;

function noticeRefused(client: OfflineClientRef, answered: OfflineResponse | null, methodCalls: OfflineMethodCall[]): void {
  // Online, with the server answering: the store only stood in for a moment (a draft
  // waiting from last time, at a start). The outbox retries by itself; "this needs a
  // connection" would be wrong.
  const online = typeof navigator === 'undefined' || navigator.onLine !== false;
  if (online && !useOfflineStore.getState().downServers.includes(serverKey(client.getServerUrl()))) return;
  const refusedCall = methodCalls.some(([name, , id]) => NEEDS_SERVER.test(name)
    && (!answered || answered.methodResponses.some(([responseName, , responseId]) => responseId === id && responseName === 'error')));
  const refusedChange = answered?.methodResponses.some(([name, result]) => name === 'Email/set' && result?.notUpdated) ?? false;
  if (!refusedCall && !refusedChange) return;
  const now = Date.now();
  if (now - lastRefusalNotice < 5_000) return;
  lastRefusalNotice = now;
  const emptied = answered?.methodResponses.some(([name, result]) => name === 'Email/set'
    && Object.values((result?.notUpdated ?? {}) as Record<string, { type?: string }>).some((error) => error.type === 'invalidProperties'));
  notify({ kind: emptied ? 'refused-delete' : 'refused-other' });
}

/** What the store may keep for later when it answers for the server. */
const QUEUEING_METHOD = /^(Email|CalendarEvent|Calendar|ContactCard|AddressBook)\/set$/;

const probes = new Map<string, Promise<boolean>>();
/** A black-holed connection never answers the probe either. */
const PROBE_TIMEOUT_MS = 5_000;

/**
 * Whether a mail server is gone. Browsers report a refusal without CORS
 * headers (Stalwart answering "too many requests at once") the same way as
 * no network at all, so the server is asked once more without CORS: only
 * when that fails too is the server counted as gone, and sends to it go to
 * the outbox. Per server, so one server down doesn't hold the others' mail.
 */
export function probeServer(serverUrl: string): Promise<boolean> {
  const key = serverKey(serverUrl);
  const running = probes.get(key);
  if (running) return running;
  const probe = (async () => {
    try {
      await fetch(`${desktopJmapBase(serverUrl.replace(/\/+$/, ''))}/.well-known/jmap`, { mode: 'no-cors', cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
      if (setServerDown(serverUrl, false)) scheduleFlushAll(500);
      return false;
    } catch {
      setServerDown(serverUrl, true);
      return true;
    }
  })().finally(() => { probes.delete(key); });
  probes.set(key, probe);
  return probe;
}

const hooks: OfflineHooks = {
  skipNetwork(client) {
    if (typeof navigator === 'undefined' || navigator.onLine !== false) return false;
    return keptCopyUsable(accountForClient(client));
  },
  async answer(client, methodCalls, options) {
    const account = accountForClient(client);
    if (!keptCopyUsable(account) || !account) return null;
    let answered: OfflineResponse | null = null;
    try {
      // A draft whose connection broke may be on the server already.
      const calls = options?.networkTried
        ? methodCalls.map((call): OfflineMethodCall => (call[0] === 'Email/set' && call[1].create ? [call[0], { ...call[1], networkTried: true }, call[2]] : call))
        : methodCalls;
      answered = await getStore().answer(account, calls);
    } catch {
      // The store couldn't start or lost its owner: as if nothing were kept.
    }
    noticeRefused(client, answered, methodCalls);
    if (answered && methodCalls.some(([name]) => QUEUEING_METHOD.test(name))) {
      requestOutboxSync();
      void refreshQueueState();
    }
    return answered;
  },
  async resolveStandIns(client, ids) {
    const account = accountForClient(client);
    if (!keptCopyUsable(account) || !account) return {};
    const ask = (call: string) => getStore().area<Record<string, RealRecord | null>>(account, call, { ids }).catch(() => ({} as Record<string, RealRecord | null>));
    const [drafts, events] = await Promise.all([ask('drafts.resolveStandIns'), ask('calendar.resolveStandIns')]);
    return Object.fromEntries(ids.map((id) => [id, events[id] ?? drafts[id] ?? null]));
  },
  resolveHeldAttachments(client, attachments, accountId) {
    return resolveHeld(client, attachments, accountId);
  },
  fileOpened(client, accountId, id) {
    const account = accountForClient(client);
    if (!offlineActive(account) || !account) return;
    void getStore().area(account, 'files.noteOpened', { jmap: accountId, id }).catch(() => {});
  },
  async searchLocal(client, methodCalls) {
    const account = accountForClient(client);
    if (!keptCopyUsable(account) || !account) return null;
    try {
      return await getStore().answer(account, methodCalls);
    } catch {
      return null;
    }
  },
  record(client, methodCalls, response) {
    // The store syncs by itself. What it may not have is a message the user
    // opened from outside the chosen window, so only those come through here.
    const account = accountForClient(client);
    if (!offlineActive(account) || !account) return;
    for (const [name, result, callId] of response.methodResponses) {
      if (name === 'CalendarEvent/set' && result && typeof result === 'object') {
        const hasChanges = (result.created && Object.keys(result.created as object).length > 0)
          || (result.updated && Object.keys(result.updated as object).length > 0)
          || (Array.isArray(result.destroyed) && result.destroyed.length > 0);
        if (hasChanges) {
          const args = methodCalls.find(([n, , id]) => id === callId && n === name)?.[1];
          const jmap = (result.accountId as string) || (args?.accountId as string) || client.getAccountId();
          const state = typeof result.newState === 'string' && result.newState ? result.newState : String(Date.now());
          void getStore().noteStateChange(account, { [jmap]: { CalendarEvent: state } }).catch(() => {});
        }
        continue;
      }
      if (name !== 'Email/get' || !Array.isArray(result?.list)) continue;
      // Past the organisation's cap a message isn't kept, however it got opened.
      const cap = devicesForAccount(account).offlineMaxDays;
      const now = Date.now();
      const opened = (result.list as Array<{ bodyValues?: Record<string, { isTruncated?: boolean }>; receivedAt?: unknown }>)
        .filter((email) => hasWholeText(email) && !olderThanCap(email.receivedAt, cap, now));
      if (opened.length === 0) continue;
      const args = methodCalls.find(([n, , id]) => id === callId && n === name)?.[1];
      const jmap = (result.accountId as string) || (args?.accountId as string) || client.getAccountId();
      // Copied now: callers change the answer's objects after this returns.
      const emails = JSON.parse(JSON.stringify(opened)) as unknown[];
      void getStore().area(account, 'mail.recordOpened', { jmap, emails }).catch(() => {});
    }
  },
  noteNetwork(client, reachable) {
    if (reachable) {
      if (setServerDown(client.getServerUrl(), false)) scheduleFlushAll(500);
    } else {
      void probeServer(client.getServerUrl());
    }
  },
  async serverGone(client, error) {
    if (!keptCopyUsable(accountForClient(client))) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
    // The proxy answered, so a probe would pass; the server behind it is what's gone.
    if (error instanceof Error && error.name === 'GatewayError') {
      setServerDown(client.getServerUrl(), true);
      return true;
    }
    return probeServer(client.getServerUrl());
  },
  stateChange(client, change) {
    const account = accountForClient(client);
    if (!offlineActive(account) || !account || !change.changed) return;
    void getStore().noteStateChange(account, change.changed).catch(() => {});
  },
  async blob(client, blobId, jmap) {
    const account = accountForClient(client);
    if (!account || !keptCopyUsable(account)) return null;
    if (isLocalBlobId(blobId)) return heldFile(account, blobId);
    // An attachment, or a file from the Files area.
    const kept = await getStore().area<KeptBlob | null>(account, 'mail.getBlob', { jmap, blobId }).catch(() => null)
      ?? await getStore().area<KeptBlob | null>(account, 'files.blob', { jmap, blobId }).catch(() => null);
    if (!kept) return null;
    return new Blob(kept.blob ? [kept.blob] : [kept.data as BlobPart], { type: kept.type || 'application/octet-stream' });
  },
  recordBlob(client, blobId, jmap, blob) {
    const account = accountForClient(client);
    if (!account || !offlineActive(account) || blob.size > MAX_RECORDED_BLOB_BYTES) return;
    // Filed under its kept message by the store: never a whole message an
    // export reads, never a stray file.
    void blob.arrayBuffer()
      .then((buffer) => getStore().area(account, 'mail.recordBlob', { jmap, blobId, type: blob.type || null, data: new Uint8Array(buffer) }))
      .catch(() => {});
  },
  async holdUpload(client, file, accountId) {
    const account = accountForClient(client);
    if (!account || !keptCopyUsable(account)) return null;
    return holdFile(account, file, file.name, accountId);
  },
};

interface KeptBlob { type: string | null; blob?: Blob; data?: Uint8Array }

/** Files attached offline, uploaded now that the server answers. An outage here means nothing went anywhere. */
async function resolveHeld<T extends { blobId: string }>(client: OfflineClientRef, attachments: T[], accountId?: string): Promise<T[]> {
  const account = accountForClient(client);
  if (!account || !attachments.some((a) => isLocalBlobId(a.blobId))) return attachments;
  const real = onlineClientFor(account);
  if (!real) return attachments;
  const out: T[] = [];
  for (const attachment of attachments) {
    if (!isLocalBlobId(attachment.blobId)) { out.push(attachment); continue; }
    const file = await heldFile(account, attachment.blobId);
    if (!file) throw Object.assign(new Error('A file attached offline is no longer on this device'), { name: 'OfflineFileMissingError' });
    try {
      const { blobId } = await real.uploadBlob(file, { accountId, noHold: true });
      // Held again after all: that's no upload.
      if (isLocalBlobId(blobId)) throw new SendNotStartedError();
      out.push({ ...attachment, blobId });
    } catch (error) {
      if (isNetworkFailure(error)) throw new SendNotStartedError(error);
      throw error;
    }
  }
  return out;
}

/** Attachments and images opened while online are kept up to this size. */
const MAX_RECORDED_BLOB_BYTES = 5 * 1024 * 1024;

// ---- The outbox ----

function summaryOf(args: unknown[]): OutboxSummary {
  const [to, subject, , cc, bcc] = args as [string[] | undefined, string | undefined, unknown, string[] | undefined, string[] | undefined];
  return { subject: subject ?? '', to: [...(to ?? []), ...(cc ?? []), ...(bcc ?? [])] };
}

/** Thrown instead of queueing while a plugin that may have to see the message isn't running. */
export class OfflinePluginsDownError extends Error {
  constructor() {
    super('A plugin is not running offline');
    this.name = 'OfflinePluginsDownError';
  }
}

/**
 * An enabled plugin isn't running (after a start without the network the
 * plugins can't load). It may be the user's signing or encryption plugin,
 * or a send check, so the message isn't queued: it would go out without it.
 */
export function pluginsNotRunning(): boolean {
  const source = getSendGuardSource();
  if (!source) return false;
  const { plugins, pluginsOff } = source.snapshot();
  if (pluginsOff) return false;
  return plugins.some((plugin) => plugin.status !== 'disabled' && plugin.status !== 'installed' && guardState(plugin) !== null);
}

/** The send checks the organisation requires now (forced plugins that check sends). */
function requiredGuards(): string[] {
  const source = getSendGuardSource();
  if (!source) return [];
  const { plugins, forced, pluginsOff } = source.snapshot();
  if (pluginsOff) return [];
  return [...new Set(plugins.filter((plugin) => forced(plugin) && guardsSending(plugin)).map((plugin) => plugin.id))].sort();
}

export function policyFingerprint(account: string, hasLabel: boolean, item?: SendItem): PolicyFingerprint {
  const labels = labelsPolicyFor({ accountId: account, email: item && senderOf(item) });
  return {
    labelRequired: labels.required && labels.list.length > 0, hasLabel, guards: requiredGuards(),
    ...(item ? { rules: rulesInForce(account, item) } : {}),
  };
}

/** The organisation's rules got stricter since the message was finished. */
export function stricterNow(entry: OutboxEntry): boolean {
  const then = entry.fingerprint;
  if (!then) return false;
  const now = policyFingerprint(entry.account, then.hasLabel, entry.item);
  if (now.labelRequired && !then.hasLabel) return true;
  if (now.guards.some((id) => !then.guards.includes(id))) return true;
  return rulesGotStricter(entry.account, entry.item, then.rules);
}

function queuedResult(outboxId: number): SendEmailResult {
  return { scheduled: false, queued: true, outboxId };
}

const outbox: OutboxHooks = {
  shouldQueue(client) {
    const account = accountForClient(client);
    if (!account || !keptCopyUsable(account)) return false;
    // A local copy has no way to the server, whatever the probes last said.
    if (client.isOfflineOnly?.()) return true;
    return isOfflineNow(client.getServerUrl()) || (typeof navigator !== 'undefined' && navigator.onLine === false);
  },
  async queueEmail(client, args) {
    const account = accountForClient(client);
    if (!account) throw new Error('No account for this send');
    if (pluginsNotRunning()) throw new OfflinePluginsDownError();
    const options = { ...((args[15] as Record<string, unknown> | undefined) ?? {}) };
    delete options.outbox;
    const stored = [...args.slice(0, 15), options];
    const summary = summaryOf(stored);
    const labelled = !!options.labelHeaders && Object.keys(options.labelHeaders as object).length > 0;
    // Fixed now and kept across retries: how a lost response is told from a send that never arrived.
    // Only its domain is used, and the sender may be written "Name <address>".
    const sender = ((args[6] as string | undefined) || client.getUsername()).replace(/>.*$/, '');
    const messageId = generateMessageId(sender);
    const item: SendItem = { kind: 'email', args: stored };
    const id = await queueSend(account, summary, item, policyFingerprint(account, labelled, item), messageId);
    await refreshQueueState();
    notify({ kind: 'queued', subject: summary.subject });
    return queuedResult(id);
  },
  async queueRaw(client, raw, options) {
    const account = accountForClient(client);
    if (!account) throw new Error('No account for this send');
    if (pluginsNotRunning()) throw new OfflinePluginsDownError();
    const held = await holdFile(account, raw, 'message.eml');
    const { summary, sender, labelled, messageId } = await rawSummary(raw);
    const item: SendItem = { kind: 'raw', blobId: held.blobId, ...options, ...(sender ? { sender } : {}), ...(labelled ? { labelled } : {}) };
    const id = await queueSend(account, summary, item, policyFingerprint(account, labelled, item), messageId);
    await refreshQueueState();
    notify({ kind: 'queued', subject: summary.subject });
    return queuedResult(id);
  },
  resolveHeldAttachments(client, attachments) {
    return resolveHeld(client, attachments);
  },
};

/** Subject, recipients, sender, label and Message-ID of a raw message, for the outbox. */
async function rawSummary(raw: Blob): Promise<{ summary: OutboxSummary; sender?: string; labelled: boolean; messageId?: string }> {
  const head = await raw.slice(0, 64 * 1024).text();
  const end = head.search(/\r?\n\r?\n/);
  const headers: RawHeader[] = (end >= 0 ? head.slice(0, end) : head).split(/\r?\n(?![ \t])/).map((field) => {
    const colon = field.indexOf(':');
    return { name: field.slice(0, colon).trim(), value: field.slice(colon + 1) };
  });
  const text = (name: string) => (headerValue({ name, form: 'asText', all: false }, headers) as string | null) ?? '';
  const to = ['to', 'cc'].flatMap((name) => (headerValue({ name, form: 'asAddresses', all: false }, headers) as Array<{ name: string | null; email: string }> | null) ?? [])
    .map((address) => (address.name ? `${address.name} <${address.email}>` : address.email));
  return {
    summary: { subject: text('subject'), to },
    sender: (headerValue({ name: 'from', form: 'asAddresses', all: false }, headers) as Array<{ email: string }> | null)?.[0]?.email,
    labelled: text('sio-label') !== '',
    messageId: text('message-id').match(/<([^>\s]+)>/)?.[1],
  };
}

let eventRefreshRunning = false;
let changedMeanwhile = false;

/** A flush changes every message twice: what comes in during one reload is read by one more after it. */
function refreshQueueAfterEvent(): void {
  if (eventRefreshRunning) {
    changedMeanwhile = true;
    return;
  }
  eventRefreshRunning = true;
  void refreshQueueState().finally(() => {
    eventRefreshRunning = false;
    if (!changedMeanwhile) return;
    changedMeanwhile = false;
    refreshQueueAfterEvent();
  });
}

const EMPTY_QUEUE = { outbox: [], pendingChanges: 0, conflicts: [], areaConflicts: [], waitingChanges: [], untoldEvents: {}, localDrafts: [] };

let queueReads = 0;
/** The latest read the store shows. One that began earlier writes nothing after it, or a message that is gone would come back. */
let shownRead = 0;

/** After an account went: a read still running says nothing about what is left. */
function dropQueueReads(): void {
  shownRead = ++queueReads;
}

/** Reads the queue into the store, for the outbox view and the banner. */
export async function refreshQueueState(): Promise<void> {
  if (!offlineSupported()) return;
  const read = ++queueReads;
  // Nothing is kept for an account that hasn't it on; and opening the
  // store would create it (on the sign-in page, after a sign-out).
  if (visibleAccounts().length === 0) {
    shownRead = read;
    useOfflineStore.setState(EMPTY_QUEUE);
    stopStaleCheck();
    return;
  }
  try {
    // Sends of a tab closed on the way: uncertain, so they can be looked up.
    await settleStaleSends();
    const [{ failed, patches, patchesBy, outbox: entries, conflicts }, drafts] = await Promise.all([readQueue(), readLocalDrafts()]);
    if (failed.length > 0) noteStoreUnavailable();
    const rows: OutboxRow[] = entries.map((entry) => ({
      id: entry.id,
      account: entry.account,
      createdAt: entry.createdAt,
      subject: entry.summary.subject,
      to: entry.summary.to,
      status: entry.status,
      error: entry.error,
    }));
    const accounts = visibleAccounts();
    const areas = await Promise.all(accounts.map(readAreaState));
    if (read < shownRead) return;
    shownRead = read;
    // What an account's store can't tell right now is still there.
    const shown = useOfflineStore.getState();
    const unread = shown.outbox.filter((row) => failed.includes(row.account));
    const unreadDrafts = shown.localDrafts.filter((row) => failed.includes(row.account));
    const changesBy = Object.fromEntries(accounts.map((account, index) => [account, (patchesBy[account] ?? 0) + areas[index].pending]));
    useOfflineStore.setState((s) => ({
      outbox: [...unread, ...rows],
      pendingChanges: patches,
      conflicts,
      localDrafts: [...unreadDrafts, ...drafts],
      areaConflicts: areas.flatMap((area) => area.conflicts),
      waitingChanges: areas.flatMap((area) => area.waiting),
      untoldEvents: Object.fromEntries(accounts.map((account, index) => [account, areas[index].untold])),
      // An account that couldn't answer counts with what it last said.
      changesBy: { ...changesBy, ...Object.fromEntries(failed.map((account) => [account, s.changesBy[account] ?? 0])) },
    }));
    if ([...unread, ...rows].some((row) => row.status === 'sending')) checkStaleSendsLater();
    else stopStaleCheck();
    // What a browser clearing the store would lose. Counted here, and the
    // count is all that's kept outside the store. A store that couldn't be
    // read keeps its last count.
    accounts.forEach((account, index) => {
      if (failed.includes(account)) return;
      const sends = rows.filter((row) => row.account === account).length + drafts.filter((row) => row.account === account).length;
      writeHealth(account, { pending: sends + (patchesBy[account] ?? 0) + areas[index].pending });
    });
  } catch {
    // The store is being deleted, or can't start.
    noteStoreUnavailable();
  }
}

interface StoredCalendarConflict { id: number; createdAt: number; title: string | null; reason: 'refused' | 'changedOnServer' | 'destroyedOnServer'; kind: string; description: string | null; errorType: string | null; telling: TellingReason | null; hasLaterWrite?: boolean }
interface StoredWaitingWrite { id: number; recordId: string; createdAt: number; title: string | null; kind: string; telling: TellingReason | null }
interface StoredContactConflict { id: number; createdAt: number; summary: string; kind: 'refused' | 'changed' | 'gone'; local: { op?: string }; error: string | null }

/** What the calendar and contacts have waiting or couldn't send. An area this build doesn't have counts as empty. */
async function readAreaState(account: string): Promise<{ conflicts: AreaConflict[]; waiting: AreaConflict[]; pending: number; untold: string[] }> {
  const read = <T,>(name: string, none: T) => getStore().area<T | null | undefined>(account, name).then((value) => value ?? none, () => none);
  const [calendar, contacts, calendarPending, contactsPending, waiting] = await Promise.all([
    read<StoredCalendarConflict[]>('calendar.conflicts', []),
    read<StoredContactConflict[]>('contacts.conflicts', []),
    read<number>('calendar.pending', 0),
    read<number>('contacts.pending', 0),
    read<StoredWaitingWrite[]>('calendar.waiting', []),
  ]);
  const conflicts: AreaConflict[] = [
    ...calendar.map((row): AreaConflict => ({
      area: 'calendar',
      account,
      id: row.id,
      createdAt: row.createdAt,
      title: row.title ?? '',
      reason: row.reason === 'refused' ? 'refused' : row.reason === 'destroyedOnServer' ? 'gone' : 'changed',
      destroy: row.kind === 'destroy',
      detail: row.description ?? row.errorType,
      telling: row.telling,
      hasLaterWrite: row.hasLaterWrite,
    })),
    ...contacts.map((row): AreaConflict => ({
      area: 'contacts',
      account,
      id: row.id,
      createdAt: row.createdAt,
      title: row.summary,
      reason: row.kind,
      destroy: row.local?.op === 'destroy',
      detail: row.error,
    })),
  ];
  return {
    conflicts,
    waiting: waiting.filter((row) => row.telling).map((row): AreaConflict => ({
      area: 'calendar',
      account,
      id: row.id,
      createdAt: row.createdAt,
      title: row.title ?? '',
      reason: 'refused',
      destroy: row.kind === 'destroy',
      detail: null,
      telling: row.telling,
      waiting: true,
    })),
    pending: calendarPending + contactsPending,
    untold: [...new Set(waiting.map((row) => row.recordId))],
  };
}

/** The user has seen it: the calendar's or the contacts' copy stays as the server has it. */
export async function dismissAreaConflict(conflict: AreaConflict): Promise<void> {
  await getStore().area(conflict.account, `${conflict.area}.dismissConflict`, { id: conflict.id });
  await refreshQueueState();
}

/** The server of this account can be asked; another account's may be down. */
function canAsk(account: string): boolean {
  const client = onlineClientFor(account);
  return !!client && !isOfflineNow(client.getServerUrl());
}

/** The refused or waiting change is made after all, without telling the others. */
export async function goOnWithoutTelling(conflict: AreaConflict): Promise<void> {
  const params = conflict.waiting && conflict.destroy ? { id: conflict.id, destroy: true } : { id: conflict.id };
  await getStore().area(conflict.account, conflict.waiting ? 'calendar.sendWithoutTelling' : 'calendar.goOnWithoutTelling', params);
  await refreshQueueState();
  if (canAsk(conflict.account)) scheduleFlushAll(0);
}

export async function refreshUsage(): Promise<void> {
  const accounts = visibleAccounts();
  if (!offlineSupported() || accounts.length === 0) return;
  try {
    const settled = await Promise.allSettled(accounts.map((account) => getStore().area<StoreUsage>(account, 'store.usage')));
    // One account's store being in trouble says nothing about the others'.
    useOfflineStore.setState((s) => {
      const usage = { ...s.usage };
      accounts.forEach((account, index) => {
        const result = settled[index];
        if (result.status === 'fulfilled' && result.value) usage[account] = result.value;
      });
      return { usage };
    });
  } catch {
    /* deleted meanwhile */
  }
}

// ---- Sync and flush timing ----

const syncTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function scheduleSync(account: string, delayMs = 2_000): void {
  if (!offlineActive(account)) return;
  const existing = syncTimers.get(account);
  if (existing) clearTimeout(existing);
  syncTimers.set(account, setTimeout(() => {
    syncTimers.delete(account);
    void runSync(account);
  }, delayMs));
}

const syncsRunning = new Set<string>();

export async function runSync(account: string): Promise<void> {
  // Stopped by the device's OS policy (stores/auth-store.ts): its data waits.
  const entry = useAccountStore.getState().accounts.find((candidate) => candidate.id === account);
  if (entry && accountRefusedByDesktopPolicy(entry)) return;
  if (syncsRunning.has(account) || !offlineActive(account)) return;
  const client = onlineClientFor(account);
  if (!client || isOfflineNow(client.getServerUrl())) return;
  syncsRunning.add(account);
  useOfflineStore.setState((s) => ({ syncing: [...new Set([...s.syncing, account])] }));
  try {
    await getStore().ensureOpen(account);
    getStore().refresh(account);
    await getStore().sync(account);
  } catch {
    // Tried again at the next change or in 15 minutes.
  } finally {
    syncsRunning.delete(account);
    useOfflineStore.setState((s) => ({ syncing: s.syncing.filter((id) => id !== account) }));
    void refreshUsage();
  }
}

let flushTimer: ReturnType<typeof setTimeout> | null = null;

export function scheduleFlushAll(delayMs = 1_000): void {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushAll();
  }, delayMs);
}

/** How long after a failed policy fetch the outbox asks again. */
const POLICY_RETRY_MS = 60_000;
/** A lost response with the server still there: nothing else would start the lookup. */
const LOOKUP_AGAIN_MS = LOOKUP_WAIT_MS + 1_000;

/** A send held by the server for undo, from the outbox: the undo toast as after any send. */
function offerUndo(entry: OutboxEntry, result: SendEmailResult): void {
  if (!result.emailSubmissionId || !result.sendAt) return;
  const identityId = entry.item.kind === 'raw' ? entry.item.identityId : (entry.item.args[5] as string | undefined);
  useEmailStore.setState({
    pendingUndoSend: {
      submissionId: result.emailSubmissionId,
      emailId: result.emailId,
      identityId,
      sendAt: result.sendAt,
      isSmime: entry.item.kind === 'raw',
      submissionAccountId: result.submissionAccountId,
      localAccountId: entry.account,
    },
  });
}

/**
 * What the other areas queued. The page may hold stand-in ids for what just
 * went out, so it reads again, the way a push makes it. Only the types go by
 * that way: the "state" isn't one, and nothing stores it.
 */
const AREA_FLUSHES = [
  { call: 'calendar.flush', types: ['Calendar', 'CalendarEvent'] },
  { call: 'contacts.flush', types: ['AddressBook', 'ContactCard'] },
];

/** The page reads these types again. */
function emitTypesChanged(client: NonNullable<ReturnType<typeof onlineClientFor>>, types: string[]): void {
  const role = (useAuthStore.getState().client as unknown) === client ? 'active' : 'background';
  const changed = { [client.getAccountId()]: Object.fromEntries(types.map((type) => [type, 'flushed'])) };
  emitPushStateChange({ '@type': 'StateChange', changed } as never, client, role);
}

/** A change still waits although the server is there, for its mail server to come back say: nothing else would try it again. */
const AREA_RETRY_MS = 5 * 60_000;
let areaTimer: ReturnType<typeof setTimeout> | null = null;

function retryAreasLater(): void {
  if (areaTimer) clearTimeout(areaTimer);
  areaTimer = setTimeout(() => {
    areaTimer = null;
    // Coming back online sends it anyway.
    if (useOfflineStore.getState().enabled.some(canAsk)) void flushAll();
  }, AREA_RETRY_MS);
}

async function flushAreas(account: string, client: NonNullable<ReturnType<typeof onlineClientFor>>): Promise<void> {
  for (const { call, types } of AREA_FLUSHES) {
    // Contacts may not be there in this build: nothing to flush then.
    const tally = await getStore().area<{ sent?: number; conflicts?: number | unknown[]; pending?: number } | null>(account, call).catch(() => null);
    if (!tally) continue;
    if (tally.pending) retryAreasLater();
    const conflicts = Array.isArray(tally.conflicts) ? tally.conflicts.length : tally.conflicts ?? 0;
    if (conflicts > 0) notify({ kind: 'conflict', count: conflicts });
    if (!tally.sent && !conflicts) continue;
    emitTypesChanged(client, types);
  }
}

/** Flags the message a delivered reply or forward answers, in its own login and account. Best effort. */
async function markAnswered(client: IJMAPClient, answer: ReplyAnswer): Promise<void> {
  try {
    await useEmailStore.getState().markEmailKeyword(client, answer.emailId, answer.keyword, {
      clientAccountId: answer.login, accountId: answer.accountId,
    });
  } catch (error) {
    debug.error(`Failed to set ${answer.keyword} after the outbox sent the reply:`, error);
  }
}

export async function flushAll(): Promise<void> {
  if (useOfflineStore.getState().startedOffline) {
    void leaveOfflineStart();
    return;
  }
  // Calendar and contact edits wait in their own areas, so what waits isn't known here.
  const { outbox: rows, enabled } = useOfflineStore.getState();
  if (rows.length === 0 && enabled.length === 0) return;
  // The organisation's current word before anything goes: a label now
  // required, a send check now required or offline mode now forbidden must
  // stop what waited under the old rules.
  const asked = Date.now();
  await usePolicyStore.getState().fetchPolicy();
  // An answer with the public part alone leaves the rules this browser kept: it goes by those.
  if (usePolicyStore.getState().source !== 'server' && !usePolicyStore.getState().answeredSince(asked)) {
    scheduleFlushAll(POLICY_RETRY_MS);
    return;
  }
  enforcePolicy();
  const accounts = new Set([...rows.map((r) => r.account), ...useOfflineStore.getState().enabled]);
  for (const account of accounts) {
    const client = onlineClientFor(account);
    if (!client || !offlineActive(account)) continue;
    await flushQueue(account, client, {
      notify,
      allowed: () => offlineAllowed(account),
      stricterNow,
      onScheduled: offerUndo,
      retryLater: () => scheduleFlushAll(LOOKUP_AGAIN_MS),
      onDraftSent: () => emitTypesChanged(client, ['Email', 'Mailbox', 'Thread']),
      onAnswered: (answer) => void markAnswered(client, answer),
    }).catch(() => {});
    // One of the account's own may have waited for that. The areas take as long as a sync does, and a first one is long.
    void settleSetAside().catch(() => {});
    await flushAreas(account, client);
  }
  await refreshQueueState();
  // One of the account's own may wait for this.
  void settleSetAside().catch(() => {});
  for (const account of useOfflineStore.getState().enabled) scheduleSync(account, 3_000);
}

// ---- Switching it on and off, wiping ----

export async function enableOffline(account: string): Promise<void> {
  if (!offlineAllowed(account)) return;
  if (!readEnabled().includes(account)) {
    let moved = false;
    try {
      await inTurn(async () => {
        moved = await clearTheWay(account);
        // Before anybody else's turn: a second call would find the new store here on no list, and set it aside.
        if (!moved) putOnList(account);
      }, 'goes on');
    } catch (error) {
      // Turned on now, a store still there would be handed to whoever is signed in.
      debug.error(`Could not set aside the store of ${account}:`, error);
      notify({ kind: 'store-unavailable' });
      return;
    }
    if (moved) {
      await whenSettled(account);
      if (readEnabled().includes(account)) return;
    }
  }
  await turnOn(account);
}

/** Before an account is turned on: a store can be there all the same (a wipe that didn't finish, a browser that lost the list). It comes back if it is this account's. True when one was moved. */
async function clearTheWay(account: string): Promise<boolean> {
  if (readEnabled().includes(account)) return false;
  const entries = readSetAside();
  if (onTheirWay(account).some((id) => !entries[id].alone)) throw new Error('A sign-in is on its way');
  const moves = await hasStoreKey(account);
  if (moves) await setStoreAside(account, undefined, { move: true });
  // One that went aside, now or before, can still be open under this id.
  if (Object.values(readSetAside()).some((entry) => entry.account === account)) await getStore().close(account);
  for (const id of onTheirWay(account)) changeSetAside(id, { open: undefined });
  return moves;
}

/** False when the browser wouldn't store the list. */
function putOnList(account: string): boolean {
  // Before the list: an account on the list without a choice is one from before the local store.
  writeChoice(account, { on: true });
  return changeEnabled((enabled) => (enabled.includes(account) ? enabled : [...enabled, account]));
}

async function turnOn(account: string): Promise<void> {
  putOnList(account);
  // Ask the browser not to clear it when space runs low. It may say no, which
  // the settings page shows, with a way to ask again.
  void requestPersistence();
  await getStore().ensureOpen(account).catch(() => {});
  scheduleSync(account, 0);
  // Done once the worker has the app shell too: a reload without a network
  // right after this still starts (lib/offline/shell.ts).
  await tellServiceWorker(true);
}

/** Switches offline mode off for an account (the user confirmed losing unsent mail) and removes everything it kept here. */
export async function disableOffline(account: string): Promise<void> {
  confirmLoss(account);
  clearHandoffs();
  disabling.add(account);
  try {
    changeEnabled((enabled) => enabled.filter((id) => id !== account));
    await wipeAccount(account);
    // Remembered where the app would turn it on by itself.
    if (offlineDefaultOn()) writeChoice(account, { on: false });
  } finally {
    // Agreed for this once, also when nothing was waiting.
    confirmed.delete(account);
    disabling.delete(account);
  }
}

/** On their way off: the desktop default doesn't turn them back on meanwhile. */
const disabling = new Set<string>();

/**
 * Removes everything kept for an account, unsent messages included (the user
 * confirmed), and its key, and starts again from the server if it stays on.
 */
export async function clearAccount(account: string): Promise<void> {
  confirmLoss(account);
  const timer = syncTimers.get(account);
  if (timer) clearTimeout(timer);
  syncTimers.delete(account);
  await nameLost(account, false);
  named.delete(account);
  confirmed.delete(account);
  try {
    await getStore().remove(account);
  } catch {
    // No store: nothing to remove. The key is gone in any case.
  }
  useOfflineStore.setState((s) => ({ storeLost: s.storeLost.filter((id) => id !== account) }));
  writeHealth(account, { pending: 0, reset: undefined, lastSync: undefined, clearedAt: Date.now() });
  useOfflineStore.setState((s) => {
    const { [account]: _usage, ...usage } = s.usage;
    const { [account]: _full, ...storageFull } = s.storageFull;
    const { [account]: _progress, ...progress } = s.progress;
    const { [account]: _synced, ...lastSyncedAt } = s.lastSyncedAt;
    return { usage, storageFull, progress, lastSyncedAt };
  });
  await refreshQueueState();
  if (readEnabled().includes(account)) {
    await getStore().ensureOpen(account).catch(() => {});
    scheduleSync(account, 0);
  }
}

/** The user changed what an account keeps. Written first, so a reload holds to it. */
export function chooseScope(account: string, patch: UserChoice): void {
  // Over what's in force: someone from before the local store has a choice nobody wrote down.
  writeChoice(account, { ...userChoiceFor(account), ...patch });
  // Arrowing through a list passes shorter windows on the way: those prune.
  const waiting = scopeTimers.get(account);
  if (waiting) clearTimeout(waiting);
  scopeTimers.set(account, setTimeout(() => {
    scopeTimers.delete(account);
    pushScope(account);
  }, SCOPE_SETTLE_MS));
}

/** How long a choice has to stay before the store acts on it. */
const SCOPE_SETTLE_MS = 800;
const scopeTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** The store's scope follows the page's answer. Nothing happens in the store if it's the same as before. */
function pushScope(account: string): void {
  if (!visibleAccounts().includes(account) || !scopeDecided(account) || !offlineActive(account)) return;
  const scope: StoreScope = scopeForAccount(account).scope;
  void getStore().setScope(account, scope).then(() => refreshUsage()).catch(() => {});
}

/** The notice about the desktop default was shown on this device. Not account data, so it outlives a sign-out. */
const DEFAULT_ON_NOTICE_KEY = 'bulwark-offline-default-notice';

/**
 * The desktop app keeps mail for every account without asking, unless the
 * organisation forbids it or the user turned it off. Says so once.
 */
function applyDefaultOn(): void {
  if (!offlineDefaultOn() || !offlineSupported()) return;
  for (const account of signedInAccountIds()) {
    if (useOfflineStore.getState().enabled.includes(account) || disabling.has(account) || !scopeDecided(account)) continue;
    const client = useAuthStore.getState().getClientForAccount(account);
    if (client && withoutSession(client)) continue;
    if (!scopeForAccount(account).enabled) continue;
    void enableOffline(account);
    try {
      if (localStorage.getItem(DEFAULT_ON_NOTICE_KEY)) continue;
      localStorage.setItem(DEFAULT_ON_NOTICE_KEY, '1');
    } catch {
      continue;
    }
    notify({ kind: 'default-on' });
  }
}

/** The warning that the store came back empty was read. */
export function dismissStoreReset(account: string): void {
  useOfflineStore.setState((s) => ({ storeLost: s.storeLost.filter((id) => id !== account) }));
  writeHealth(account, { reset: undefined });
}


// ---- Unsent mail a wipe deletes ----

// The user agreed to lose unsent mail (the sign-out question, switching
// offline mode off): no word about it afterwards.
const confirmed = new Set<string>();
// Already named for this sign-out.
const named = new Set<string>();

export function confirmLoss(scope: string): void {
  confirmed.add(scope);
}

async function unsentSubjects(scope: string): Promise<string[]> {
  const known = useOfflineStore.getState();
  let rows: Array<{ account: string; subject: string }> = [...known.outbox, ...known.localDrafts];
  // Reading an account's store would create it if it never had one.
  if (scope !== 'all' && !readEnabled().includes(scope)) return rows.filter((row) => row.account === scope).map((row) => row.subject);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const wanted = scope === 'all' ? undefined : scope;
    const read = Promise.all([readQueue(wanted), readLocalDrafts(wanted)]);
    // A wipe and a sign-out wait for this before they delete anything, and a store
    // with no owner or a silent one takes up to a minute to say so.
    const answer = await Promise.race([read, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), UNSENT_READ_MS); })]);
    if (answer) {
      const [{ outbox: entries }, drafts] = answer;
      rows = [...entries.map((entry) => ({ account: entry.account, subject: entry.summary.subject })), ...drafts];
    }
  } catch {
    // No store: what the state last saw.
  } finally {
    clearTimeout(timer);
  }
  return rows.filter((row) => scope === 'all' || row.account === scope).map((row) => row.subject);
}

/** How long a sign-out waits for the store's word on what would be lost. */
const UNSENT_READ_MS = 2_000;

/**
 * What a sign-out of `scope` would delete: messages, drafts only on this device,
 * and edits the server hasn't got. A draft a waiting send names isn't listed as a
 * draft, so it counts once.
 */
export async function unsentCount(scope: string, waitMs = UNSENT_READ_MS): Promise<{ messages: number; changes: number }> {
  const shown = useOfflineStore.getState();
  const known = { messages: [...shown.outbox, ...shown.localDrafts].filter((row) => scope === 'all' || row.account === scope).length, changes: scope === 'all' ? Object.values(shown.changesBy).reduce((sum, count) => sum + count, 0) : shown.changesBy[scope] ?? 0 };
  const accounts = scope === 'all' ? visibleAccounts() : readEnabled().filter((account) => account === scope);
  if (accounts.length === 0) return known;
  const pendingIn = (account: string, area: string) => getStore().area<number>(account, `${area}.pending`).catch(() => 0);
  const read = (async () => {
    const wanted = scope === 'all' ? undefined : scope;
    const [{ failed, outbox, patches }, drafts] = await Promise.all([readQueue(wanted), readLocalDrafts(wanted)]);
    const edits = await Promise.all(accounts.flatMap((account) => [pendingIn(account, 'calendar'), pendingIn(account, 'contacts')]));
    return {
      // An account that can't answer counts with what it last said.
      messages: outbox.length + drafts.length + [...shown.outbox, ...shown.localDrafts].filter((row) => failed.includes(row.account)).length,
      changes: patches + edits.reduce((sum, count) => sum + count, 0),
    };
  })().catch(() => known);
  return Promise.race([read, new Promise<typeof known>((resolve) => setTimeout(() => resolve(known), waitMs))]);
}

/** How long a wipe waits for the count. A wipe's report is the only record of what it deleted. */
export const UNSENT_FOR_WIPE_MS = 10_000;

/** How long a sign-in waits for what it moved out of the way to be looked at. */
const SETTLE_WAIT_MS = 5_000;
const SETTLE_POLL_MS = 50;
/** How long a store set aside has to open and say whose it is. Nobody waits for that long. */
const ASK_MS = 60_000;
const MAX_ASKS = 5;
/** After this long somebody should know that something of theirs may be missing. */
export const CHECKING_AFTER_MS = 60_000;
/** How long a window waits for its turn to move something. */
const TURN_MS = 10_000;

async function unsentOfAccount(account: string, waitMs: number): Promise<number | null> {
  const shown = useOfflineStore.getState();
  // Reading an account's store would create it if it never had one.
  if (!readEnabled().includes(account)) return [...shown.outbox, ...shown.localDrafts].filter((row) => row.account === account).length;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = Promise.all([readQueue(account), readLocalDrafts(account)])
    .then(([{ failed, outbox: entries }, drafts]) => (failed.length > 0 ? null : entries.length + drafts.length), () => null);
  const answer = await Promise.race([read, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), waitMs); })]);
  clearTimeout(timer);
  return answer;
}

/**
 * How many unsent messages a wipe of `scope` deletes, one account or 'all', hidden
 * accounts included. Null when the store can't say: that isn't the same as none.
 */
export async function unsentForWipe(scope: string, waitMs = UNSENT_FOR_WIPE_MS): Promise<number | null> {
  const accounts = scope === 'all' ? readEnabled() : [scope];
  const counts = await Promise.all(accounts.map((account) => unsentOfAccount(account, waitMs)));
  return counts.includes(null) ? null : (counts as number[]).reduce((sum, count) => sum + count, 0);
}

/** Names the unsent messages a wipe of `scope` deletes, unless the user agreed. */
async function nameLost(scope: string, stillSignedIn: boolean): Promise<void> {
  if (named.has(scope) || named.has('all')) return;
  if (confirmed.has(scope) || confirmed.has('all')) {
    // Agreed once, for this sign-out: the wipes that follow it stay quiet too.
    named.add(confirmed.has('all') ? 'all' : scope);
    confirmed.delete(scope);
    confirmed.delete('all');
    return;
  }
  const subjects = await unsentSubjects(scope);
  if (subjects.length === 0) return;
  named.add(scope);
  rememberLost(subjects);
  if (stillSignedIn) notify({ kind: 'lost', subjects });
}

// ---- Out of the way, and back ----

/** Undefined when it fails or takes too long, `never` for a store nothing was ever put in (lib/store/worker/host.ts). */
async function inTime<T>(work: Promise<T>, ms: number, never: T): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); });
  try {
    return await Promise.race([work.catch((error: unknown) => (errorMessage(error).includes(NO_SESSION_YET) ? never : undefined)), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** What an account wrote here that the server hasn't got. */
export interface Waiting {
  /** Messages and drafts. */
  messages: number;
  /** Calendar and contact edits, and templates where they are set aside with the store. */
  changes: number;
}

const isNothing = (waiting: Waiting | null) => waiting?.messages === 0 && waiting.changes === 0;

/** What waits in the store under `id`. Null: it can't say. */
export async function waitingIn(id: string): Promise<Waiting | null> {
  registerOfflineHooks();
  const pending = (area: string) => getStore().area<number>(id, `${area}.pending`);
  const read = Promise.all([readQueue(id), readLocalDrafts(id), pending('calendar'), pending('contacts')])
    .then(([{ outbox: entries }, drafts, events, cards]): Waiting => ({ messages: entries.length + drafts.length, changes: events + cards }));
  return await inTime(read, UNSENT_FOR_WIPE_MS, { messages: 0, changes: 0 }) ?? null;
}

/** Drops the copies of what the server has, and leaves everything that hasn't reached it. The next sync fetches them. */
export async function renewCopies(account: string): Promise<void> {
  registerOfflineHooks();
  await getStore().area(account, 'store.renewCopies');
  scheduleSync(account);
}

/**
 * One window at a time moves something out of the way or back. A sign-in goes on without its turn
 * when another window hangs with it. What can wait does (`late`: it is tried again), and looks once
 * more whether the owner is still the same (sameQuestion).
 */
async function inTurn(work: () => Promise<void>, late: 'goes on' | 'waits'): Promise<void> {
  const locks = webLocks();
  if (!locks) return work();
  let started = false;
  try {
    await locks.request('bulwark-set-aside', { signal: AbortSignal.timeout(TURN_MS) }, () => { started = true; return work(); });
  } catch (error) {
    if (started || late === 'waits') throw error;
    await work();
  }
}

/** Whether there is a store under this id. A key can outlast the list of accounts: a wipe that didn't finish, a browser that lost the list. */
async function hasStoreKey(id: string): Promise<boolean> {
  if (getStore().hasStore) return getStore().hasStore!(id);
  return listAccountRecords(true).then((records) => records.some((record) => record.account === id), () => false);
}

const changeSetAside = (id: string, change: Partial<SetAside>) => {
  const entry = readSetAside()[id];
  return !!entry && writeSetAside(id, { ...entry, ...change });
};

/** What is on its way, out or back, for this account (SetAside.open). */
const onTheirWay = (account: string) => Object.entries(readSetAside()).filter(([, entry]) => entry.account === account && entry.open).map(([id]) => id);

/**
 * Everything kept under an account's id goes on under one no account can have. Nothing is opened for
 * it: the key moves in one write, so a slow store holds nobody up. Whose it is gets asked later
 * (settleSetAside), under that id: opened under the account's own, a store is handed the session of
 * whoever is signed in. `was`: the owner on record. `beside`: at a sign-in, with what is kept
 * outside the store. A store found when offline mode is turned on goes alone (SetAside.alone).
 * What was cut short before is gone on with, and that is all with `move` false.
 */
async function setStoreAside(account: string, was: StoreOwner | undefined, { move, others = false, beside = false }: { move: boolean; others?: boolean; beside?: boolean }): Promise<void> {
  const begun = onTheirWay(account);
  if (!move && begun.length === 0) return;
  const hasStore = await hasStoreKey(account);
  // Nothing to ask, and nothing on record against it.
  if (!hasStore && !others && begun.length === 0) return;
  // Whoever an earlier one was found to be of, it's another question now.
  for (const [id, entry] of Object.entries(readSetAside())) if (entry.account === account && (entry.own || entry.open)) changeSetAside(id, { own: undefined, unsure: true });
  const withBeside = begun.filter((one) => !readSetAside()[one].alone);
  const all = beside && (move || withBeside.length > 0);
  // Only a store alone was on its way, and it is there.
  if (!hasStore && !all) return;
  // An entry without a store is from before its store moved: this is that store.
  let id = hasStore ? undefined : withBeside[0];
  if (hasStore) for (const one of begun) if (!id && !(await hasStoreKey(one))) id = one;
  if (id && !changeSetAside(id, { at: Date.now(), ...(hasStore ? { was } : {}), ...(all ? { alone: undefined } : {}) })) throw new Error(STORAGE_FULL);
  if (!id) {
    id = `${SET_ASIDE_PREFIX}${generateUUID()}`;
    // On the list first: a store no list knows would never be found again. With nothing to find later, a full browser storage is no reason to stop.
    const listed = writeSetAside(id, { account, at: Date.now(), count: null, unsure: true, open: true, ...(was ? { was } : {}), ...(all ? {} : { alone: true }) });
    if (!listed && (hasStore || await hasUnsentBeside(account))) throw new Error(STORAGE_FULL);
  }
  clearDesktopSurfaces();
  const timer = syncTimers.get(account);
  if (timer) clearTimeout(timer);
  syncTimers.delete(account);
  clearEvicted(account);
  changeEnabled((enabled) => enabled.filter((other) => other !== account));
  if (hasStore) await getStore().moveKey(account, id);
  if (all) {
    await moveBeside(account, id).catch(async (error: unknown) => {
      if (id in readSetAside()) throw error;
      // Nothing of it is unsent: what doesn't fit under another id goes.
      await clearLeftovers(account, account);
      await forgetBeside(account);
    });
  }
  if (!(id in readSetAside())) await clearAsOthers(id, account);
}

/**
 * At a sign-in whose owner the record doesn't prove, and at any start with something still on its
 * way (lib/offline/state.ts checkStoreOwner). Where the store may still be open under the account's
 * id, in this window or another, it is closed before anybody gets in: they would be handed it.
 * `note`: the owner goes on record after that, and before anybody can ask whose the store is.
 * `theirs`: what an earlier sign-in set aside of whoever signs in now.
 */
export async function moveOutOfTheWay(account: string, look: () => { was: StoreOwner | undefined; others: boolean; elsewhere: boolean; move: boolean }, note: () => boolean, theirs: (entry: SetAside) => boolean): Promise<void> {
  registerOfflineHooks();
  try {
    await inTurn(async () => {
      const { was, others, elsewhere, move } = look();
      // On another server, what was there under this login is nothing to anybody any more.
      if (move && elsewhere) noteChangedOwner(account);
      await setStoreAside(account, was, { move, others, beside: true });
      const moved = onTheirWay(account);
      if (moved.length > 0) await getStore().close(account);
      // With the old owner on record, another window would take it for theirs again.
      if (!note() && moved.length > 0) throw new Error(STORAGE_FULL);
      for (const id of moved) changeSetAside(id, { open: undefined });
      // Asked anew, it comes back to the account they sign in to now, which can have another id than before.
      for (const [id, entry] of Object.entries(readSetAside())) if (theirs(entry)) changeSetAside(id, { account, unsure: true });
    }, 'goes on');
    // Asks the other accounts' stores, which nobody here waits for.
    void refreshQueueState();
  } catch (error) {
    debug.error(`Could not set aside what is kept for ${account}:`, error);
    throw new Error(error instanceof Error && error.message === STORAGE_FULL ? STORAGE_FULL : STORE_NOT_CLEARED, { cause: error });
  }
}

/** Waits a moment for what was moved to be settled. A store that takes longer, or that a window of an older version has, comes back later. */
export async function whenSettled(account: string, ms = SETTLE_WAIT_MS): Promise<void> {
  void settleSetAside().catch(() => {});
  const until = Date.now() + ms;
  // One that isn't allowed here waits for the end of the sign-in itself.
  const comes = ({ alone }: SetAside) => !alone || offlineAllowed(account);
  while (Date.now() < until && Object.values(readSetAside()).some((entry) => entry.account === account && entry.unsure && !entry.own && comes(entry))) {
    await new Promise((resolve) => setTimeout(resolve, SETTLE_POLL_MS));
  }
  // Another window brought it back: the rest of the sign-in finds it on.
  const listed = readEnabled();
  if (listed.includes(account) && !useOfflineStore.getState().enabled.includes(account)) adoptEnabled(listed);
  // Not a word before it had its time.
  setTimeout(() => void settleSetAside().catch(() => {}), CHECKING_AFTER_MS);
}

/** The ones being looked at, each by itself: one that hangs holds up no other. `again`: asked for since it began, when it may have seen what was before. */
const settling = new Map<string, { done: Promise<void>; again: boolean }>();

function settleOnce(id: string): Promise<void> {
  const running = settling.get(id);
  if (running) {
    running.again = true;
    return running.done;
  }
  const look = { done: Promise.resolve(), again: true };
  settling.set(id, look);
  look.done = (async () => {
    while (look.again) {
      look.again = false;
      await settle(id).catch((error: unknown) => debug.warn('Something set aside waits on:', error));
    }
  })().finally(() => settling.delete(id));
  return look.done;
}

/**
 * Finds out whose the stores set aside are, and what waits in them. Only the window that owns the
 * stores can open one, so it does this for all of them: at a sign-in, at a start, when another
 * window sets one aside, when it takes the stores over, and with every regular sync.
 */
export async function settleSetAside(): Promise<void> {
  if (isPopoutWindow()) return;
  const unsettled = Object.entries(readSetAside()).filter(([, entry]) => !entry.open && (entry.unsure || entry.count === null)).map(([id]) => id);
  // What has no store any window can settle. At a plain http address there are none.
  const stored = await Promise.all(unsettled.map(hasStoreKey));
  const mine = unsettled.some((_id, at) => stored[at]) && await getStore().ownsStore();
  await Promise.all(unsettled.filter((_id, at) => !stored[at] || mine).map(settleOnce));
  await tellSetAside();
}

async function settle(id: string): Promise<void> {
  const account = readSetAside()[id]?.account;
  try {
    // Somebody can sign in while it is asked: the answer is for the owner before, and it is asked again.
    for (let again = true, tries = 0; again && tries < MAX_ASKS; tries += 1) {
      again = false;
      const entry = readSetAside()[id];
      if (!entry || entry.open) return;
      if (entry.unsure) {
        const same = sameQuestion(entry.account, id);
        const hadStore = await hasStoreKey(id);
        const whose = await whoseIs(id, entry);
        if (whose === null) return;
        await inTurn(async () => {
          if (!(id in readSetAside())) return;
          if (!same() || await hasStoreKey(id) !== hadStore) again = true;
          else await (whose === 'own' ? bringBack(id, account, same) : clearAsOthers(id, account));
        }, 'waits');
      }
      // Nobody waits for the numbers, and it isn't anybody's question any more.
      if (!again && readSetAside()[id]?.unsure === undefined) await countUnsent(id);
    }
  } finally {
    if (id in readSetAside() && await hasStoreKey(id)) await getStore().close(id).catch(() => {});
  }
}

/** Whether nobody has signed in to the account, or is about to, since the answer was looked for. `id`: the one that comes back is on its way itself. */
function sameQuestion(account: string, id: string): () => boolean {
  const owner = JSON.stringify(storeOwner(account));
  return () => JSON.stringify(storeOwner(account)) === owner && onTheirWay(account).every((other) => other === id);
}

/** The session a store set aside keeps. Undefined: it doesn't open. It is open after this. */
const sessionIn = (id: string) => inTime(getStore().area<StoreSession | null>(id, 'mail.session'), ASK_MS, null);

/** Whether a store set aside is the one of the owner the account has now, by the session kept in it. Null: it can't say. */
async function whoseIs(id: string, { account, was }: SetAside): Promise<'own' | 'others' | null> {
  const owner = storeOwner(account);
  if (!owner) return null;
  const otherServer = !!was && !isSameServer(was, owner);
  // With nothing in it to tell by, the owner that was on record is all there is.
  const byRecord = otherServer || (!!was && was.jmap !== owner.jmap) ? 'others' : 'own';
  // Another server is known without asking: a damaged store never answers, and what is beside it waits for that.
  if (otherServer || !(await hasStoreKey(id))) return byRecord;
  const session = await sessionIn(id);
  if (session === undefined) return null;
  if (session === null) return isNothing(await waitingIn(id)) ? byRecord : null;
  const its = ownerOfSession(JMAPClient.fromOfflineSession('', '', session).getAccountId(), owner.server, session);
  const sameServer = its.key && owner.key ? its.key === owner.key : !its.api || !owner.api || its.api === owner.api;
  return sameServer && its.jmap === owner.jmap ? 'own' : 'others';
}

/**
 * Removes the store under the account's id, unless something unsent is in it. It is looked at out
 * of the way: a message written in the meantime would go with it.
 */
async function removeIfNothingUnsent(account: string): Promise<boolean> {
  const id = `${SET_ASIDE_PREFIX}${generateUUID()}`;
  if (!writeSetAside(id, { account, at: Date.now(), count: null, unsure: true, open: true })) return false;
  try {
    await getStore().moveKey(account, id);
    await getStore().close(account);
    if (isNothing(await waitingIn(id))) await getStore().remove(id);
    else {
      await getStore().close(id);
      await getStore().moveKey(id, account);
    }
  } finally {
    // Where it stays for whatever reason, it is one more that is asked for.
    if (await hasStoreKey(id)) changeSetAside(id, { open: undefined });
    else writeSetAside(id, null);
  }
  return !(await hasStoreKey(account));
}

/** False when it stays where it is for now. */
async function moveBack(id: string, account: string, same: () => boolean): Promise<boolean> {
  if (await hasStoreKey(account) && !(await removeIfNothingUnsent(account))) {
    changeSetAside(id, { own: true });
    return false;
  }
  if (!same()) return false;
  await getStore().moveKey(id, account);
  try {
    // A sign-in that didn't wait for its turn found nothing there.
    if (same()) {
      await getStore().close(id);
      return true;
    }
  } catch (error) {
    await getStore().moveKey(account, id);
    throw error;
  }
  await getStore().moveKey(account, id);
  return false;
}

/**
 * Whether what the policy says is said of this account. Before its sign-in is through, only what
 * applies to everyone is known, and nobody is there yet to hear what was deleted.
 */
function hasItsPolicy(account: string): boolean {
  const auth = useAuthStore.getState();
  return auth.isAuthenticated && !!auth.getClientForAccount?.(account) && scopeDecided(account);
}

/** Back under the account's id with everything. Where the store there now has something unsent by itself, neither goes: this one waits. */
async function bringBack(id: string, account: string, same: () => boolean): Promise<void> {
  const hasStore = await hasStoreKey(id);
  // Only the store waits for the organisation's word: it is asked for again with every change of the sign-ins, the policy and the groups.
  if (hasStore && !offlineAllowed(account) && !hasItsPolicy(account)) {
    await moveBeside(id, account);
    changeSetAside(id, { alone: true });
    return;
  }
  // Seen without holding anybody up: usually this one has to wait.
  if (hasStore && await hasStoreKey(account) && !isNothing(await waitingIn(account))) {
    changeSetAside(id, { own: true });
    return;
  }
  // Not on the list as on its way, a start after this was cut short wouldn't ask again.
  if (!changeSetAside(id, { open: true })) return;
  if (hasStore) {
    // The app reads from the account's store all the time, and that would make a new one as soon as there is none.
    const letGo = await getStore().hold(account);
    let there = false;
    try {
      there = await moveBack(id, account, same);
    } finally {
      letGo();
      if (!there && await hasStoreKey(id)) changeSetAside(id, { open: undefined });
    }
    if (!there) return;
  }
  await moveBeside(id, account);
  // Moved out again by a sign-in that didn't wait: that one goes on with it.
  if (await hasStoreKey(id)) return;
  // On the list of accounts and off this one at once. What turning it on waits for comes after.
  // Not on that one, the browser's storage is full: only from here does the next start find it.
  if (!hasStore || putOnList(account)) writeSetAside(id, null);
  if (hasStore && offlineAllowed(account)) void turnOn(account).catch(() => {});
  // Forbidden, it goes the way of any other that was on, and somebody hears of it.
  else if (hasStore) enforcePolicy();
  useAuthStore.setState((state) => ({ connectedAccountsRevision: state.connectedAccountsRevision + 1 }));
  void refreshQueueState();
  scheduleFlushAll(1_000);
}

/** Loaded when it is needed, as everywhere. */
const clearLeftovers = async (...what: Parameters<typeof import('./device-wipe').clearLeftovers>) => (await import('./device-wipe')).clearLeftovers(...what);

/** It isn't the account's: what was beside the store goes, but for what is unsent. Beside a store that went alone, there is only what is the account's. Once, before the account's own things pile up there. */
async function clearAsOthers(id: string, account: string): Promise<void> {
  if (!readSetAside()[id]?.alone) {
    // The other stores can have an old draft to remove through this login: each forgets it before it sends again.
    noteChangedOwner(account);
    await clearLeftovers(id, account, readSetAside()[id]?.at);
    await forgetBeside(id, { unsent: true });
    if (!readEnabled().includes(account)) forgetAccountState(account);
    if (readEnabled().length === 0) {
      clearHandoffs();
      void tellServiceWorker(false);
      void deleteShellCaches();
    }
  }
  changeSetAside(id, { unsure: undefined, own: undefined });
}

/** Of the store of somebody else, what the server has goes. With nothing unsent, all of it. Until it could say, it is asked again. */
async function countUnsent(id: string): Promise<void> {
  if (readSetAside()[id]?.count !== null) return;
  const hasStore = await hasStoreKey(id);
  if (hasStore && await sessionIn(id) === undefined) return;
  const waiting = hasStore ? await waitingIn(id) : { messages: 0, changes: 0 };
  if (!waiting) return;
  const templates = (await import('@/stores/account-templates-store')).useAccountTemplatesStore.getState().unsentOf(id);
  if (isNothing(waiting) && templates === 0 && rescuedDraftsOf(id) === 0) {
    await forgetSetAside(id);
    return;
  }
  if (hasStore) await getStore().area(id, 'store.keepUnsent').catch(() => {});
  changeSetAside(id, { count: waiting.messages, changes: waiting.changes, templates });
}

/** One notice for each thing worth knowing: it is still being looked at, it is theirs and waits, or it is somebody's from before. */
async function tellSetAside(): Promise<void> {
  if (isPopoutWindow()) return;
  for (const [id, entry] of Object.entries(readSetAside())) {
    const state = setAsideState(entry);
    // The notice leads to that account's settings.
    if (!state || entry.told === state || (state === 'checking' && !entry.unsure && entry.told) || !useAuthStore.getState().getClientForAccount(entry.account)) continue;
    changeSetAside(id, { told: state });
    notify({ kind: 'set-aside', state, waiting: state === 'kept' ? waitingSetAside([[id, entry]]) : null });
  }
}

/** What there is to say about something set aside. Null: nothing yet. */
export function setAsideState(entry: SetAside): 'checking' | 'own' | 'kept' | null {
  if (entry.own) return 'own';
  if (entry.unsure || entry.count === null) return Date.now() - entry.at >= CHECKING_AFTER_MS ? 'checking' : null;
  return 'kept';
}

/** What waits in these, together. Null when one of them couldn't be counted yet. */
export function waitingSetAside(entries: Array<[string, SetAside]>): Waiting | null {
  let total: Waiting = { messages: 0, changes: 0 };
  for (const [id, { count, changes = 0, templates = 0 }] of entries) {
    if (count === null) return null;
    total = { messages: total.messages + count + rescuedDraftsOf(id), changes: total.changes + changes + templates };
  }
  return total;
}

/** One of them, on request. While it isn't known whose it is, what lies beside it goes as with somebody else's, the drive first of all: nothing may take that for the account's afterwards. */
export async function dropSetAside(id: string): Promise<void> {
  registerOfflineHooks();
  await inTurn(async () => {
    const entry = readSetAside()[id];
    if (entry && holdsWhatIsBeside(entry)) await clearAsOthers(id, entry.account);
    await forgetSetAside(id);
  }, 'goes on');
}

async function forgetSetAside(id: string): Promise<void> {
  await getStore().remove(id);
  await forgetBeside(id);
  writeSetAside(id, null);
}

/** With a wipe: what was set aside under this account id, or all of it. */
export async function deleteSetAside(account: string | null): Promise<void> {
  registerOfflineHooks();
  for (const [id, entry] of Object.entries(readSetAside())) if (account === null || entry.account === account) await forgetSetAside(id);
}

/** `stays`: the account itself doesn't go, it may just be signing in. */
export async function wipeAccount(account: string, options: { justSignedOut?: boolean; stays?: boolean } = {}): Promise<void> {
  clearDesktopSurfaces();
  const timer = syncTimers.get(account);
  if (timer) clearTimeout(timer);
  syncTimers.delete(account);
  // Waited for a sign-in that never came: whoever is here now mustn't read its
  // subjects. Hidden a moment ago by a sign-out in this tab, it's still the
  // same person, who needs to know what to write again.
  if (isEvicted(account)) {
    if (!options.justSignedOut) named.add(account);
    void forgetEvictedSecrets(account).catch(() => {});
  }
  const before = useOfflineStore.getState();
  if (readEnabled().includes(account) || before.outbox.some((row) => row.account === account) || before.localDrafts.some((row) => row.account === account)) {
    await nameLost(account, useAuthStore.getState().isAuthenticated);
  }
  named.delete(account);
  clearEvicted(account);
  if (readEnabled().includes(account)) {
    changeEnabled((enabled) => enabled.filter((id) => id !== account));
  }
  dropQueueReads();
  forgetAccountState(account);
  // Still signed in (switched off in settings), the record goes on saying whose a store kept later is.
  if (!options.stays && !useAccountStore.getState().accounts.some((entry) => entry.id === account && !entry.awaitingSignIn)) forgetStoreOwners((id) => id === account);
  // Nobody keeps mail here any more: everything goes (and isn't opened
  // again, which would create it anew).
  if (readEnabled().length === 0 && Object.keys(readSetAside()).length === 0) {
    await wipeEverything();
    return;
  }
  try {
    await getStore().remove(account);
  } catch {
    // No store: nothing to remove. The key is gone in any case.
  }
  await refreshQueueState();
  await refreshUsage();
}

/** Nothing of offline mode stays on this device. */
export async function wipeEverything(): Promise<void> {
  clearDesktopSurfaces();
  for (const timer of syncTimers.values()) clearTimeout(timer);
  syncTimers.clear();
  writeEnabled([]);
  dropQueueReads();
  stopStaleCheck();
  // Turned off by hand and still signed in: that stays their word.
  forgetAllAccountState(signedInAccountIds());
  getStore().stop();
  for (const id of Object.keys(readSetAside())) {
    await forgetBeside(id);
    writeSetAside(id, null);
  }
  await purgeStoreFiles();
  void deleteDatabase(LEGACY_DB_NAME);
  await tellServiceWorker(false);
  await deleteShellCaches();
  clearHandoffs();
  confirmed.clear();
  named.clear();
  useOfflineStore.setState({ ...EMPTY_QUEUE, syncing: [], lastSyncedAt: {} });
}

/** The organisation forbids it for an account that has it on: wipe that account. */
export function enforcePolicy(): void {
  const { loaded, missing } = usePolicyStore.getState();
  // With no policy at all nobody has forbidden anything: what's here stays.
  if (!loaded || missing) return;
  for (const account of readEnabled()) {
    if (!policyDecided(account)) continue;
    // What the organisation says, not whether this window can open the store:
    // a blocked store says nothing against the data in it.
    if (policyOfKept(account).noOffline) {
      // Whoever is here now wasn't signed in to a dropped account.
      const someoneElses = isEvicted(account);
      clearHandoffs();
      void wipeAccount(account, { stays: !someoneElses });
      if (!someoneElses) notify({ kind: 'forbidden' });
      continue;
    }
    // A lowered cap prunes what's kept, and a raised one starts fetching.
    pushScope(account);
  }
  applyDefaultOn();
}

// ---- Started without the server ----

const RECONNECT_MS = 30_000;
let reconnecting = false;

/**
 * After a start without the server: once the server answers, sign in for
 * real and replace the device-only clients (no reload). With a message
 * being written that would close the composer, so the user is asked to
 * reload instead.
 */
async function leaveOfflineStart(): Promise<void> {
  if (reconnecting || !useOfflineStore.getState().startedOffline) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  reconnecting = true;
  try {
    const accounts = useAccountStore.getState().accounts;
    const servers = [...new Set(accounts.map((a) => a.serverUrl))];
    const reachable = (await Promise.all(servers.map((url) => probeServer(url).then((gone) => !gone)))).some(Boolean);
    if (!reachable) return;
    const { useUIStore } = await import('@/stores/ui-store');
    if ((useUIStore.getState().composingCount ?? 0) > 0) {
      notify({ kind: 'back-online-reload' });
      return;
    }
    const swapped = await useAuthStore.getState().reconnectOfflineClients();
    if (swapped) {
      useOfflineStore.setState({ startedOffline: false });
      scheduleFlushAll(1_000);
    }
  } finally {
    reconnecting = false;
  }
}

// ---- Starting ----

let started = false;
const cleanups: Array<() => void> = [];

/**
 * The JMAP client's hooks. Separate from startOfflineMode because the auth
 * store needs them before it restores accounts: a start from the local copy
 * asks the store long before the host component mounts.
 */
export function registerOfflineHooks(): void {
  if (!offlineSupported()) return;
  configureStore(storeHooks);
  setOfflineHooks(hooks);
  setOutboxHooks(outbox);
  void moveLegacyOutbox();
  followSetAside();
}

let followingSetAside = false;

/** On every page that has to do with a store, the sign-in page too: it can be the one that owns them, and then nobody else can look at what another window set aside. */
function followSetAside(): void {
  if (followingSetAside) return;
  followingSetAside = true;
  window.addEventListener('storage', (event) => {
    if (event.key !== OFFLINE_SET_ASIDE_KEY && event.key !== null) return;
    useOfflineStore.setState({ setAside: readSetAside() });
    void settleSetAside().catch(() => {});
  });
}

/** What other windows wrote since this page read it: it sat on the sign-in page, where nothing follows them. */
function catchUpWithOtherTabs(): void {
  const known = useOfflineStore.getState();
  const now = { enabled: readEnabled(), setAside: readSetAside(), choices: readStoredChoices(), health: readStoredHealth() };
  const changed = Object.entries(now).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(known[key as keyof typeof now]));
  if (changed.length > 0) useOfflineStore.setState(Object.fromEntries(changed));
}

/** The browser and the desktop app going offline and online, and the tab coming back to front. */
function listenForConnectivity(): void {
  const onOnline = () => {
    useOfflineStore.setState({ browserOffline: false });
    void getStore().setOnline(true).catch(() => {});
    scheduleFlushAll(500);
  };
  const onOffline = () => {
    useOfflineStore.setState({ browserOffline: true });
    void getStore().setOnline(false).catch(() => {});
  };
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  cleanups.push(() => {
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
  });

  // The desktop app going to sleep. Waking comes with the two events above and below.
  cleanups.push(addSleepHandler(() => {
    void getStore().setOnline(false).catch(() => {});
  }));

  // Back in front: catch up now rather than at the next interval.
  const onVisible = () => {
    if (document.visibilityState !== 'visible') return;
    for (const account of useOfflineStore.getState().enabled) scheduleSync(account, 0);
  };
  document.addEventListener('visibilitychange', onVisible);
  cleanups.push(() => document.removeEventListener('visibilitychange', onVisible));
}

/**
 * Another tab switched it off for an account (or everyone signed out
 * there): stop here too, and don't write anything for that account. One
 * switched on there has to be opened here if this tab owns the store.
 */
function followOtherTabs(event: StorageEvent): void {
  if (event.key === OFFLINE_SCOPE_KEY || event.key === null) useOfflineStore.setState({ choices: readStoredChoices() });
  if (event.key === OFFLINE_HEALTH_KEY || event.key === null) {
    const before = useOfflineStore.getState().health;
    const health = readStoredHealth();
    useOfflineStore.setState({ health });
    // Another tab cleared an account that stays on: if this tab owns the store, it opens the new one.
    for (const id of useOfflineStore.getState().enabled) {
      if (health[id]?.clearedAt && health[id].clearedAt !== before[id]?.clearedAt) {
        void getStore().ensureOpen(id).catch(() => {});
        void refreshQueueState();
        void refreshUsage();
      }
    }
  }
  if (event.key !== OFFLINE_ACCOUNTS_KEY && event.key !== null) return;
  adoptEnabled(readEnabledFrom(event.key === null ? null : event.newValue));
}

function adoptEnabled(next: string[]): void {
  const before = useOfflineStore.getState().enabled;
  const removed = before.filter((id) => !next.includes(id));
  for (const id of removed) {
    const timer = syncTimers.get(id);
    if (timer) clearTimeout(timer);
    syncTimers.delete(id);
  }
  useOfflineStore.setState({ enabled: next });
  const added = next.filter((id) => !before.includes(id));
  for (const id of added) void getStore().ensureOpen(id).catch(() => {});
  void refreshQueueState();
  // A store that came back can have something to send, and it is this window that is signed in.
  if (added.length > 0) scheduleFlushAll(1_000);
}

/**
 * The organisation's word, on every policy fetch (and the cached copy at an
 * offline start), and once another account's groups are known.
 */
function followPolicy(): void {
  cleanups.push(usePolicyStore.subscribe((state, prev) => {
    if (state.rawPolicy !== prev.rawPolicy || state.loaded !== prev.loaded || state.subject !== prev.subject || state.subjectPending !== prev.subjectPending) enforcePolicy();
    if (state.policy !== prev.policy || state.loaded !== prev.loaded || state.subjectPending !== prev.subjectPending) void settleSetAside().catch(() => {});
    // Copying stood still without a policy, and the outbox waits for the server's word.
    if (prev.missing && !state.missing && state.source !== 'fallback') {
      for (const account of useOfflineStore.getState().enabled) scheduleSync(account, 3_000);
      scheduleFlushAll(1_000);
    }
  }));
  cleanups.push(useAccountSubjects.subscribe(() => {
    enforcePolicy();
    void settleSetAside().catch(() => {});
  }));
  enforcePolicy();
}

/**
 * An account signed out or removed takes its data with it. One the app
 * dropped by itself doesn't: its session ran out, or the server can't
 * confirm it right now, and that says nothing against the mail on this device.
 */
function followAccountsGone(): void {
  cleanups.push(onAccountRemoved((id, reason) => {
    if (reason !== 'explicit') return;
    forgetStoreOwners((account) => account === id);
    void wipeAccount(id);
  }));
  void sweepAccountsGone();
  // Also for an app that stays open past the 30 days.
  const sweeping = setInterval(() => void sweepAccountsGone(), EVICTED_SWEEP_MS);
  cleanups.push(() => clearInterval(sweeping));
  void checkStorageAccess();
}

/**
 * Session, then a sync, for every account signed in with offline mode on.
 * A client that just became real is what the waiting mail was waiting for:
 * the flush at the start may have run before it was connected.
 */
function followSignIns(): void {
  const flushedFor = new WeakSet<object>();
  const syncSignedIn = () => {
    applyDefaultOn();
    void settleSetAside().catch(() => {});
    let connected = false;
    for (const account of useOfflineStore.getState().enabled) {
      const client = onlineClientFor(account);
      if (!client || !offlineActive(account)) continue;
      void getStore().ensureOpen(account).then(() => getStore().refresh(account)).catch(() => {});
      scheduleSync(account, 3_000);
      if (!flushedFor.has(client)) {
        flushedFor.add(client);
        if (!isOfflineNow(client.getServerUrl())) connected = true;
      }
    }
    if (connected) scheduleFlushAll(1_000);
  };
  cleanups.push(useAuthStore.subscribe((state, prev) => {
    if (state.client !== prev.client || state.connectedAccountsRevision !== prev.connectedAccountsRevision) syncSignedIn();
  }));
  syncSignedIn();
}

/** The regular sync and the reconnect probe. */
function startTimers(): void {
  const interval = setInterval(() => {
    for (const account of useOfflineStore.getState().enabled) scheduleSync(account, 0);
    void settleSetAside().catch(() => {});
  }, SYNC_INTERVAL_MS);
  const reconnect = setInterval(() => {
    void leaveOfflineStart();
    // Nothing else tells a server that was down is back: a client that thinks
    // it's down has no reason to ask it. A passing probe starts the flush.
    for (const server of useOfflineStore.getState().downServers) void probeServer(server);
  }, RECONNECT_MS);
  cleanups.push(() => {
    clearInterval(interval);
    clearInterval(reconnect);
    stopStaleCheck();
  });
}

/** Asking the browser to keep the local copy, where offline mode is on. */
function askForPersistence(): void {
  if (useOfflineStore.getState().enabled.length > 0) {
    void tellServiceWorker(true);
    void readPersistence().then((state) => {
      if (state === 'refused' && isStandaloneDisplayMode()) void requestPersistence();
    });
  }
  // An installed app is usually told yes where the tab was told no.
  const onInstalled = () => { if (useOfflineStore.getState().enabled.length > 0) void requestPersistence(); };
  window.addEventListener('appinstalled', onInstalled);
  cleanups.push(() => window.removeEventListener('appinstalled', onInstalled));
}

/** Runs offline mode in this tab. Safe to call more than once. */
export function startOfflineMode(): () => void {
  if (!started && !offlineSupported()) void noteStrandedMail();
  if (started || !offlineSupported()) return () => {};
  started = true;
  registerOfflineHooks();

  catchUpWithOtherTabs();
  listenForConnectivity();
  window.addEventListener('storage', followOtherTabs);
  cleanups.push(() => window.removeEventListener('storage', followOtherTabs));
  followPolicy();
  followAccountsGone();
  followSignIns();
  startTimers();
  askForPersistence();
  void (async () => {
    await moveLegacyOutbox();
    await refreshQueueState();
    if (!isOfflineNow()) scheduleFlushAll(2_000);
  })();
  void refreshUsage();

  return () => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    setOfflineHooks(null);
    setOutboxHooks(null);
    configureStore(null);
    started = false;
  };
}

/** How often a running app looks whether a dropped account's 30 days are over. */
export const EVICTED_SWEEP_MS = 60 * 60 * 1000;

/**
 * Data no signed-in account vouches for. A dropped account's waits 30 days. One
 * that left the registry on purpose before this ran (a login without "remember
 * me" ends at a reload, before the host mounts) goes now, naming lost mail.
 */
export async function sweepAccountsGone(now = Date.now()): Promise<void> {
  const evicted = readEvicted();
  const accounts = useAccountStore.getState().accounts;
  for (const account of readEnabled()) {
    const at = evicted[account];
    const gone = at !== undefined ? now - at > EVICTED_KEEP_MS : !accounts.some((entry) => entry.id === account);
    if (gone) await wipeAccount(account).catch(() => {});
  }
}

let staleCheck: ReturnType<typeof setTimeout> | null = null;

/** A send taken by a tab that closed on the way: nothing else comes back to it. */
function checkStaleSendsLater(): void {
  if (staleCheck) return;
  staleCheck = setTimeout(() => {
    staleCheck = null;
    void refreshQueueState().then(() => {
      // One still going, however long its upload takes, has its tab.
      if (useOfflineStore.getState().outbox.some((row) => row.status === 'uncertain')) scheduleFlushAll(0);
    });
  }, SENDING_STALE_MS + 1_000);
}

function stopStaleCheck(): void {
  if (staleCheck) clearTimeout(staleCheck);
  staleCheck = null;
}

/** Firefox's private windows refuse this at once, where the worker would try for half a minute. */
async function checkStorageAccess(): Promise<void> {
  try {
    await navigator.storage.getDirectory();
  } catch (error) {
    if ((error as Error)?.name === 'SecurityError') useOfflineStore.setState({ storageBlocked: true });
  }
}

let strandedNoted = false;

/** An earlier version's unsent mail, in a browser that can't run what would move it. */
async function noteStrandedMail(): Promise<void> {
  if (strandedNoted || IS_LITE || !hasIndexedDb()) return;
  if ((await strandedLegacyMessages().catch(() => 0)) === 0) return;
  strandedNoted = true;
  notify({ kind: 'legacy-stranded' });
}

/** How often the store catches up while the tab is open, on top of pushes. */
export const SYNC_INTERVAL_MS = 15 * 60 * 1000;

// A full sign-out deletes the store (lib/sign-out-cleanup.ts); forget what
// is held in memory as well.
onFullSignOut(({ keepLocalStore }) => {
  for (const timer of syncTimers.values()) clearTimeout(timer);
  syncTimers.clear();
  if (!keepLocalStore) {
    getStore().stop();
    writeEnabled([]);
  }
  dropQueueReads();
  stopStaleCheck();
  confirmed.clear();
  named.clear();
  useOfflineStore.setState((s) => ({
    enabled: keepLocalStore ? s.enabled : [],
    choices: keepLocalStore ? s.choices : {},
    health: keepLocalStore ? s.health : {},
    ...EMPTY_QUEUE, usage: {},
    storageFull: {}, progress: {}, syncing: [], lastSyncedAt: {}, startedOffline: false,
    keyUnprotected: false, rekey: {},
  }));
});

// Every sign-out the user didn't agree to lose mail at (the session limits,
// a refused token renewal, a removed account) names the unsent messages.
onBeforeSignOut(async (accountId, { keepLocalStore }) => {
  // Nothing is lost: it waits for the next sign-in.
  if (keepLocalStore) return;
  const stillSignedIn = accountId !== 'all' && useAccountStore.getState().accounts.some((a) => a.id !== accountId);
  await nameLost(accountId, stillSignedIn);
});

/** Whether the mail server can't be reached: the browser is offline or a probe fails. */
export async function serverUnreachable(serverUrl: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  return probeServer(serverUrl);
}

/** How long a start waits for the store before it signs in the usual way. */
const SESSION_READ_TIMEOUT_MS = 5_000;

/** The session kept for an account, for starting from the local copy. */
/** A start doesn't hang on a black-holed fetch or a stuck database. */
const BOOT_WAIT_MS = 3_000;

function withinBootWait(work: Promise<unknown>): Promise<unknown> {
  return Promise.race([work.catch(() => {}), new Promise((resolve) => setTimeout(resolve, BOOT_WAIT_MS))]);
}

export async function offlineSessionFor(account: string, options: { withFolders?: boolean } = {}): Promise<unknown | null> {
  // The organisation's last word: the policy kept from the last fetch (the
  // fetch itself fails without a network), never the defaults.
  const policy = usePolicyStore.getState();
  await withinBootWait(!policy.loaded && !policy.fetching ? policy.fetchPolicy() : whenPolicySettled(BOOT_WAIT_MS));
  // Still nothing to go on: the usual start, which has its own errors.
  if (!usePolicyStore.getState().loaded || !keptCopyUsable(account)) return null;
  registerOfflineHooks();
  try {
    // What's in the old database goes on moving behind the start.
    await withinBootWait(moveLegacyOutbox());
    return await Promise.race([
      (async () => {
        if (options.withFolders && !(await getStore().area<boolean>(account, 'mail.hasFolders'))) return null;
        return getStore().area<unknown>(account, 'mail.session');
      })(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), SESSION_READ_TIMEOUT_MS)),
    ]);
  } catch {
    return null;
  }
}

export function markStartedOffline(): void {
  useOfflineStore.setState({ startedOffline: true });
}

/**
 * Tells the kept offline copy that a calendar account's events may have
 * changed on the server (for example after a UID-recovered cross-account move
 * whose `/set` response dropped, or after an unclear move outcome).
 */
export function noteCalendarAccountChanged(client: IJMAPClient, jmapAccountId?: string): void {
  try {
    const account = accountForClient(client);
    if (!offlineActive(account) || !account) return;
    const jmap = jmapAccountId || client.getAccountId();
    void getStore().noteStateChange(account, { [jmap]: { CalendarEvent: String(Date.now()) } }).catch(() => {});
  } catch {
    // Ignore when offline mode isn't attached or client is a minimal test double.
  }
}
