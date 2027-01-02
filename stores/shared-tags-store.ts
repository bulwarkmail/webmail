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
 * - a change shows at once: it waits in `pending` until the server took it,
 *   and is checked against a fresh read first (settleChanges);
 * - the state is kept in the browser, together with the other tabs
 *   (lib/own-tags-storage.ts). Not for a login an admin is signed in to as
 *   somebody else.
 */

import { create } from 'zustand';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { MetadataChangedError, MetadataPatchError, MetadataRefusedError, MetadataTooLargeError, MetadataUnsupportedError } from '@/lib/jmap/bulwark-metadata';
import { tagIdFromKeyword } from '@/lib/keyword-discovery';
import {
  EMPTY_SHARED_TAGS,
  NO_OWN_TAGS,
  SHARED_TAGS_KEY,
  applySharedTagChanges,
  makesTag,
  markTried,
  ownDefinitions,
  planSharedTagsSave,
  readSharedTags,
  rebaseChanges,
  settleChanges,
  sharedDefinitions,
  unmarkTried,
  type SharedTagChange,
  type StoredSharedTags,
} from '@/lib/shared-tags';
import { OWN_TAGS_KEY, latestKeys, mergeOwnTags, onlyUnsent, readOwnTags, belongsTo, writeOwnTags, type OwnTagsOwner, type OwnTagsRecord } from '@/lib/own-tags-storage';
import { onSealedStorageBack } from '@/lib/app-lock/sealed-stores';
import { stableJson } from '@/lib/stable-json';
import { readStoredJson } from '@/lib/stored-record';
import { createListeners } from '@/lib/listeners';
import { subscribePushStateChanges } from '@/lib/push-events';
import { registerAccountStore } from '@/lib/account-state-manager';
import type { KeywordDefinition } from '@/stores/settings-keywords';
import { generateUUID } from '@/lib/uuid';
import { mailServerKey } from '@/lib/offline/state';
import { useAccountStore } from '@/stores/account-store';
import { tagPolicy } from '@/stores/tag-policy';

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
  // A login's own tags only, see OwnTagsRecord:
  unsaved?: boolean;
  begun?: boolean;
  knownAt?: number;
  held?: OwnTagsRecord['held'];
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
/** Own tags the server hasn't taken are tried again after this, then after twice as long, up to half an hour. */
export const UNSENT_RETRY_MS = 60_000;
/** Pushes make a login's own tags be read at most this often: each new mail brings one. */
export const OWN_PUSH_READ_MS = 60_000;
/** So long another tab has to finish the changes it had waiting: it can have been closed. */
export const TAKEN_OVER_MS = 5_000;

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
// Of a login's own account:
/** The mail server (mailServerKey) its client is signed in to. */
const servers = new Map<string, string>();
/** The metadata as last read: a whole write is tied to it. Gone once a write may have changed more than it said. */
const lastRead = new Map<string, Record<string, unknown>>();
/** Keys of changes that are over and of refused requests, and of refusals the person heard of. */
const doneKeys = new Map<string, string[]>();
const toldKeys = new Map<string, string[]>();
/** How much of the waiting changes was offered already, for the state `print` names. */
const offers = new Map<string, { print: string; step: number }>();
const lastPushRead = new Map<string, number>();
const takenOver = new Map<string, { timer: ReturnType<typeof setTimeout>; isNew: boolean; requests: Set<string> }>();
const OWN_MAPS = [servers, lastRead, doneKeys, toldKeys, offers, lastPushRead, takenOver];
let unsubscribePush: (() => void) | null = null;
let visibilityHandler: (() => void) | null = null;
let onlineHandler: (() => void) | null = null;

const NEW_ENTRY: SharedTagsEntry = {
  status: 'loading', tags: [], stored: null, pending: [], discovered: {}, loadedAt: 0, discoveredAt: 0, readFailedAt: null,
};

const entryOf = (key: string): SharedTagsEntry | undefined => useSharedTagsStore.getState().entries[key];

