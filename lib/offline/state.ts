/**
 * What offline mode (#523) shows: which accounts keep mail on this device,
 * whether the browser is offline, what waits in the outbox, how much the
 * local store uses. The switch itself ("Keep mail on this device") is per account
 * and per browser, in localStorage, never synced: it is off until the user
 * turns it on here.
 */

import { isString, readStoredList, writeStoredJson, readStoredRecord, writeStoredRecord } from '@/lib/stored-record';
import type { TellingReason } from '@/lib/jmap/not-told';
import { PRINCIPALS_OWNER_CAPABILITY, type JmapSession } from '@/lib/jmap/core/protocol';
import { create } from 'zustand';
import { IS_LITE } from '@/lib/lite';
import { writeMakingRoom } from '@/lib/mail-traces';
import type { StoreScope, StoreUsage } from '@/lib/store/area';
import type { ConflictEntry, LocalDraftRow, OutboxEntry } from './queue';
import type { OutboxError } from '@/lib/store/outbox/items';
import type { PersistState } from './storage-health';
import type { SyncProgress } from './sync-progress';

/** localStorage: the local account ids that keep mail on this device. */
export const OFFLINE_ACCOUNTS_KEY = 'bulwark-offline-accounts';
/** localStorage: what each account chose to keep offline, on top of the defaults. Numbers and switches only. */
export const OFFLINE_SCOPE_KEY = 'bulwark-offline-scope';
/** localStorage: what's known about each account's store with the store gone. Numbers only, never content. */
export const OFFLINE_HEALTH_KEY = 'bulwark-offline-health';

/**
 * localStorage: stores moved out of the way at a new sign-in, by the id they have now. No account can
 * have such an id, so nothing lists, opens or sends them. One goes back once it turns out to be the
 * account's. Otherwise it is kept for what is unsent in it.
 */
export const OFFLINE_SET_ASIDE_KEY = 'bulwark-offline-set-aside';

export interface SetAside {
  /** The account id it was kept under. Its settings have the way to delete it. */
  account: string;
  at: number;
  /** Unsent messages in it. Null until the store could say. */
  count: number | null;
  /** Calendar and contact edits in it the server hasn't got. */
  changes?: number;
  /** Templates that are only in this browser, set aside with it (stores/account-templates-store.ts). */
  templates?: number;
  /** Not known yet whose it is. */
  unsure?: true;
  /** Who it was of when it was set aside, by the record: what counts where the store has nothing to say. */
  was?: StoreOwner;
  /** It is the account's, and waits until the store there now has nothing unsent. */
  own?: true;
  /**
   * It is on its way, out or back: a part can still be under the account's id. Cut short there, the
   * next start moves all of it out again, whatever kind of sign-in it is, and only then asks whose
   * it is. Nothing else is done with it.
   */
  open?: true;
  /** Only a store: one found when offline mode was turned on, or the account's own that waits for the policy. What would lie beside it is of whoever is signed in, and is left alone. */
  alone?: true;
  /** The notice that was shown last. */
  told?: 'checking' | 'own' | 'kept';
}

export interface UserChoice extends Partial<Pick<StoreScope, 'days' | 'attachments' | 'maxAttachmentBytes'>> {
  /** Bytes for all attachments and kept files together. Null is no limit, which only the desktop app offers. */
  maxTotalBytes?: number | null;
  /** Off here means the user turned it off: the desktop app's default doesn't turn it back on. */
  on?: boolean;
}

export interface AccountHealth {
  /** Unsent messages and changes last counted: what an eviction loses. */
  pending?: number;
  /** When the last sync finished. Survives a reload, unlike the running state. */
  lastSync?: number;
  /** The store came back empty (see `storeLost`). Unlike that, this stays across a reload until the user has read it. */
  reset?: { at: number; lost: number };
  /** The user cleared the account: another tab that owns the store opens the new one. */
  clearedAt?: number;
}

/** A calendar or contact edit that didn't go through. Lives in its own area's store. */
export interface AreaConflict {
  area: 'calendar' | 'contacts';
  account: string;
  id: number;
  createdAt: number;
  title: string;
  reason: 'refused' | 'changed' | 'gone';
  /** A delete can't be taken back, so it reads differently. */
  destroy: boolean;
  detail: string | null;
  /** Why the others can't be told, when that is what the server refused it for. */
  telling?: TellingReason | null;
  /** The retry action belongs to a later write in the same refusal. */
  hasLaterWrite?: boolean;
  /** It isn't given up: it goes on being tried until the others can be told. */
  waiting?: boolean;
}

