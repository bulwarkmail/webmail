/**
 * The tags kept in accounts (lib/shared-tags.ts): the shared tags of each
 * group account a signed-in login reaches, and the login's own tags in its
 * own account. Loaded the first time something on screen shows a message or
 * the sidebar of that account, kept per login and account.
 *
 * Refreshing: Stalwart bumps the Mailbox state of the group account when
 * its Inbox metadata changes, and every member's push channel reports the
 * state changes of the accounts it reaches. So another member's edit
 * arrives as a Mailbox change of the group account; reloads are debounced
 * per account (5 s, a Mailbox change also comes with new mail) and the push
 * of our own save is recognised by its state and skipped. Push can be off,
 * so a tab that comes back reads definitions older than two minutes again.
 * The scan for tags nobody named runs once per sign-in and then at most
 * every 30 minutes.
 *
 * Status per account:
 * - `loading`: not known yet, or the server wouldn't say whether the
 *   account is a group (asked again later; never guessed, since members
 *   write here). The user's own tags show meanwhile.
 * - `personal`: not a group principal (a mailbox a person shared).
 * - `unsupported`: a group, but the server advertises no metadata.
 * - `unavailable`: a group whose metadata couldn't be read yet. Read again
 *   after the client's pause.
 * - `ready`: the shared definitions. A later failed read keeps them.
 *
 * A login's own account (`ownTagsKey`) differs in four things:
 * - no group is asked for, and no message is scanned;
 * - `stored` is null while the account has no tags of its own. The browser's
 *   list counts then (stores/own-tags.ts);
 * - a change shows at once: it waits in `pending` until the server took it;
 * - the last known state is kept in the browser (lib/own-tags-storage.ts).
 */

import { create } from 'zustand';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { MetadataChangedError, MetadataPatchError, MetadataTooLargeError, MetadataUnsupportedError } from '@/lib/jmap/bulwark-metadata';
import { tagIdFromKeyword } from '@/lib/keyword-discovery';
import {
  EMPTY_SHARED_TAGS,
  SHARED_TAGS_KEY,
  applySharedTagChanges,
  ownDefinitions,
  planSharedTagsSave,
  readSharedTags,
  sharedDefinitions,
  type SharedTagChange,
  type StoredSharedTags,
} from '@/lib/shared-tags';
import { OWN_TAGS_KEY, readOwnTags, writeOwnTags } from '@/lib/own-tags-storage';
import { onSealedStorageBack } from '@/lib/app-lock/sealed-stores';
import { createListeners } from '@/lib/listeners';
import { subscribePushStateChanges } from '@/lib/push-events';
import { registerAccountStore } from '@/lib/account-state-manager';
import type { KeywordDefinition } from '@/stores/settings-keywords';
import { ownTagsAllowed } from '@/stores/policy-keywords';

export type SharedTagsStatus = 'loading' | 'personal' | 'unsupported' | 'unavailable' | 'ready';

export interface SharedTagsEntry {
  status: SharedTagsStatus;
  /** The shared definitions with unsaved changes applied (status `ready`). */
  tags: KeywordDefinition[];
  /** What the server holds, as last read or written. */
  stored: StoredSharedTags | null;
  /** Changes a failed save left; sent again with the next good read. */
  pending: SharedTagChange[];
  /** Tag keywords found on the account's recent messages, with counts. */
  discovered: Record<string, number>;
  loadedAt: number;
  discoveredAt: number;
  /** When the last read failed; null after a good one. */
  readFailedAt: number | null;
  /** A login's own tags: `stored` as a whole isn't on the server yet. */
  unsaved?: boolean;
}

export type SharedTagsClient = Pick<IJMAPClient, 'discoverKeywords'>
  & Partial<Pick<IJMAPClient, 'getPrincipalTypes' | 'supportsBulwarkMetadata' | 'advertisesBulwarkMetadata' | 'getBulwarkMetadata' | 'patchBulwarkMetadata'>>;