function setEntry(key: string, patch: Partial<SharedTagsEntry>): void {
  // Whose it is from now on: the account list can have another server for the login before that one connects.
  if (isOwn(key) && !servers.has(key) && ownerOf(key).server) servers.set(key, ownerOf(key).server);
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

const accountOf = (login: string) => useAccountStore.getState?.()?.accounts?.find((account) => account.id === login);

/** Whose the entry is, as far as that is known: the server is in the account list before the login connects. */
function ownerOf(key: string): OwnTagsOwner {
  const account = accountOf(loginOf(key));
  return { accountId: accountIds.get(key) ?? '', server: servers.get(key) ?? (account?.serverUrl ? mailServerKey(account.serverUrl) : '') };
}

/** The entry as the browser keeps it. */
function recordOf(key: string): OwnTagsRecord {
  const { stored, unsaved, begun, knownAt, held, pending } = entryOf(key) ?? NEW_ENTRY;
  return {
    ...ownerOf(key),
    stored,
    knownAt: knownAt ?? 0,
    ...(unsaved ? { unsaved } : {}),
    ...(begun ? { begun } : {}),
    pending,
    done: doneKeys.get(key) ?? [],
    ...(held ? { held } : {}),
    told: toldKeys.get(key) ?? [],
  };
}

function takeRecord(key: string, record: OwnTagsRecord): void {
  const mine = entryOf(key) ?? NEW_ENTRY;
  const known = new Map(mine.pending.map((change) => [change.key, change]));
  const isNew = (record.unsaved && !mine.unsaved) || record.pending.some((change) => !known.has(change.key));
  const sentThere = record.pending.flatMap(({ key: name, tried }) => (tried ?? []).filter((request) => !known.get(name)?.tried?.includes(request)));
  if (clients.has(key) && (isNew || sentThere.length > 0)) finishForAnotherTab(key, isNew, sentThere);
  doneKeys.set(key, record.done);
  toldKeys.set(key, record.told);
  takingOver = true;
  try {
    setEntry(key, {
      stored: record.stored, unsaved: record.unsaved === true, begun: record.begun === true, knownAt: record.knownAt, held: record.held, pending: record.pending,
    });
  } finally {
    takingOver = false;
  }
}

/** Another tab's waiting changes are here now: sent from here, after a fresh read, unless that tab does it soon. */
function finishForAnotherTab(key: string, isNew: boolean, requests: string[]): void {
  lastRead.delete(key);
  const waiting = takenOver.get(key);
  if (waiting) {
    waiting.isNew ||= isNew;
    for (const request of requests) waiting.requests.add(request);
    return;
  }
  const timer = setTimeout(() => {
    const over = takenOver.get(key);
    takenOver.delete(key);
    // Only known changes, and that request was refused since: that tab is there and tries again
    // by itself. Two tabs would go on waking each other otherwise.
    const isOpen = entryOf(key)?.pending.some(({ tried }) => tried?.some((request) => over?.requests.has(request)));
    if (over?.isNew || isOpen) void flushOwnTags(loginOf(key));
  }, TAKEN_OVER_MS);
  takenOver.set(key, { timer, isNew, requests: new Set(requests) });
}

/**
 * Whether this browser still lists the login as signed in, as the tab that
 * wrote the list last left it. A tab hears late that its login signed out in another one:
 * until then it must not put back what that one took away.
 */
function isListedHere(login: string): boolean {
  const accounts = readStoredJson<{ state?: { accounts?: Array<{ id?: unknown; awaitingSignIn?: unknown }> } }>('account-registry')?.state?.accounts;
  return Array.isArray(accounts) && accounts.some((account) => account?.id === login && account.awaitingSignIn !== true);
}

const writeRecord = (login: string, record: OwnTagsRecord): void => writeOwnTags(login, isListedHere(login) ? record : onlyUnsent(record));

const isSame = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);

/**
 * The time of a new state: later than the one it takes the place of, also
 * within the same millisecond and when the clock was set back (mergeOwnTags).
 */
const timeAfter = (key: string, now = Date.now()): number => Math.max(now, (entryOf(key)?.knownAt ?? 0) + 1);