export interface OutboxRow {
  id: number;
  account: string;
  createdAt: number;
  subject: string;
  to: string[];
  status: OutboxEntry['status'];
  error?: OutboxError;
}

interface OfflineState {
  /** Accounts with "Keep mail on this device" on. */
  enabled: string[];
  /** The browser says it has no network. */
  browserOffline: boolean;
  /** Mail servers (their URLs) that couldn't be reached at the last request. */
  downServers: string[];
  /** The app started without the server, from the mail on this device. */
  startedOffline: boolean;
  /** The browser won't hand out the private file system here: a private window, say. */
  storageBlocked: boolean;
  /** This computer's key store is there and wouldn't take a store key. Settings say so. */
  keyUnprotected: boolean;
  /** Re-encryptions: how far each got, or that it didn't finish. */
  rekey: Record<string, number | 'failed'>;
  /**
   * Accounts whose store came back empty since this page loaded: the browser
   * cleared their key or file. Whatever warns about eviction can go by this.
   */
  storeLost: string[];
  outbox: OutboxRow[];
  pendingChanges: number;
  /** Changes the server refused, or that met a message changed on another device. */
  conflicts: ConflictEntry[];
  /** The same for calendar events and contacts. */
  areaConflicts: AreaConflict[];
  /** Calendar changes the server has refused so far because the others can't be told yet. */
  waitingChanges: AreaConflict[];
  /** Changes waiting, per account: mail's, the calendar's and the contacts'. */
  changesBy: Record<string, number>;
  /** Events with a waiting change that others are still to be told of, per account, by the server's ids. */
  untoldEvents: Record<string, string[]>;
  /** Drafts that are only on this device: on their way up, or refused by the server. */
  localDrafts: LocalDraftRow[];
  /** A local draft the user asked to open, for the mail page to pick up. */
  draftToOpen: { account: string; jmap: string; id: string } | null;
  usage: Record<string, StoreUsage>;
  choices: Record<string, UserChoice>;
  health: Record<string, AccountHealth>;
  /** What the browser said about keeping this site's data. */
  persist: PersistState;
  /** Accounts that couldn't write, and since when. Gone after the next good sync. */
  storageFull: Record<string, number>;
  /** What was set aside here, by the id its store has now. */
  setAside: Record<string, SetAside>;
  /** How far the sync running for an account got. */
  progress: Record<string, SyncProgress>;
  /** Accounts whose mail is being brought onto the device right now. */
  syncing: string[];
  lastSyncedAt: Record<string, number>;
}

/** The list, where the browser wouldn't store it: then it counts for this page. */
let unwrittenList: string[] | null = null;

/**
 * As it is now, whichever window changed it last. `enabled` below is what this window knows of it: a
 * window where offline mode isn't running, on the sign-in page for one, doesn't hear of a change.
 * So whatever deletes, moves or writes something, or asks before it does, goes by this one.
 * `enabled` is for what is shown, and for a client that was checked (storeIsOf).
 */
export const readEnabled = (): string[] => unwrittenList ?? readStoredList(OFFLINE_ACCOUNTS_KEY, isString);

function readRecord<T>(key: string): Record<string, T> {
  return readStoredRecord(key, (value) => value as T);
}

export const useOfflineStore = create<OfflineState>()(() => ({
  enabled: readEnabled(),
  browserOffline: typeof navigator !== 'undefined' && navigator.onLine === false,
  downServers: [],
  startedOffline: false,
  storeLost: [],
  storageBlocked: false,
  keyUnprotected: false,
  rekey: {},
  outbox: [],
  pendingChanges: 0,
  conflicts: [],
  areaConflicts: [],
  waitingChanges: [],
  changesBy: {},
  untoldEvents: {},
  localDrafts: [],
  draftToOpen: null,
  usage: {},
  choices: readRecord<UserChoice>(OFFLINE_SCOPE_KEY),
  health: readRecord<AccountHealth>(OFFLINE_HEALTH_KEY),
  persist: 'unknown',
  storageFull: {},
  setAside: readRecord<SetAside>(OFFLINE_SET_ASIDE_KEY),
  progress: {},
  syncing: [],
  lastSyncedAt: {},
}));