/** Messages scanned for tags nobody named: one request's worth. */
export const DISCOVERY_SCAN_LIMIT = 500;
/** A tab that comes back reads definitions older than this again. */
export const STALE_AFTER_MS = 2 * 60_000;
/** The scan for unnamed tags runs again after this, at the earliest. */
export const DISCOVERY_INTERVAL_MS = 30 * 60_000;
/** Push-triggered reloads of one account wait this long for quiet. */
export const PUSH_DEBOUNCE_MS = 5_000;
/** First retry when the server wouldn't say whether an account is a group. */
export const GROUP_CHECK_RETRY_MS = 30_000;
/** Own tags the server hasn't taken are tried again after this. */
export const UNSENT_RETRY_MS = 60_000;

/** A save that didn't reach the server; its changes are kept and sent again. */
export class SharedTagsSaveDeferredError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : 'The shared tags could not be saved');
    this.name = 'SharedTagsSaveDeferredError';
  }
}

interface SharedTagsState {
  entries: Record<string, SharedTagsEntry>;
}

export const useSharedTagsStore = create<SharedTagsState>()(() => ({ entries: {} }));

export function sharedTagsKey(loginId: string, accountId: string): string {
  return `${loginId}|${accountId}`;
}

/** The entry of a login's own account. No JMAP account has an empty id. */
export const ownTagsKey = (loginId: string): string => sharedTagsKey(loginId, '');
const isOwn = (key: string): boolean => key.endsWith('|');
const loginOf = (ownKey: string): string => ownKey.slice(0, -1);

const clients = new Map<string, SharedTagsClient>();
const inflight = new Map<string, Promise<void>>();
/** The last request for the definitions of each account, read or write (inTurn). */
const turns = new Map<string, Promise<unknown>>();
const accountIds = new Map<string, string>();
const groupConfirmed = new Set<string>();
const ownStates = new Map<string, Set<string>>();
const pushTimers = new Map<string, ReturnType<typeof setTimeout>>();
const retryTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; delay: number }>();
/** The metadata as last read, for a login's own account: a whole write is tied to it. */
const lastRead = new Map<string, Record<string, unknown>>();
let unsubscribePush: (() => void) | null = null;
let visibilityHandler: (() => void) | null = null;
let onlineHandler: (() => void) | null = null;

const NEW_ENTRY: SharedTagsEntry = {
  status: 'loading', tags: [], stored: null, pending: [], discovered: {}, loadedAt: 0, discoveredAt: 0, readFailedAt: null,
};

const entryOf = (key: string): SharedTagsEntry | undefined => useSharedTagsStore.getState().entries[key];

function setEntry(key: string, patch: Partial<SharedTagsEntry>): void {
  useSharedTagsStore.setState((state) => {
    const previous = state.entries[key] ?? NEW_ENTRY;
    const next = { ...previous, ...patch };
    if (next.stored) {
      const applied = applySharedTagChanges(next.stored, next.pending);
      next.tags = isOwn(key) ? ownDefinitions(applied) : sharedDefinitions(applied);
      // Every row with a tag draws again for a new list.
      if (JSON.stringify(next.tags) === JSON.stringify(previous.tags)) next.tags = previous.tags;
    } else {
      next.tags = NEW_ENTRY.tags;
    }
    return { entries: { ...state.entries, [key]: next } };
  });
  if (isOwn(key)) keepInBrowser(key);
}

// ─── Own tags in the browser ──────────────────────────────────

let takingOver = false;

function keepInBrowser(key: string): void {
  const entry = entryOf(key);
  const accountId = accountIds.get(key);
  if (takingOver || !entry || !accountId) return;
  const { stored, unsaved, pending } = entry;
  const kept = readOwnTags()[loginOf(key)];
  const record = { accountId, stored, ...(unsaved ? { unsaved } : {}), pending };
  if (JSON.stringify(kept) !== JSON.stringify(record)) writeOwnTags(loginOf(key), record);
}

/** Takes over what the browser keeps: at the start, from another tab, and what a lock had sealed. */
export function takeOwnTagsFromBrowser(only?: string): void {
  const records = readOwnTags();
  const known = Object.keys(useSharedTagsStore.getState().entries).filter(isOwn).map(loginOf);
  takingOver = true;
  try {
    for (const login of only === undefined ? new Set([...Object.keys(records), ...known]) : [only]) {
      const record = records[login];
      const key = ownTagsKey(login);
      if (record) accountIds.set(key, record.accountId);
      if (record || entryOf(key)) {
        setEntry(key, { stored: record?.stored ?? null, unsaved: record?.unsaved === true, pending: record?.pending ?? [] });
      }
    }
  } finally {
    takingOver = false;
  }
}

