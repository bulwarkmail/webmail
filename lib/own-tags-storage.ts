/**
 * The last known tags of each login's own account, kept in the browser under
 * the login's id: the names are right in the first frame and without a
 * connection, and changes the server hasn't taken yet survive a reload.
 *
 * Every tab of the browser writes here, and a lock can bring back an older
 * copy. So a record is never replaced by another one but joined with it
 * (mergeOwnTags): each waiting change has a key, and `done` names the ones that
 * are over, so neither gets lost and none that was sent comes back. It also
 * names the requests that are known not to have arrived.
 */

import { isRecord } from '@/lib/is-record';
import { stableJson } from '@/lib/stable-json';
import { joinChanges, rebaseChanges, settleChanges, unmarkTried, type SharedTagChange, type StoredSharedTags } from '@/lib/shared-tags';
import { readStoredJson, readStoredRecord, writeStoredJson, writeStoredRecord } from '@/lib/stored-record';

export const OWN_TAGS_KEY = 'account-tags';
/** The logins that show this browser's list, which is another account's by now. */
export const LIST_USERS_KEY = 'account-tags-list-users';

/** The account a record is of: the same address can be another account, and exist on another server of the same host. */
export interface OwnTagsOwner {
  /** Empty for changes made before the login was connected. */
  accountId: string;
  /** mailServerKey of the server. */
  server: string;
}

export interface OwnTagsRecord extends OwnTagsOwner {
  stored: StoredSharedTags | null;
  /** When `stored` was read or written, or given up (null then), in milliseconds; 0 while nothing is known. */
  knownAt: number;
  /** `stored` as a whole isn't on the server yet. */
  unsaved?: boolean;
  /** Started with one tag, while the login's own list wasn't here: that list still has to join it. */
  begun?: boolean;
  pending: SharedTagChange[];
  /** Keys of changes that are over, and of requests that were refused. */
  done: string[];
  /** What the server had no room for: tried again when this differs. */
  held?: { print: string; bytes: number };
  /** Refusals the person has heard of. */
  told: string[];
}

/** So many keys of changes that are over are kept: a tab or a lock can come back with old ones. */
const MAX_KEYS = 200;

const isText = (value: unknown): value is string => typeof value === 'string';
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter(isText) : []);

function readRecord(value: unknown): OwnTagsRecord[] {
  if (!isRecord(value) || !isText(value.accountId) || !isText(value.server)) return [];
  const { stored, held } = value;
  return [{
    accountId: value.accountId,
    server: value.server,
    stored: isRecord(stored) && isRecord(stored.entries) && isRecord(stored.extra) ? stored as unknown as StoredSharedTags : null,
    knownAt: typeof value.knownAt === 'number' ? value.knownAt : 0,
    ...(value.unsaved === true ? { unsaved: true } : {}),
    ...(value.begun === true ? { begun: true } : {}),
    pending: (Array.isArray(value.pending) ? value.pending : []).filter((change) => isRecord(change) && isText(change.id) && isText(change.key)) as SharedTagChange[],
    done: texts(value.done),
    ...(isRecord(held) && isText(held.print) && typeof held.bytes === 'number' ? { held: { print: held.print, bytes: held.bytes } } : {}),
    told: texts(value.told),
  }];
}

/** Undefined, and so left out, when nothing in it can be read. */
function readRecords(value: unknown): OwnTagsRecord[] | undefined {
  const records = Array.isArray(value) ? value.flatMap(readRecord) : [];
  return records.length > 0 ? records : undefined;
}

/** Who shows this browser's list without a copy in an account of their own. The list stays for them, also while they are signed out. */
export const readListUsers = (): string[] => texts(readStoredJson(LIST_USERS_KEY));
export const writeListUsers = (logins: string[]): void => writeStoredJson(LIST_USERS_KEY, logins.length > 0 ? logins : null);

/** The records by login, one for each account it has been. */
export const readOwnTags = (): Record<string, OwnTagsRecord[]> => readStoredRecord(OWN_TAGS_KEY, readRecords);

const sameOwner = (a: OwnTagsOwner, b: OwnTagsOwner): boolean => a.accountId === b.accountId && a.server === b.server;