export function writeChoice(account: string, patch: UserChoice): void {
  const stored = readStoredChoices();
  const choices = { ...stored, [account]: { ...stored[account], ...patch } };
  useOfflineStore.setState({ choices });
  writeStoredRecord(OFFLINE_SCOPE_KEY, choices);
}

export function forgetAccountState(account: string): void {
  const { usage, storageFull, progress, lastSyncedAt, rekey, storeLost } = useOfflineStore.getState();
  const [choices, health] = [readStoredChoices(), readStoredHealth()];
  const without = <T,>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([id]) => id !== account));
  const next = {
    choices: without(choices), health: without(health), usage: without(usage), storageFull: without(storageFull), progress: without(progress),
    lastSyncedAt: without(lastSyncedAt), rekey: without(rekey), storeLost: storeLost.filter((id) => id !== account),
  };
  useOfflineStore.setState(next);
  writeStoredRecord(OFFLINE_SCOPE_KEY, next.choices);
  writeStoredRecord(OFFLINE_HEALTH_KEY, next.health);
}

export function writeHealth(account: string, patch: AccountHealth): void {
  const health = readStoredHealth();
  const current = health[account];
  if (current && Object.entries(patch).every(([key, value]) => current[key as keyof AccountHealth] === value)) return;
  const next = { ...health, [account]: { ...current, ...patch } };
  useOfflineStore.setState({ health: next });
  writeStoredRecord(OFFLINE_HEALTH_KEY, next);
}

/** The state of other tabs, after a storage event. */
export function readStoredChoices(): Record<string, UserChoice> {
  return readRecord<UserChoice>(OFFLINE_SCOPE_KEY);
}

export function readStoredHealth(): Record<string, AccountHealth> {
  return readRecord<AccountHealth>(OFFLINE_HEALTH_KEY);
}

/** Nothing is kept for anyone any more. Those still signed in stay off if they turned it off. */
export function forgetAllAccountState(signedIn: readonly string[] = []): void {
  const off: Record<string, UserChoice> = {};
  for (const [account, choice] of Object.entries(readStoredChoices())) {
    if (choice.on === false && signedIn.includes(account)) off[account] = { on: false };
  }
  useOfflineStore.setState({ choices: off, health: {}, usage: {}, storageFull: {}, progress: {}, lastSyncedAt: {}, rekey: {}, storeLost: [], areaConflicts: [], waitingChanges: [], changesBy: {} });
  writeStoredRecord(OFFLINE_SCOPE_KEY, off);
  writeStoredRecord(OFFLINE_HEALTH_KEY, {});
}

/** False when the browser wouldn't store it. */
export function writeEnabled(enabled: string[]): boolean {
  let written = true;
  if (enabled.length > 0) written = writeMakingRoom(OFFLINE_ACCOUNTS_KEY, JSON.stringify(enabled));
  else writeStoredJson(OFFLINE_ACCOUNTS_KEY, null);
  unwrittenList = written ? null : enabled;
  useOfflineStore.setState({ enabled });
  return written;
}

/** Changes the list as it is now: written from what this window remembers, an account another one turned on or off meanwhile would be lost or back. */
export function changeEnabled(change: (enabled: string[]) => string[]): boolean {
  return writeEnabled(change(readEnabled()));
}

/** localStorage: accounts the app dropped by itself, and when. Their data waits for a new sign-in. */
export const OFFLINE_EVICTED_KEY = 'bulwark-offline-evicted';
/** How long that data waits. */
export const EVICTED_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

export function readEvicted(): Record<string, number> {
  return readRecord<number>(OFFLINE_EVICTED_KEY);
}

/** Only an account that keeps mail here has anything to wait for. */
export function markEvicted(account: string, now = Date.now()): void {
  if (readEnabled().includes(account)) writeStoredRecord(OFFLINE_EVICTED_KEY, { ...readEvicted(), [account]: now });
}

export function clearEvicted(account: string): void {
  const evicted = readEvicted();
  if (!(account in evicted)) return;
  delete evicted[account];
  writeStoredRecord(OFFLINE_EVICTED_KEY, evicted);
}

/**
 * localStorage: the JMAP account and the server each store belongs to. The app's account id is only
 * `username@host`, and an address can move to another person, so that alone doesn't vouch for a
 * store that waits for a sign-in.
 */