/**
 * Runs `task` once the ones before it for the same account are done. Each
 * goes from the stored tags it finds to the ones it leaves: two at a time
 * undid each other on screen.
 */
function inTurn<T>(key: string, task: () => Promise<T>): Promise<T> {
  const run = (turns.get(key) ?? Promise.resolve()).then(task);
  turns.set(key, run.catch(() => {}));
  return run;
}

/** The push that brings this state is of a save made here. */
function noteOwnState(key: string, state: string | undefined): void {
  if (!state) return;
  const own = ownStates.get(key) ?? new Set<string>();
  own.add(state);
  ownStates.set(key, own);
}

/** Whether the client's metadata pause is over for the account. */
const mayAskMetadata = (client: SharedTagsClient, accountId: string) =>
  typeof client.supportsBulwarkMetadata === 'function' && client.supportsBulwarkMetadata(accountId);

function scheduleGroupRetry(key: string): void {
  const previous = retryTimers.get(key);
  if (previous) clearTimeout(previous.timer);
  const delay = previous ? Math.min(previous.delay * 2, 10 * 60_000) : GROUP_CHECK_RETRY_MS;
  const timer = setTimeout(() => {
    const client = clients.get(key);
    const accountId = accountIds.get(key);
    if (client && accountId && entryOf(key)?.status === 'loading') void loadSharedTags(key, accountId, client, { force: true });
  }, delay);
  retryTimers.set(key, { timer, delay });
}

async function discover(key: string, client: SharedTagsClient, accountId: string): Promise<void> {
  setEntry(key, { discoveredAt: Date.now() });
  try {
    const scan = await client.discoverKeywords({ accountId, limit: DISCOVERY_SCAN_LIMIT });
    if (clients.get(key) !== client) return;
    const tags: Record<string, number> = {};
    for (const [keyword, count] of Object.entries(scan.keywords)) {
      if (tagIdFromKeyword(keyword)) tags[keyword] = count;
    }
    setEntry(key, { discovered: tags });
  } catch {
    // The tags on the messages still show on the messages themselves.
  }
}

/** What a read of a login's own tags found; null when the account has none. */
function takeOwnRead(key: string, found: StoredSharedTags | null): void {
  const before = entryOf(key);
  const answer = { status: 'ready' as const, loadedAt: Date.now(), readFailedAt: null };
  if (!found) {
    // Nobody takes the whole entry away: what this browser knows of it goes up again.
    const isMade = before?.pending.some((change) => change.value && !change.edit);
    if (before?.stored || isMade) setEntry(key, { ...answer, stored: before?.stored ?? EMPTY_SHARED_TAGS, unsaved: true });
    else setEntry(key, { ...answer, pending: [] });
    return;
  }
  // Another browser came first. Of the list this one wanted to write, the tags the person changed stay changed.
  const seed = before?.unsaved ? before.stored?.entries ?? {} : {};
  const pending = (before?.pending ?? []).map((change): SharedTagChange => (
    change.edit && !Object.hasOwn(found.entries, change.id) && Object.hasOwn(seed, change.id)
      ? { id: change.id, value: { ...seed[change.id], ...change.value } }
      : change));
  setEntry(key, { ...answer, stored: found, unsaved: false, pending });
}

async function readOwn(key: string, client: SharedTagsClient, accountId: string): Promise<boolean> {
  const metadata = mayAskMetadata(client, accountId) ? await client.getBulwarkMetadata!(accountId) : null;
  if (clients.get(key) !== client) return false;
  if (!metadata) {
    setEntry(key, { status: entryOf(key)?.status === 'ready' ? 'ready' : 'unavailable', readFailedAt: Date.now() });
    return false;
  }
  lastRead.set(key, metadata);
  const value = metadata[SHARED_TAGS_KEY];
  takeOwnRead(key, value ? readSharedTags(value) : null);
  return true;
}