function keepInBrowser(key: string): void {
  const login = loginOf(key);
  if (takingOver || accountOf(login)?.impersonated) return;
  const mine = recordOf(key);
  // What another tab wrote since is in there too.
  const theirs = (readOwnTags()[login] ?? []).filter((record) => belongsTo(record, mine));
  const both = theirs.reduce((all, record) => ({ ...mergeOwnTags(record, all), ...ownerOf(key) }), mine);
  writeRecord(login, both);
  if (!isSame(both, mine)) takeRecord(key, both);
}

/**
 * Takes over what the browser keeps: at the start, from another tab, and what
 * a lock had sealed. Only of accounts signed in here, or of the login named. A
 * login that isn't in there any more keeps what this tab has.
 */
export function takeOwnTagsFromBrowser(only?: string): void {
  const records = readOwnTags();
  for (const login of only === undefined ? Object.keys(records) : [only]) {
    const key = ownTagsKey(login);
    const account = accountOf(login);
    if ((only === undefined && !account && !entryOf(key)) || account?.impersonated) continue;
    const { server } = ownerOf(key);
    const kept = (records[login] ?? []).filter((record) => record.server === server).sort((a, b) => b.knownAt - a.knownAt);
    // Before the login connects, the account it was last time.
    if (!accountIds.has(key)) {
      const last = kept.find((record) => record.accountId !== '');
      if (last) accountIds.set(key, last.accountId);
    }
    const owner = ownerOf(key);
    const theirs = kept.filter((record) => belongsTo(record, owner));
    if (theirs.length === 0) continue;
    const mine = entryOf(key) ? [recordOf(key)] : [];
    const both = [...theirs, ...mine].reduce((all, record) => ({ ...mergeOwnTags(all, record), ...owner }));
    takeRecord(key, both);
    // Written over by a tab that hadn't seen this one's changes yet.
    if (theirs.length > 1 || !isSame(both, theirs[0])) writeRecord(login, both);
  }
}

/** Changes that are over: sent, or not needed any more. */
function finish(key: string, changes: SharedTagChange[], patch: Partial<SharedTagsEntry> = {}): void {
  const over = new Set(changes.map((change) => change.key));
  doneKeys.set(key, latestKeys(doneKeys.get(key) ?? [], changes.map((change) => change.key!)));
  setEntry(key, { pending: (patch.pending ?? entryOf(key)?.pending ?? []).filter((change) => !over.has(change.key)), ...omitPending(patch) });
}

function omitPending({ pending: _pending, ...rest }: Partial<SharedTagsEntry>): Partial<SharedTagsEntry> {
  void _pending;
  return rest;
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
  const before = entryOf(key) ?? NEW_ENTRY;
  const now = Date.now();
  const answer = { status: 'ready' as const, loadedAt: now, readFailedAt: null, knownAt: timeAfter(key, now) };
  if (!found) {
    // Nobody takes the whole entry away: what this browser knows of it goes up again.
    if (before.stored || before.pending.some(makesTag)) setEntry(key, { ...answer, stored: before.stored ?? NO_OWN_TAGS, unsaved: true });
    else finish(key, before.pending, answer);
    return;
  }
  // Another browser came first: what was changed in the list this one wanted to write is made in that one's.
  const pending = before.unsaved && before.stored ? rebaseChanges(before.pending, before.stored, found) : before.pending;
  const { left, gone } = settleChanges(found, pending);
  finish(key, gone, { ...answer, stored: found, unsaved: false, begun: before.unsaved ? false : before.begun, pending: left });
}

async function readOwn(key: string, client: SharedTagsClient, accountId: string): Promise<boolean> {
  const metadata = mayAskMetadata(client, accountId) ? await client.getBulwarkMetadata!(accountId) : null;
  if (clients.get(key) !== client) return false;
  if (!metadata) {
    lastRead.delete(key);
    setEntry(key, { status: entryOf(key)?.status === 'ready' ? 'ready' : 'unavailable', readFailedAt: Date.now() });
    return false;
  }
  lastRead.set(key, metadata);
  const value = metadata[SHARED_TAGS_KEY];
  takeOwnRead(key, value ? readSharedTags(value) : null);
  return true;
}