export const OFFLINE_OWNERS_KEY = 'bulwark-offline-owners';

export interface StoreOwner {
  jmap: string;
  server: string;
  /** What the server signs its web push with: made once for an installation. Not every server has one, and an admin can replace it. */
  key?: string;
  /** The address the server gave for its API, to compare with a store's session where there is no key. */
  api?: string;
  /** The copies here are from before its key changed. */
  renew?: true;
}

/** A client as far as its owner goes. */
interface StoreClientRef {
  getAccountId(): string;
  getServerUrl(): string;
  getSessionSnapshot?(): unknown;
}

/** Who a client, or the session kept in a store, is signed in as: what an owner record is made of. */
export function ownerOfSession(jmap: string, server: string, snapshot: unknown): StoreOwner {
  const session = snapshot as { apiUrl?: unknown; capabilities?: Record<string, { applicationServerKey?: unknown } | undefined> } | null | undefined;
  const key = session?.capabilities?.['urn:ietf:params:jmap:webpush-vapid']?.applicationServerKey;
  return { jmap, server, ...(typeof key === 'string' ? { key } : {}), ...(typeof session?.apiUrl === 'string' ? { api: mailServerKey(session.apiUrl) } : {}) };
}

/** Whether the session says who its mailbox belongs to (RFC 9670). Where it doesn't, several logins may have the same id. */
function saysWhoOwns(snapshot: unknown, jmap: string): boolean {
  const mailbox = (snapshot as JmapSession | null | undefined)?.accounts?.[jmap];
  const owner = mailbox?.accountCapabilities?.[PRINCIPALS_OWNER_CAPABILITY] as { accountIdForPrincipal?: unknown } | undefined;
  return !!mailbox?.isPersonal && owner?.accountIdForPrincipal === jmap;
}

export function readStoreOwners(): Record<string, StoreOwner> {
  return readRecord<StoreOwner>(OFFLINE_OWNERS_KEY);
}

/** Takes out the owner records `gone` says yes to, with what's noted beside them. */
export function forgetStoreOwners(gone: (account: string) => boolean): void {
  for (const account of [...unwritten.keys()]) if (gone(account)) unwritten.delete(account);
  for (const key of [OFFLINE_OWNERS_KEY, OFFLINE_ORIGIN_ONLY_OWNERS_KEY]) {
    const records = Object.entries(readRecord<unknown>(key));
    const kept = records.filter(([account]) => !gone(account));
    if (kept.length < records.length) writeStoredRecord(key, Object.fromEntries(kept));
  }
}

/** Owners the browser wouldn't store (its storage is full): they count for this page, over an older record. */
const unwritten = new Map<string, StoreOwner>();

/** The owner of what is kept under the account's id. */
export const storeOwner = (account: string): StoreOwner | undefined => unwritten.get(account) ?? readStoreOwners()[account];

/** False when the browser wouldn't store it. */
function noteOwner(account: string, owner: StoreOwner): boolean {
  if (writeMakingRoom(OFFLINE_OWNERS_KEY, JSON.stringify({ ...readStoreOwners(), [account]: owner }))) {
    unwritten.delete(account);
    return true;
  }
  unwritten.set(account, owner);
  return false;
}

/** The clients that were checked, each with who it was signed in as then. */
const checkedClients = new WeakMap<object, { account: string; owner: StoreOwner }>();

/** The same key is the same server at whatever address, another one another server. */
export function isSameServer(known: StoreOwner, now: StoreOwner, keptFromBefore = false): boolean {
  return known.key && now.key ? known.key === now.key : sameStoreServer(known.server, now.server, keptFromBefore);
}

/** A store with another owner couldn't be closed or moved out of the way. */
export const STORE_NOT_CLEARED = 'STORE_NOT_CLEARED';
/** The same, because the browser's storage has no room for what has to be written down about it. */
export const STORAGE_FULL = 'STORAGE_FULL';
export const isStoreInTheWay = (error: unknown): boolean => error instanceof Error && [STORE_NOT_CLEARED, STORAGE_FULL].includes(error.message);