const isUnsent = (entry: SharedTagsEntry | undefined) => !!entry && (entry.unsaved === true || entry.pending.length > 0);

/** The pending changes without the ones that were sent; new ones came after them. */
function notSent(pending: SharedTagChange[], sent: SharedTagChange[]): SharedTagChange[] {
  const left = sent.map((change) => JSON.stringify(change));
  return pending.filter((change) => {
    const at = left.indexOf(JSON.stringify(change));
    if (at < 0) return true;
    left.splice(at, 1);
    return false;
  });
}

const refused = createListeners<[loginId: string]>();
/** Called when a change of a login's own tags was turned down because there is no room for it. */
export const onOwnTagsRefused = refused.subscribe;
export const noteOwnTagsRefused = refused.notify;

const givenUp = createListeners<[loginId: string, tags: KeywordDefinition[]]>();
/** Called with a login's tags when the server has no room for them at all: the browser goes on keeping them. */
export const onOwnTagsGivenUp = givenUp.subscribe;

/** The account has no room: the last thing that takes some goes, or the whole copy when it was never there. */
function dropWhatHasNoRoom(key: string, pending: SharedTagChange[]): void {
  const entry = entryOf(key);
  if (entry?.unsaved) {
    setEntry(key, { pending: [], stored: null, unsaved: false });
    givenUp.notify(loginOf(key), entry.tags);
    return;
  }
  const last = pending.findLastIndex((change) => change.value !== null);
  if (last < 0) {
    setEntry(key, { pending: notSent(entry?.pending ?? [], pending) });
    return;
  }
  setEntry(key, { pending: notSent(entryOf(key)?.pending ?? [], [pending[last]]) });
  noteOwnTagsRefused(loginOf(key));
}

/** Sends what a login's own tags have that the server doesn't. What it doesn't take stays, and is tried again. */
async function sendOwn(key: string, client: SharedTagsClient, accountId: string): Promise<void> {
  for (let conflicts = 0; clients.get(key) === client && ownTagsAllowed();) {
    const entry = entryOf(key);
    if (!entry?.stored || !isUnsent(entry)) return;
    const sent = entry.pending;
    try {
      const plan = planSharedTagsSave({ ...entry.stored, patchable: entry.stored.patchable && !entry.unsaved }, sent);
      if (plan.patches.length > 0) {
        // Written whole, it must not go over what another browser wrote since the read.
        const whole = plan.patches[0].path.length === 0;
        if (whole && !lastRead.has(key)) throw new MetadataChangedError();
        const { newState } = await client.patchBulwarkMetadata!(accountId, SHARED_TAGS_KEY, plan.patches, whole ? { since: lastRead.get(key) } : undefined);
        if (clients.get(key) !== client) return;
        noteOwnState(key, newState);
      }
      setEntry(key, { stored: plan.result, unsaved: false, pending: notSent(entryOf(key)?.pending ?? [], sent) });
      return;
    } catch (error) {
      if (clients.get(key) !== client) return;
      if (error instanceof MetadataTooLargeError) {
        dropWhatHasNoRoom(key, sent);
        continue;
      }
      const conflict = error instanceof MetadataPatchError || error instanceof MetadataChangedError;
      if (conflict && conflicts++ < 5 && await readOwn(key, client, accountId)) continue;
      scheduleUnsentRetry(key);
      return;
    }
  }
}

function scheduleUnsentRetry(key: string): void {
  clearTimeout(retryTimers.get(key)?.timer);
  const timer = setTimeout(() => {
    retryTimers.delete(key);
    const client = clients.get(key);
    const accountId = accountIds.get(key);
    if (!client || !accountId || !isUnsent(entryOf(key))) return;
    if (mayAskMetadata(client, accountId)) void loadSharedTags(key, accountId, client, { force: true });
    else scheduleUnsentRetry(key);
  }, UNSENT_RETRY_MS);
  retryTimers.set(key, { timer, delay: UNSENT_RETRY_MS });
}

/**
 * Shows a change of a login's own tags at once and sends it. `stored` when
 * the account has none yet: the list the change starts from.
 */