/** Whether a kept record goes into the one of `owner`: its own, and what was made before the account was known. */
export const belongsTo = (record: OwnTagsOwner, owner: OwnTagsOwner): boolean =>
  record.server === owner.server && (record.accountId === owner.accountId || record.accountId === '');

const saysSomething = (record: OwnTagsRecord): boolean => !!record.stored || record.pending.length > 0;

function writeRecords(loginId: string, records: OwnTagsRecord[]): void {
  const all = readOwnTags();
  const kept = records.filter(saysSomething);
  if (JSON.stringify(all[loginId] ?? []) === JSON.stringify(kept)) return;
  if (kept.length > 0) all[loginId] = kept;
  else delete all[loginId];
  writeStoredRecord(OWN_TAGS_KEY, all);
}

/** What of a record isn't on the server: all that stays of a login that has signed out. */
export const onlyUnsent = (record: OwnTagsRecord): OwnTagsRecord => (record.unsaved ? record : { ...record, stored: null, knownAt: 0 });

/** Puts a record in the place of the ones it was joined with. */
export function writeOwnTags(loginId: string, record: OwnTagsRecord): void {
  const others = (readOwnTags()[loginId] ?? []).filter((kept) => !belongsTo(kept, record));
  writeRecords(loginId, [...others, record]);
}

/**
 * Takes a login's records out. With `keepUnsent` what the server hasn't got
 * stays for the login's next sign-in, as with templates.
 */
export function forgetOwnTags(loginId: string, { keepUnsent = false } = {}): void {
  const records = keepUnsent ? readOwnTags()[loginId] ?? [] : [];
  writeRecords(loginId, records.map(onlyUnsent));
}

/** The keys of all lists once, the oldest left out when they are many. */
export const latestKeys = (...lists: string[][]): string[] => [...new Set(lists.flat())].sort().slice(-MAX_KEYS);

/** Which of two records with the same time counts: the higher one, the same in every tab. The server's word goes before a list of ours. */
const rankOf = ({ stored, unsaved, begun, held }: OwnTagsRecord): string => stableJson([stored ? 1 : 0, unsaved ? 0 : 1, begun ? 0 : 1, stored, held]);

/**
 * Two states of one account's tags as one. The order they are given in must
 * not matter: each tab joins its own state with what another one wrote and
 * writes what differs, so they would go on answering each other.
 */
export function mergeOwnTags(a: OwnTagsRecord, b: OwnTagsRecord): OwnTagsRecord {
  const isLater = b.knownAt === a.knownAt ? rankOf(b) > rankOf(a) : b.knownAt > a.knownAt;
  const [older, newer] = isLater ? [a, b] : [b, a];
  const done = new Set([...a.done, ...b.done]);
  // A request one of them knows of may have arrived, unless the other knows better.
  let pending = unmarkTried(joinChanges(newer.pending, older.pending), done).filter((change) => !done.has(change.key!));
  const { stored } = newer;
  let gone: SharedTagChange[] = [];
  if (stored && !newer.unsaved) {
    // The list one of them wanted to write came second: what was changed in it is made in the other.
    if (older.unsaved && older.stored) pending = rebaseChanges(pending, older.stored, stored);
    ({ left: pending, gone } = settleChanges(stored, pending));
  }
  return { ...newer, pending, done: latestKeys(a.done, b.done, gone.map((change) => change.key!)), told: latestKeys(a.told, b.told) };
}

/** Two copies of the whole storage value. */
export function joinOwnTags(older: string, newer: string): string {
  const [before, after] = [older, newer].map((value) => {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? Object.fromEntries(Object.entries(parsed).map(([login, records]) => [login, readRecords(records) ?? []])) : {};
  });
  const all: Record<string, OwnTagsRecord[]> = { ...before };
  for (const [login, records] of Object.entries(after)) {
    const mine = before[login] ?? [];
    all[login] = [
      ...mine.filter((old) => !records.some((record) => sameOwner(old, record))),
      ...records.map((record) => {
        const old = mine.find((kept) => sameOwner(kept, record));
        return old ? mergeOwnTags(old, record) : record;
      }),
    ];
  }
  return JSON.stringify(all);
}