/**
 * Before an account's client is used for anything, once the server has said who it is: at a
 * sign-in, at a start and at an account switch. The id is only `username@host`: a host can run a
 * second server on another port or path, and an address can move to another JMAP account. The id
 * itself doesn't include the port, because every store, setting and server-side record of an
 * existing account is keyed by it.
 *
 * At a new sign-in, what is kept under the id is moved out of the way first, unless the record
 * proves that it is this owner's: same id, same server, same key. Whose it is gets asked after that
 * (lib/offline/offline-mode.ts settleSetAside), and this waits a moment for the answer, so that
 * the account's own store is usually back before anything shows. A record without a key, from an
 * older version, proves nothing: a server set up anew can give out the same ids.
 *
 * `kept`: the client runs on a sign-in this browser kept, not on a new one. A server that still
 * takes it means the same account by it, also when its ids, its address or its key changed: a
 * restored or updated server, a Legacy Proxy with a new data folder. Nothing is moved then. With
 * another key, the copies are fetched anew. But not while something of the account is on its way
 * (SetAside.open): what the browser kept can be from the sign-in that was cut short, so it counts
 * as a new one.
 */
export async function checkStoreOwner(account: string, client: StoreClientRef, serverUrl: string, { kept = false }: { kept?: boolean } = {}): Promise<void> {
  const keptFromBefore = !!originOnlyOwners()[account];
  const now = ownerOfSession(client.getAccountId(), mailServerKey(serverUrl), client.getSessionSnapshot?.());
  /** Asked again once it is this window's turn: another one may have been at it. */
  const look = () => {
    const known = storeOwner(account);
    // Another window can have turned it on: one on the sign-in page doesn't hear of that.
    const isOn = readEnabled().includes(account);
    const sameServer = !!known && isSameServer(known, now, keptFromBefore);
    const others = !!known && !(known.jmap === now.jmap && sameServer);
    const proven = !!known && !others && !(!known.key && !!now.key);
    return { known, isOn, others, elsewhere: !!known && !sameServer, move: !kept && (others || (isOn && !proven)), was: known && keptFromBefore && sameServer ? { ...known, server: now.server } : known };
  };
  const { known, isOn, others, move } = look();
  const unfinished = isOnItsWay(account);
  const namesOwner = saysWhoOwns(client.getSessionSnapshot?.(), now.jmap);
  const theirs = (entry: SetAside) => !kept && wasOf(entry, now) && (entry.account === account || namesOwner);
  const back = Object.values(readSetAside()).some(theirs);
  const moving = !IS_LITE && (move || unfinished || back);
  const renew = isOn && !unfinished && (!!known?.renew || (kept && !!known?.key && !!now.key && known.key !== now.key));
  // The first spelling of the address stays: other windows have clients that go by it.
  const server = kept && known && !keptFromBefore && !(unfinished && others) ? known.server : now.server;
  const key = now.key ?? (others ? undefined : known?.key);
  const note = () => noteOwner(account, { ...now, server, ...(key ? { key } : {}), ...(renew ? { renew } : {}) });
  if (moving) await offlineMode().then((offline) => offline.moveOutOfTheWay(account, look, note, theirs));
  else note();
  trustClient(account, client, server);
  if (keptFromBefore) dropOriginOnlyOwner(account);
  if (renew) {
    void offlineMode().then((offline) => offline.renewCopies(account)).then(() => {
      const { renew: _done, ...owner } = storeOwner(account) ?? now;
      if (owner.jmap === now.jmap && owner.key === now.key) noteOwner(account, owner);
    }).catch(() => {});
  }
  if (moving) await offlineMode().then((offline) => offline.whenSettled(account));
}

/** Loaded here, not signed up by the page: a sign-in can come before the page has started offline mode. */
function offlineMode(): Promise<typeof import('./offline-mode')> {
  return import('./offline-mode').catch((cause: unknown) => { throw new Error(STORE_NOT_CLEARED, { cause }); });
}

/** Notes who the client is signed in as. A pop-out does only this: whose the store is, the main windows say. */
export function trustClient(account: string, client: StoreClientRef, server = mailServerKey(client.getServerUrl())): void {
  checkedClients.set(client, { account, owner: ownerOfSession(client.getAccountId(), server, client.getSessionSnapshot?.()) });
}

/**
 * Whether the store under `account` is the one of the account this client is signed in to. Only for
 * a client that was checked and is still signed in as the same: nothing kept there is read for
 * another one or sent with it.
 */