export function changeOwnEntry(key: string, changes: SharedTagChange[], stored?: StoredSharedTags): void {
  setEntry(key, {
    pending: [...(entryOf(key)?.pending ?? []), ...changes],
    ...(stored ? { stored, unsaved: true } : {}),
  });
  const client = clients.get(key);
  const accountId = accountIds.get(key);
  if (client && accountId) void inTurn(key, () => sendOwn(key, client, accountId));
}

/** Waits until a login's unsent changes were tried once more. */
export async function flushOwnTags(loginId: string): Promise<void> {
  const key = ownTagsKey(loginId);
  const client = clients.get(key);
  const accountId = accountIds.get(key);
  if (client && accountId && isUnsent(entryOf(key))) await inTurn(key, () => sendOwn(key, client, accountId));
}

async function read(key: string, client: SharedTagsClient, accountId: string): Promise<void> {
  if (!isOwn(key) && !groupConfirmed.has(key)) {
    if (typeof client.getPrincipalTypes !== 'function') {
      // No way to confirm a group: nothing shared is written for it.
      setEntry(key, { status: 'personal', loadedAt: Date.now() });
      return;
    }
    const types = await client.getPrincipalTypes([accountId]).catch(() => null);
    if (clients.get(key) !== client) return;
    if (!types) {
      // Never guess: stay on the user's own tags and ask again later.
      scheduleGroupRetry(key);
      return;
    }
    const retry = retryTimers.get(key);
    if (retry) clearTimeout(retry.timer);
    retryTimers.delete(key);
    if (types[accountId] !== 'group') {
      setEntry(key, { status: 'personal', loadedAt: Date.now() });
      return;
    }
    groupConfirmed.add(key);
  }

  const advertised = typeof client.advertisesBulwarkMetadata === 'function'
    ? client.advertisesBulwarkMetadata(accountId)
    : mayAskMetadata(client, accountId);
  if (!advertised || typeof client.getBulwarkMetadata !== 'function') {
    // No metadata on the server: no request at all.
    setEntry(key, { status: 'unsupported', loadedAt: Date.now() });
    return;
  }

  if (isOwn(key)) {
    if (!ownTagsAllowed()) return;
    await inTurn(key, async () => {
      if (await readOwn(key, client, accountId)) await sendOwn(key, client, accountId);
      else if (isUnsent(entryOf(key))) scheduleUnsentRetry(key);
    });
    return;
  }

  // getBulwarkMetadata sends its request on its own and answers null on any
  // failure, a dropped connection included; it then pauses the account.
  const isRead = await inTurn(key, async () => {
    if (clients.get(key) !== client) return false;
    const metadata = mayAskMetadata(client, accountId) ? await client.getBulwarkMetadata!(accountId) : null;
    if (clients.get(key) !== client) return false;
    if (!metadata) {
      // A failed read keeps the last good tags.
      setEntry(key, { status: entryOf(key)?.status === 'ready' ? 'ready' : 'unavailable', readFailedAt: Date.now() });
      return false;
    }
    setEntry(key, { status: 'ready', stored: readSharedTags(metadata[SHARED_TAGS_KEY]), loadedAt: Date.now(), readFailedAt: null });
    return true;
  });
  if (!isRead) return;

  if ((entryOf(key)?.pending ?? []).length > 0) {
    await writeChanges(key, accountId, client, []).catch(() => {});
  }
  const discoveredAt = entryOf(key)?.discoveredAt ?? 0;
  if (!discoveredAt || Date.now() - discoveredAt >= DISCOVERY_INTERVAL_MS) await discover(key, client, accountId);
}