const isUnsent = (entry: SharedTagsEntry | undefined) => !!entry && (entry.unsaved === true || entry.pending.length > 0);

const refused = createListeners<[loginId: string]>();
/** Called when there is no room for a change of a login's own tags. */
export const onOwnTagsRefused = refused.subscribe;
export const noteOwnTagsRefused = refused.notify;

/** Says once, over reloads too, that there is no room for what `keys` name. */
export function tellNoRoom(key: string, keys: string[]): void {
  const told = toldKeys.get(key) ?? [];
  if (keys.every((name) => told.includes(name))) return;
  toldKeys.set(key, latestKeys(told, keys));
  setEntry(key, {});
  noteOwnTagsRefused(loginOf(key));
}

/** Names the waiting changes together with the tags they are for. */
function printOf(entry: SharedTagsEntry): string {
  const text = JSON.stringify([entry.unsaved === true, entry.stored?.entries, entry.pending.map((change) => change.key)]);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return `${text.length.toString(36)}-${hash.toString(36)}`;
}

const bytesRead = (key: string) => JSON.stringify(lastRead.get(key) ?? {}).length;

/** What was done in one go has the same name in front (changeOwnEntry). */
const actionOf = (change: SharedTagChange) => change.key!.split('.')[0];

/**
 * The waiting changes that can go ahead of a tag there is no room for: nothing
 * that was done together with it (a rename deletes the old one), and nothing
 * about a tag that has yet to be made.
 */
function withoutNewTags(pending: SharedTagChange[]): SharedTagChange[] {
  const making = pending.filter(makesTag);
  const actions = new Set(making.map(actionOf));
  const ids = new Set(making.map((change) => change.id.toLowerCase()));
  return pending.filter((change) => !actions.has(actionOf(change)) && !ids.has(change.id.toLowerCase()));
}

/**
 * The waiting changes to send next: all of them, and after a refusal only what
 * needs no room, last the deletes without a note. Null when the server had no
 * room for the rest and nothing has changed since: it goes on waiting here.
 */
function nextOffer(key: string, entry: SharedTagsEntry): SharedTagChange[] | null {
  const print = printOf(entry);
  if (entry.held?.print === print) {
    if (bytesRead(key) >= entry.held.bytes) return null;
    // There is less in the mailbox than at the refusal: everything is offered once more.
    offers.delete(key);
    setEntry(key, { held: undefined, knownAt: timeAfter(key, 0) });
  }
  const known = offers.get(key);
  const step = known?.print === print ? known.step : 0;
  offers.set(key, { print, step });
  if (step === 0) return entry.pending;
  if (!entry.unsaved) {
    const smaller = withoutNewTags(entry.pending);
    const deletes = smaller.filter((change) => change.value === null);
    if (step === 1 && smaller.length > 0 && smaller.length < entry.pending.length) return smaller;
    if (step <= 2 && deletes.length > 0) {
      offers.set(key, { print, step: 2 });
      return deletes.map(({ at: _at, ...change }) => { void _at; return change; });
    }
  }
  setEntry(key, { held: { print, bytes: bytesRead(key) }, knownAt: timeAfter(key, 0) });
  tellNoRoom(key, entry.pending.length > 0 ? entry.pending.map((change) => change.key!) : [print]);
  return null;
}

/** Notes in the browser that the changes go out now, before they do: this tab can be closed any moment. */
function noteTried(key: string, offer: SharedTagChange[]): string {
  const request = newKey();
  const sent = new Set(offer.map((change) => change.key));
  setEntry(key, { pending: (entryOf(key)?.pending ?? []).map((change) => (sent.has(change.key) ? markTried([change], request)[0] : change)) });
  return request;
}

/** The request is known not to have arrived. */
function noteRefused(key: string, request: string): void {
  doneKeys.set(key, latestKeys(doneKeys.get(key) ?? [], [request]));
  setEntry(key, { pending: unmarkTried(entryOf(key)?.pending ?? [], new Set([request])) });
}