export function storeIsOf(account: string, client: StoreClientRef): boolean {
  const checked = checkedClients.get(client);
  const owner = storeOwner(account);
  if (checked?.account !== account || !owner || owner.jmap !== checked.owner.jmap || !isSameServer(owner, checked.owner)) return false;
  // The check writes the key of a server that has one. Without it, only an older version has said whose the store is.
  if (checked.owner.key && !owner.key) return false;
  const now = ownerOfSession(client.getAccountId(), checked.owner.server, client.getSessionSnapshot?.());
  return now.jmap === checked.owner.jmap && now.key === checked.owner.key;
}

// ---- Set aside ----

/** What the id of something set aside starts with. Account ids are `name@host`. */
export const SET_ASIDE_PREFIX = 'aside:';

export const readSetAside = () => readRecord<SetAside>(OFFLINE_SET_ASIDE_KEY);

/** Null takes it off the list. False when the browser wouldn't store it. */
export function writeSetAside(id: string, entry: SetAside | null): boolean {
  const { [id]: _before, ...rest } = readSetAside();
  let written = true;
  if (entry) written = writeMakingRoom(OFFLINE_SET_ASIDE_KEY, JSON.stringify({ ...rest, [id]: entry }));
  else writeStoredRecord(OFFLINE_SET_ASIDE_KEY, rest);
  useOfflineStore.setState({ setAside: readSetAside() });
  return written;
}

/**
 * localStorage: accounts whose store went aside, each with the other stores that have since forgotten
 * the old drafts they wanted to remove through it (lib/offline/flush.ts).
 */
export const OFFLINE_CHANGED_OWNERS_KEY = 'bulwark-offline-changed-owners';

const readChangedOwners = () => readRecord<string[]>(OFFLINE_CHANGED_OWNERS_KEY);

/** Nothing any store noted before now is removed through `login`. */
export function noteChangedOwner(login: string): void {
  writeStoredRecord(OFFLINE_CHANGED_OWNERS_KEY, { ...readChangedOwners(), [login]: [] });
}

/** The logins the store under `account` still has to forget about. */
export const loginsToForget = (account: string) => Object.entries(readChangedOwners()).filter(([, done]) => !done.includes(account)).map(([login]) => login);

export function noteLoginForgotten(account: string, login: string): void {
  const all = readChangedOwners();
  if (all[login] && !all[login].includes(account)) writeStoredRecord(OFFLINE_CHANGED_OWNERS_KEY, { ...all, [login]: [...all[login], account] });
}

/** Something of the account was cut short on its way out or back, or is on it in another window. */
const isOnItsWay = (account: string) => Object.values(readSetAside()).some((entry) => entry.account === account && !!entry.open);

/** Something is set aside, and nobody can say yet whether it is this account's: nothing goes out for it that lies outside the store. */
export const isUndecided = (account: string) => Object.values(readSetAside()).some((entry) => entry.account === account && holdsWhatIsBeside(entry));

/** Settled as another account's than the one signed in then, and `owner`'s by the record. */
const wasOf = ({ was, unsure, own, open }: SetAside, owner: StoreOwner): boolean =>
  !!was && !unsure && !own && !open && was.jmap === owner.jmap && isSameServer(was, owner);

/** While it is asked whose a store is, what lies beside it waits too, the drive on this computer and old drafts in another login. */
export const holdsWhatIsBeside = ({ unsure, own, alone }: SetAside): boolean => !!unsure && !own && !alone;

/** Whether the store's files have to stay when nobody is signed in any more. */
export const storeHasWaiting = () => Object.keys(readEvicted()).length > 0 || Object.keys(readSetAside()).length > 0;

/**
 * localStorage: '2' once the owner records on this device were sorted: every record written since
 * names the server's origin and mount path (mailServerKey), and the ones kept from before, which
 * name the origin only, are listed under OFFLINE_ORIGIN_ONLY_OWNERS_KEY.
 */
export const OFFLINE_OWNERS_FORMAT_KEY = 'bulwark-offline-owners-format';
/** localStorage: the accounts whose owner record is from before mount paths were noted. */
export const OFFLINE_ORIGIN_ONLY_OWNERS_KEY = 'bulwark-offline-owners-origin-only';