function startWatching(): void {
  if (!unsubscribePush) {
    unsubscribePush = subscribePushStateChanges((change, client) => {
      for (const [key, known] of clients) {
        if (known !== (client as unknown as SharedTagsClient)) continue;
        const accountId = accountIds.get(key);
        const state = accountId ? change.changed[accountId]?.Mailbox : undefined;
        if (!accountId || !state) continue;
        // The push of our own save.
        if (ownStates.get(key)?.delete(state)) continue;
        const status = entryOf(key)?.status;
        if (status !== 'ready' && status !== 'unavailable') continue;
        const waiting = pushTimers.get(key);
        if (waiting) clearTimeout(waiting);
        pushTimers.set(key, setTimeout(() => {
          pushTimers.delete(key);
          if (mayAskMetadata(known, accountId)) void loadSharedTags(key, accountId, known, { force: true });
        }, PUSH_DEBOUNCE_MS));
      }
    });
  }
  if (!visibilityHandler && typeof document !== 'undefined') {
    visibilityHandler = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      for (const [key, entry] of Object.entries(useSharedTagsStore.getState().entries)) {
        const client = clients.get(key);
        const accountId = accountIds.get(key);
        if (!client || !accountId) continue;
        const failed = entry.status === 'unavailable' || entry.readFailedAt !== null || entry.pending.length > 0;
        const due = entry.status === 'loading'
          || (failed && mayAskMetadata(client, accountId))
          || (entry.status === 'ready' && now - entry.loadedAt >= STALE_AFTER_MS);
        if (due) void loadSharedTags(key, accountId, client, { force: true });
      }
    };
    document.addEventListener('visibilitychange', visibilityHandler);
  }
  if (!onlineHandler && typeof window !== 'undefined') {
    onlineHandler = () => {
      for (const [key, entry] of Object.entries(useSharedTagsStore.getState().entries)) {
        const client = clients.get(key);
        const accountId = accountIds.get(key);
        if (!isOwn(key) || !client || !accountId || !(isUnsent(entry) || entry.readFailedAt !== null)) continue;
        void loadSharedTags(key, accountId, client, { force: true });
      }
    };
    window.addEventListener('online', onlineHandler);
  }
}

/**
 * Loads an account's shared tags once per client; `force` reads the
 * definitions again. The scan for unnamed tags runs with the first load of
 * a sign-in and then at most every 30 minutes.
 */
export function loadSharedTags(
  key: string,
  accountId: string,
  client: SharedTagsClient,
  options: { force?: boolean } = {},
): Promise<void> {
  const running = inflight.get(key);
  if (running && clients.get(key) === client) return running;
  const sameClient = clients.get(key) === client;
  if (sameClient && !options.force && entryOf(key)) return Promise.resolve();
  if (!sameClient) {
    // Another sign-in of this login: nothing of the old one carries over.
    groupConfirmed.delete(key);
    ownStates.delete(key);
    lastRead.delete(key);
    if (isOwn(key)) {
      // Its own tags start from what the browser keeps, as long as it is still the same account.
      if (!entryOf(key)) takeOwnTagsFromBrowser(loginOf(key));
      if (accountIds.get(key) !== accountId) {
        accountIds.set(key, accountId);
        setEntry(key, { ...NEW_ENTRY, unsaved: false });
      } else {
        setEntry(key, { status: 'loading', loadedAt: 0, readFailedAt: null });
      }
    } else {
      useSharedTagsStore.setState((state) => {
        const entries = { ...state.entries };
        delete entries[key];
        return { entries };
      });
    }
  }
  clients.set(key, client);
  accountIds.set(key, accountId);
  startWatching();
  if (!entryOf(key)) setEntry(key, {});
  const run = read(key, client, accountId)
    .catch(() => {
      if (clients.get(key) === client) setEntry(key, { readFailedAt: Date.now() });
    })
    .finally(() => {
      if (inflight.get(key) === run) inflight.delete(key);
    });
  inflight.set(key, run);
  return run;
}

/** Sends the pending changes plus `changes`; the stored tags follow. */
function writeChanges(key: string, accountId: string, client: SharedTagsClient, changes: SharedTagChange[]): Promise<void> {
  return inTurn(key, () => sendChanges(key, accountId, client, changes));
}