/** Sends what a login's own tags have that the server doesn't. What it doesn't take stays, and is tried again. */
async function sendOwn(key: string, client: SharedTagsClient, accountId: string): Promise<void> {
  let isFresh = false;
  for (let conflicts = 0; clients.get(key) === client;) {
    const entry = entryOf(key);
    const policy = tagPolicy(loginOf(key));
    if (!entry || !isUnsent(entry) || entry.status === 'unsupported' || !policy.allowed || !policy.settled) return;
    // After a write whose answer never came the server may have it already. And without
    // a connection nothing goes out: it would count as sent, and could have arrived.
    if (!lastRead.has(key) || (!isFresh && navigator.onLine === false)) {
      isFresh = await readOwn(key, client, accountId);
      if (isFresh) continue;
      if (clients.get(key) === client) scheduleUnsentRetry(key);
      return;
    }
    if (!entry.stored) return;
    const offer = nextOffer(key, entry);
    if (!offer) return;
    let request: string | null = null;
    try {
      const plan = planSharedTagsSave({ ...entry.stored, patchable: entry.stored.patchable && !entry.unsaved }, offer);
      if (plan.patches.length > 0) {
        // A map written whole must not go over what another browser wrote since the read.
        const isWhole = plan.patches.some(({ path }) => path.length < 2);
        const since = lastRead.get(key);
        request = noteTried(key, offer);
        // Another tab had written something else: that is in now, and the plan is an old one.
        if (entryOf(key)?.stored !== entry.stored || lastRead.get(key) !== since) {
          noteRefused(key, request);
          continue;
        }
        const { newState } = await client.patchBulwarkMetadata!(accountId, SHARED_TAGS_KEY, plan.patches, isWhole ? { since } : undefined);
        if (clients.get(key) !== client) return;
        noteOwnState(key, newState);
      }
      retryDelays.delete(key);
      finish(key, offer, { stored: plan.result, unsaved: false, knownAt: timeAfter(key), held: undefined });
    } catch (error) {
      if (clients.get(key) !== client) return;
      const isTooLarge = error instanceof MetadataTooLargeError;
      const conflict = error instanceof MetadataPatchError || error instanceof MetadataChangedError;
      // The last two: nothing went out, or the server said no to it.
      const isRefused = isTooLarge || conflict || error instanceof MetadataUnsupportedError || error instanceof MetadataRefusedError;
      if (request && isRefused) noteRefused(key, request);
      if (isTooLarge) {
        offers.set(key, { print: printOf(entry), step: (offers.get(key)?.step ?? 0) + 1 });
        // How full the mailbox is now: room is made once it holds less than this.
        lastRead.delete(key);
        continue;
      }
      lastRead.delete(key);
      if (conflict && conflicts++ < 5) continue;
      scheduleUnsentRetry(key);
      return;
    }
  }
}

const retryDelays = new Map<string, number>();

function scheduleUnsentRetry(key: string): void {
  clearTimeout(retryTimers.get(key)?.timer);
  const delay = retryDelays.get(key) ?? UNSENT_RETRY_MS;
  const timer = setTimeout(() => {
    retryTimers.delete(key);
    const client = clients.get(key);
    const accountId = accountIds.get(key);
    if (!client || !accountId || !isUnsent(entryOf(key))) return;
    if (!mayAskMetadata(client, accountId)) {
      scheduleUnsentRetry(key);
      return;
    }
    retryDelays.set(key, Math.min(delay * 2, 30 * 60_000));
    void loadSharedTags(key, accountId, client, { force: true });
  }, delay);
  retryTimers.set(key, { timer, delay });
}

let lastKeyAt = 0;

/** A key that sorts behind every one made before it in this browser. */
function newKey(): string {
  lastKeyAt = Math.max(Date.now(), lastKeyAt + 1);
  return `${lastKeyAt.toString(36).padStart(9, '0')}-${generateUUID().slice(0, 8)}`;
}

/**
 * Shows a change of a login's own tags at once and sends it as soon as it can
 * go. `first` when the account has none yet: the list the change starts from,
 * and whether the login's own list still has to join it.
 */
