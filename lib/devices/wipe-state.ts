/**
 * What a wipe has to remember in localStorage, in a store-free module the auth
 * store can import. Nothing here names a subject, and what stays after a wipe
 * is a count, a row id and the secret for that one row.
 */

import type { ForcedSignOutKind } from '@/lib/offline/credentials-rejected';
import { EVICTED_KEEP_MS, readEvicted } from '@/lib/offline/state';
import type { WipeReason } from './types';
import { createListeners } from '@/lib/listeners';
import { isString, readStoredJson, readStoredList, writeStoredJson, writeStoredRecord } from '@/lib/stored-record';

const PENDING_KEY = 'bulwark-wipe-pending';
const CONFIRM_KEY = 'bulwark-wipe-confirm';
const NOTE_KEY = 'bulwark-wipe-note';
const REFUSED_KEY = 'bulwark-credentials-refused';
const DATABASES_KEY = 'bulwark-wipe-databases';
const TRIES_KEY = 'bulwark-wipe-tries';
const STUCK_ROWS_KEY = 'bulwark-wipe-rows';
const PUSH_KEY = 'bulwark-wipe-push';

/** The pending entry for a wipe of everything on this device. */
export const WHOLE_DEVICE = '*';

/**
 * A 401 after re-auth has to last this long before the login counts as refused.
 * Two answers a moment apart can be one bad moment on the server.
 */
export const CREDENTIALS_REFUSED_CONFIRM_MS = 60_000;

// ---- A wipe under way: finished at the next page load if this one dies ----

export function readPendingWipes(): Record<string, WipeReason> {
  return readStoredJson<Record<string, WipeReason>>(PENDING_KEY) ?? {};
}

export function markWipePending(account: string, reason: WipeReason): void {
  writeStoredJson(PENDING_KEY, { ...readPendingWipes(), [account]: reason });
}

export function clearWipePending(account: string): void {
  const pending = readPendingWipes();
  delete pending[account];
  writeStoredRecord(PENDING_KEY, pending);
  dropWipeTries(account);
}

// ---- A wipe with steps that failed: those run again at the next starts, and then no more ----

/** A step that fails this often fails every time: a damaged profile, a full disk. */
export const MAX_WIPE_TRIES = 3;

export interface WipeTries {
  tries: number;
  /** The steps the last run couldn't do. */
  failed: string[];
  /** The run got to its end, the sign-out included: whoever is signed in now came after it. */
  finished?: boolean;
}

export function readWipeTries(): Record<string, WipeTries> {
  return readStoredJson<Record<string, WipeTries>>(TRIES_KEY) ?? {};
}

export function writeWipeTries(account: string, entry: WipeTries): void {
  writeStoredJson(TRIES_KEY, { ...readWipeTries(), [account]: entry });
}

export function dropWipeTries(account: string): void {
  const tries = readWipeTries();
  delete tries[account];
  writeStoredRecord(TRIES_KEY, tries);
}

/**
 * Takes a wipe off the list without calling it done. Its confirmation goes first, or the next
 * contact would send it: the instance never hears of a wipe that didn't finish, and an admin's
 * list goes on saying it's waiting.
 */
export function giveUpWipe(account: string): void {
  for (const entry of readWipeConfirmations()) {
    if (!entry.drop && (account === WHOLE_DEVICE || entry.account === account)) dropWipeConfirmation(entry.id);
  }
  clearWipePending(account);
}

// ---- Rows of wiped accounts the key database wouldn't delete: the instance may go on asking for the same wipe ----

export function readStuckRows(): string[] {
  return readStoredList(STUCK_ROWS_KEY, isString);
}

export function setRowStuck(id: string, stuck: boolean): void {
  const rest = readStuckRows().filter((other) => other !== id);
  const rows = stuck ? [...rest, id] : rest;
  writeStoredJson(STUCK_ROWS_KEY, rows.length > 0 ? rows : null);
}

// ---- Web Push ends after a wipe is off the list: at the next start, if the page goes before that ----

export function isPushEnding(): boolean {
  return readStoredJson<boolean>(PUSH_KEY) === true;
}

export function setPushEnding(ending: boolean): void {
  writeStoredJson(PUSH_KEY, ending ? true : null);
}

// ---- Telling the instance: sent until it gets through ----

export interface WipeConfirmation {
  id: string;
  secret: string;
  reason: WipeReason;
  /** Null: it couldn't be counted. Not the same as none. */
  unsent: number | null;
  /** Whose wipe this says is done: not sent until it is. Stays on this device. */
  account?: string;
  /** Not a wipe but a sign-out, whose row goes too. */
  drop?: boolean;
}

export function readWipeConfirmations(): WipeConfirmation[] {
  const list = readStoredJson<WipeConfirmation[]>(CONFIRM_KEY) ?? [];
  return Array.isArray(list) ? list : [];
}

export function queueWipeConfirmation(entry: WipeConfirmation): void {
  writeStoredJson(CONFIRM_KEY, [...readWipeConfirmations().filter((other) => other.id !== entry.id), entry]);
}

export function dropWipeConfirmation(id: string): void {
  const rest = readWipeConfirmations().filter((entry) => entry.id !== id);
  writeStoredJson(CONFIRM_KEY, rest.length > 0 ? rest : null);
}

// ---- The note at the next sign-in: a count, never subjects ----

export interface WipeNote {
  unsent: number;
  /** Some of it couldn't be counted, so there may have been more than `unsent`. */
  unknown?: true;
}

export function addWipeNote(unsent: number | null): void {
  const before = readStoredJson<WipeNote>(NOTE_KEY);
  const note: WipeNote = { unsent: (before?.unsent ?? 0) + (unsent ?? 0) };
  if (before?.unknown || unsent === null) note.unknown = true;
  writeStoredJson(NOTE_KEY, note);
}