async function sendChanges(
  key: string,
  accountId: string,
  client: SharedTagsClient,
  changes: SharedTagChange[],
): Promise<void> {
  const entry = entryOf(key);
  const all = [...(entry?.pending ?? []), ...changes];
  if (all.length === 0) return;
  let stored = entry?.stored ?? EMPTY_SHARED_TAGS;
  // Throws MetadataTooLargeError before anything is sent; nothing is kept then.
  planSharedTagsSave(stored, all);
  try {
    if (typeof client.patchBulwarkMetadata !== 'function' || typeof client.getBulwarkMetadata !== 'function') {
      throw new MetadataUnsupportedError();
    }
    // With nothing stored, patch first anyway: another member may have just
    // created the namespace, and writing it whole would drop their tag.
    const nothingStored = !stored.patchable && Object.keys(stored.entries).length === 0 && Object.keys(stored.extra).length === 0;
    if (nothingStored) stored = { ...stored, patchable: true };
    for (let attempt = 0; ; attempt++) {
      const plan = planSharedTagsSave(stored, all);
      try {
        const { newState } = await client.patchBulwarkMetadata(accountId, SHARED_TAGS_KEY, plan.patches);
        noteOwnState(key, newState);
        setEntry(key, { status: 'ready', stored: plan.result, pending: [] });
        return;
      } catch (error) {
        if (!(error instanceof MetadataPatchError) || attempt > 0) throw error;
        // Not (or no longer) the map shape: read it, convert it, write it whole.
        const metadata = await client.getBulwarkMetadata(accountId);
        if (!metadata) throw new MetadataUnsupportedError();
        stored = readSharedTags(metadata[SHARED_TAGS_KEY]);
      }
    }
  } catch (error) {
    if (error instanceof MetadataTooLargeError) throw error;
    // Kept, shown, and sent again with the next good read.
    setEntry(key, { pending: all });
    throw new SharedTagsSaveDeferredError(error);
  }
}

/**
 * Changes the shared definitions of an account, one patch per changed tag,
 * so the other tags (and what other members change meanwhile) stay as they
 * are. Throws MetadataTooLargeError when the list no longer fits (nothing
 * kept), SharedTagsSaveDeferredError when the server didn't take it (the
 * change is kept, shown and sent again with the next good read).
 */
export async function saveSharedTags(
  key: string,
  accountId: string,
  client: SharedTagsClient,
  changes: SharedTagChange[],
): Promise<void> {
  clients.set(key, client);
  accountIds.set(key, accountId);
  startWatching();
  await writeChanges(key, accountId, client, changes);
}

/** A login that is gone (null: everyone): its tags leave the lists, and nothing asks for them again. */
export function forgetTagsOf(login: string | null): void {
  const known = new Set([...clients.keys(), ...Object.keys(useSharedTagsStore.getState().entries)]);
  const keys = [...known].filter((key) => login === null || key.startsWith(sharedTagsKey(login, '')));
  if (keys.length === 0) return;
  for (const key of keys) {
    clearTimeout(pushTimers.get(key));
    clearTimeout(retryTimers.get(key)?.timer);
    for (const kept of [clients, inflight, turns, accountIds, groupConfirmed, ownStates, pushTimers, retryTimers, lastRead]) kept.delete(key);
  }
  useSharedTagsStore.setState((state) => ({
    entries: Object.fromEntries(Object.entries(state.entries).filter(([key]) => !keys.includes(key))),
  }));
}

// Kept by login, so a switch leaves them.
registerAccountStore('sharedTags', { clear: () => {}, forgetLogin: forgetTagsOf });

takeOwnTagsFromBrowser();
onSealedStorageBack(() => takeOwnTagsFromBrowser());
if (typeof window !== 'undefined') {
  // Another tab wrote: its changes show here too, and aren't written over.
  window.addEventListener('storage', (event) => {
    if (event.key === OWN_TAGS_KEY) takeOwnTagsFromBrowser();
  });
}

/** For tests: forget every account. */
export function resetSharedTags(): void {
  clients.clear();
  inflight.clear();
  turns.clear();
  accountIds.clear();
  groupConfirmed.clear();
  ownStates.clear();
  lastRead.clear();
  for (const timer of pushTimers.values()) clearTimeout(timer);
  pushTimers.clear();
  for (const { timer } of retryTimers.values()) clearTimeout(timer);
  retryTimers.clear();
  unsubscribePush?.();
  unsubscribePush = null;
  if (visibilityHandler && typeof document !== 'undefined') document.removeEventListener('visibilitychange', visibilityHandler);
  visibilityHandler = null;
  if (onlineHandler && typeof window !== 'undefined') window.removeEventListener('online', onlineHandler);
  onlineHandler = null;
  useSharedTagsStore.setState({ entries: {} });
}