/** The accounts whose owner record names the origin only, sorting the records on the first call. */
function originOnlyOwners(): Record<string, true> {
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem(OFFLINE_OWNERS_FORMAT_KEY) !== '2') {
      const kept: Record<string, true> = {};
      for (const [account, owner] of Object.entries(readStoreOwners())) {
        if (owner?.server === originOf(owner.server)) kept[account] = true;
      }
      writeStoredRecord(OFFLINE_ORIGIN_ONLY_OWNERS_KEY, kept);
      localStorage.setItem(OFFLINE_OWNERS_FORMAT_KEY, '2');
    }
  } catch {
    /* storage unavailable */
  }
  return readRecord<true>(OFFLINE_ORIGIN_ONLY_OWNERS_KEY);
}

function dropOriginOnlyOwner(account: string): void {
  const kept = readRecord<true>(OFFLINE_ORIGIN_ONLY_OWNERS_KEY);
  if (!(account in kept)) return;
  delete kept[account];
  writeStoredRecord(OFFLINE_ORIGIN_ONLY_OWNERS_KEY, kept);
}

/**
 * The mail server a URL names: its origin and the path it is mounted at. Two servers on one host
 * (another port, another path) are two servers; two spellings of one origin (a default port
 * written out, an upper-case host name) are one.
 */
export function mailServerKey(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return url.replace(/\/+$/, '').toLowerCase();
  }
}

/**
 * Whether the server a store was recorded for is `server` (mailServerKey). A record kept from
 * before paths were noted names an origin only: it matches any path on that origin, until the
 * sign-in that rewrites it. Every other record matches its own origin and path only, a server at
 * the root of the host included.
 */
function sameStoreServer(known: string, server: string, keptFromBefore: boolean): boolean {
  if (known === server) return true;
  return keptFromBefore && known === originOf(known) && known === originOf(server);
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url.replace(/\/+$/, '').toLowerCase();
  }
}

/** localStorage: who a dropped account was, only in the desktop app: its plugin secrets are on this device's server, under this. */
export const OFFLINE_EVICTED_OWNERS_KEY = 'bulwark-offline-evicted-owners';

export interface EvictedOwner {
  username: string;
  serverUrl: string;
}

export function readEvictedOwners(): Record<string, EvictedOwner> {
  return readRecord<EvictedOwner>(OFFLINE_EVICTED_OWNERS_KEY);
}

export function rememberEvictedOwner(account: string, owner: EvictedOwner): void {
  writeStoredRecord(OFFLINE_EVICTED_OWNERS_KEY, { ...readEvictedOwners(), [account]: { username: owner.username, serverUrl: owner.serverUrl } });
}

export function dropEvictedOwner(account: string): void {
  const owners = readEvictedOwners();
  if (!(account in owners)) return;
  delete owners[account];
  writeStoredRecord(OFFLINE_EVICTED_OWNERS_KEY, owners);
}

export function isEvicted(account: string): boolean {
  return account in readEvicted();
}

/** The accounts whose data may show here: not those waiting for a sign-in, which may be someone else's. */
export function visibleAccounts(): string[] {
  const evicted = readEvicted();
  return readEnabled().filter((account) => !(account in evicted));
}

/**
 * Drops the plain-text list kept in localStorage for a quick start (email-store)
 * once the store can do that job. Until an account's first sync finishes it's
 * what stays on screen, so turning the store on alone doesn't remove it.
 */
export function forgetMailSnapshot(account: string): void {
  try {
    const raw = localStorage.getItem('email-snapshot');
    if (raw && (JSON.parse(raw) as { account?: unknown } | null)?.account !== account) return;
    localStorage.removeItem('email-snapshot');
  } catch {
    localStorage.removeItem('email-snapshot');
  }
}

export function serverKey(url: string): string {
  return url.replace(/\/+$/, '').toLowerCase();
}

/** The browser is offline, or this mail server (any, without one) couldn't be reached. */
export function isOfflineNow(serverUrl?: string): boolean {
  const { browserOffline, downServers } = useOfflineStore.getState();
  if (browserOffline) return true;
  return serverUrl ? downServers.includes(serverKey(serverUrl)) : downServers.length > 0;
}

export function setServerDown(serverUrl: string, down: boolean): boolean {
  const key = serverKey(serverUrl);
  const { downServers } = useOfflineStore.getState();
  const was = downServers.includes(key);
  if (was !== down) useOfflineStore.setState({ downServers: down ? [...downServers, key] : downServers.filter((s) => s !== key) });
  return was;
}

/** The switch as another tab left it (it changed in localStorage there). */
export function readEnabledFrom(raw: string | null): string[] {
  try {
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}