/** Once: whoever shows it takes it. Null when no wipe left a word. */
export function consumeWipeNote(): WipeNote | null {
  const note = readStoredJson<WipeNote>(NOTE_KEY);
  writeStoredJson(NOTE_KEY, null);
  if (!note || typeof note.unsent !== 'number') return null;
  return note.unknown ? { unsent: note.unsent, unknown: true } : { unsent: note.unsent };
}

// ---- A login ended with nobody asking: what waits for the next sign-in. A count, never subjects ----

export interface RefusedLogin {
  at: number;
  /** Unsent messages waiting. Null: not counted yet, or the store couldn't say. */
  unsent: number | null;
  /** Not one bad answer at a start: what a deletion the organisation asked for needs. */
  certain: boolean;
  /** Absent: `refused`. */
  kind?: ForcedSignOutKind;
  /** The count has been asked for, whatever came back. */
  counted?: boolean;
  /** Accounts signed in beside it at the time: they may see its name, and nobody else does. */
  seenBy?: string[];
  label?: string;
  username?: string;
  toasted?: boolean;
}

export interface RefusedLoginMark {
  certain?: boolean;
  kind?: ForcedSignOutKind;
  seenBy?: string[];
  label?: string;
  username?: string;
}

export function readRefusedLogins(): Record<string, RefusedLogin> {
  return readStoredJson<Record<string, RefusedLogin>>(REFUSED_KEY) ?? {};
}

const refusedListeners = createListeners();

/** For the sign-in page: the count comes after the page does. */
export const onRefusedLoginsChanged = refusedListeners.subscribe;

function writeRefused(refused: Record<string, RefusedLogin>): void {
  writeStoredRecord(REFUSED_KEY, refused);
  refusedListeners.notify();
}

export function markLoginRefused(account: string, mark: RefusedLoginMark = {}, now = Date.now()): void {
  const before = readRefusedLogins();
  const { certain = true, kind = 'refused', seenBy, label, username } = mark;
  writeRefused({
    ...before,
    [account]: {
      at: before[account]?.at ?? now,
      unsent: null,
      certain: certain || before[account]?.certain === true,
      kind,
      ...(seenBy?.length ? { seenBy, label, username } : {}),
    },
  });
}

export function setRefusedCount(account: string, unsent: number | null): void {
  const before = readRefusedLogins();
  if (before[account]) writeRefused({ ...before, [account]: { ...before[account], unsent, counted: true } });
}

export function dropRefusedLogin(account: string): void {
  const refused = readRefusedLogins();
  if (!(account in refused)) return;
  delete refused[account];
  writeRefused(refused);
}

export interface RefusedWait {
  unsent: number | null;
  /** When the data goes if nobody signs in. */
  until: number;
  kind: ForcedSignOutKind;
}

/** What the sign-in page says. Numbers only: whoever reads it may not be the person it's about. */
export function refusedWaits(): RefusedWait[] {
  const evicted = readEvicted();
  return Object.entries(readRefusedLogins())
    .filter(([account, wait]) => account in evicted && wait.unsent !== 0)
    .map(([account, wait]) => ({ unsent: wait.unsent, until: evicted[account] + EVICTED_KEEP_MS, kind: wait.kind ?? 'refused' }));
}

export interface SiblingWait extends RefusedWait {
  account: string;
  label: string;
  username: string;
}

function asSiblingWait(account: string, wait: RefusedLogin, evictedAt: number): SiblingWait {
  return {
    account,
    label: wait.label ?? account,
    username: wait.username ?? '',
    unsent: wait.unsent,
    until: evictedAt + EVICTED_KEEP_MS,
    kind: wait.kind ?? 'refused',
  };
}

/** For the account switcher: accounts that left while `active` was signed in beside them. Nobody else sees their names. */
export function siblingWaits(active: string | null | undefined): SiblingWait[] {
  if (!active) return [];
  const evicted = readEvicted();
  return Object.entries(readRefusedLogins())
    .filter(([account, wait]) => account in evicted && wait.seenBy?.includes(active))
    .map(([account, wait]) => asSiblingWait(account, wait, evicted[account]));
}

/** Once each: what the toast says when such an account leaves. Waits for the count, so it can say it. */
export function takeSiblingToasts(active: string | null | undefined): SiblingWait[] {
  if (!active) return [];
  const evicted = readEvicted();
  const refused = readRefusedLogins();
  const due = Object.entries(refused)
    .filter(([account, wait]) => account in evicted && wait.seenBy?.includes(active) && wait.counted && !wait.toasted);
  if (due.length === 0) return [];
  writeRefused({ ...refused, ...Object.fromEntries(due.map(([account, wait]) => [account, { ...wait, toasted: true }])) });
  return due.map(([account, wait]) => asSiblingWait(account, wait, evicted[account]));
}

/** A date for these notes, in the page's language. */
export function waitDate(until: number): string {
  const language = typeof document === 'undefined' ? undefined : document.documentElement.lang || undefined;
  return new Date(until).toLocaleDateString(language, { dateStyle: 'medium' });
}

// ---- Plugin databases a running frame kept open: tried again at the next load ----

export function readBlockedDatabases(): Record<string, number> {
  return readStoredJson<Record<string, number>>(DATABASES_KEY) ?? {};
}

export function writeBlockedDatabases(blocked: Record<string, number>): void {
  writeStoredRecord(DATABASES_KEY, blocked);
}

/** Whether anything is left over from an earlier wipe, so a start must look. */
export function wipeWorkWaiting(): boolean {
  return Object.keys(readPendingWipes()).length > 0
    || readWipeConfirmations().length > 0
    || Object.keys(readBlockedDatabases()).length > 0;
}