export function changeOwnEntry(key: string, changes: SharedTagChange[], first?: { stored: StoredSharedTags; begun: boolean }): void {
  const action = newKey();
  setEntry(key, {
    pending: [...(entryOf(key)?.pending ?? []), ...changes.map((change, i) => ({ ...change, key: `${action}.${String(i).padStart(3, '0')}` }))],
    ...(first ? { ...first, unsaved: true, knownAt: timeAfter(key) } : {}),
  });
  void flushOwnTags(loginOf(key));
}

/** The login's own list has joined the tags that were started without it. */
export function endBegun(key: string): void {
  if (entryOf(key)?.begun) setEntry(key, { begun: false, knownAt: timeAfter(key, 0) });
}

/** Gives up what the server hasn't got: the browser's list has it, or the organisation sets the tags. */
export function dropUnsent(key: string): void {
  const entry = entryOf(key);
  if (!entry) return;
  finish(key, entry.pending, entry.unsaved ? { stored: null, unsaved: false, begun: false, knownAt: timeAfter(key) } : {});
}

/** Tries a login's unsent changes once more, and waits for the answer. */
export async function flushOwnTags(loginId: string): Promise<void> {
  const key = ownTagsKey(loginId);
  const client = clients.get(key);
  const accountId = accountIds.get(key);
  if (client && accountId && isUnsent(entryOf(key))) await inTurn(key, () => sendOwn(key, client, accountId));
}

/** The logins with changes the server hasn't got. */
export const loginsWithUnsent = (): string[] =>
  Object.entries(useSharedTagsStore.getState().entries).filter(([key, entry]) => isOwn(key) && isUnsent(entry)).map(([key]) => loginOf(key));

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
    const policy = tagPolicy(loginOf(key));
    if (!policy.allowed || !policy.settled) return;
    await inTurn(key, async () => {
      if (await readOwn(key, client, accountId)) await sendOwn(key, client, accountId);
      else if (clients.get(key) === client && isUnsent(entryOf(key))) scheduleUnsentRetry(key);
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
        if (isOwn(key)) {
          if (waiting) continue;
          const wait = Math.max(PUSH_DEBOUNCE_MS, (lastPushRead.get(key) ?? 0) + OWN_PUSH_READ_MS - Date.now());
          pushTimers.set(key, setTimeout(() => {
            pushTimers.delete(key);
            if (!mayAskMetadata(known, accountId)) return;
            lastPushRead.set(key, Date.now());
            void loadSharedTags(key, accountId, known, { force: true });
          }, wait));
          continue;
        }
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
        const failed = entry.status === 'unavailable' || entry.readFailedAt !== null || isUnsent(entry);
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
  options: { force?: boolean; server?: string } = {},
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
      const server = options.server ?? '';
      const was = ownerOf(key);
      // The same address can be another account by now, or on another server: nothing of that one shows here.
      if (was.server !== server || !['', accountId].includes(was.accountId)) forgetTagsOf(loginOf(key), key);
      accountIds.set(key, accountId);
      servers.set(key, server);
      takeOwnTagsFromBrowser(loginOf(key));
      setEntry(key, { status: 'loading', loadedAt: 0, readFailedAt: null });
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
export function forgetTagsOf(login: string | null, only?: string): void {
  const known = new Set([...clients.keys(), ...Object.keys(useSharedTagsStore.getState().entries)]);
  const keys = [...known].filter((key) => (only ? key === only : login === null || key.startsWith(sharedTagsKey(login, ''))));
  if (keys.length === 0) return;
  for (const key of keys) {
    clearTimeout(pushTimers.get(key));
    clearTimeout(takenOver.get(key)?.timer);
    clearTimeout(retryTimers.get(key)?.timer);
    for (const kept of [clients, inflight, turns, accountIds, groupConfirmed, ownStates, pushTimers, retryTimers, retryDelays, ...OWN_MAPS]) kept.delete(key);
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
  retryDelays.clear();
  for (const { timer } of takenOver.values()) clearTimeout(timer);
  for (const kept of OWN_MAPS) kept.clear();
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
