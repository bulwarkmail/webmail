import { browserStorage, readText, removeKeys, writeText } from '@/lib/browser-storage';
import { AVATARS_PREFIX, SIDEBAR_ROWS_PREFIX } from '@/lib/plugin-sandbox/host-keys';

/**
 * What this browser keeps in plain storage that tells of someone's mail and that the app
 * can do without: names, senders, shared accounts, messages by id, a message in a window
 * of its own. The one list for all who remove it: the app lock (lib/app-lock/scrub.ts), a
 * full sign-out (lib/sign-out-cleanup.ts), with it the device wipe, and the sign-out of
 * one account (forgetMailTracesOf).
 */

/**
 * The maps of lib/remembered.ts, which takes no key that isn't here. `byLogin`: what tells
 * whose an entry is; those that can't tell go with every sign-out.
 */
const REMEMBERED = {
  'bulwark-shared-account-pictures-v1': { byLogin: true },
  'bulwark-confirmed-groups-v1': { byLogin: true },
  'bulwark-list-attachments-v1': { byLogin: true },
  'bulwark-body-heights-v1': { byLogin: true },
  'bulwark-team-can-write-v1': { byLogin: true },
  'bulwark-license-banner-v1': { byLogin: true },
  'plugin-sidebar-calendar-colors': { byLogin: false },
  // Domains the user got mail from.
  'bulwark-failed-sender-icons-v1': { byLogin: false },
  'bulwark-own-brand-logos-v1': { byLogin: false },
} as const;
export type RememberedKey = keyof typeof REMEMBERED;
const REMEMBERED_KEYS = Object.keys(REMEMBERED) as RememberedKey[];

/** Which opened messages passed the sender check (lib/receipt-answers.ts): login, account and blob id. */
const RECEIPTS_KEY = 'bulwark-receipt-checked';

export const LOCAL_TRACES: readonly string[] = [
  // Subjects and senders: a list snapshot for a fast start.
  'email-snapshot',
  RECEIPTS_KEY,
  // The folder last open in Files, by name.
  'files-path-stack',
  'files-last-parent-id',
  // Whose items are being dragged (lib/drag-origin.ts).
  'bulwark-drag',
  ...REMEMBERED_KEYS,
];

const SESSION_TRACES: readonly string[] = [
  'pro-tabs',
  // A message's text on its way to the calendar (lib/event-from-mail.ts).
  'bulwark:pending-event-draft',
  ...REMEMBERED_KEYS,
];

/** A message written in a window of its own, with its text (lib/popout/compose-handoff.ts). */
const SESSION_TRACE_PREFIXES: readonly string[] = ['bulwark-popout-compose:'];

const readers = new Set<() => void>();

/** Calls `readAgain` when storage was cleared under what it read. */
export function onMailTracesGone(readAgain: () => void): void {
  readers.add(readAgain);
}

/** What this window keeps for itself. */
export function removeSessionTraces(): void {
  removeKeys((key) => SESSION_TRACES.includes(key) || SESSION_TRACE_PREFIXES.some((prefix) => key.startsWith(prefix)), 'session');
  for (const readAgain of readers) readAgain();
}

/** Every one of them. */
export function removeMailTraces(): void {
  removeKeys((key) => LOCAL_TRACES.includes(key));
  removeSessionTraces();
}

/** Room in a full storage: only what the app gets again by itself goes, as at a lock. The tabs stay. */
function makeRoom(): void {
  removeKeys((key) => LOCAL_TRACES.includes(key) || [AVATARS_PREFIX, SIDEBAR_ROWS_PREFIX].some((prefix) => key.startsWith(prefix)));
  for (const readAgain of readers) readAgain();
}

/** For what has to be written: a full storage loses what isn't needed first. False when it still doesn't take it. */
export function writeMakingRoom(key: string, value: string): boolean {
  writeText(key, value);
  if (readText(key) === value) return true;
  makeRoom();
  writeText(key, value);
  return readText(key) === value;
}

/**
 * An entry as lib/remembered.ts writes it: scope, id, value, time. The scope is the login,
 * alone or before "|"; or the id is. A receipt's begins with the login as well.
 */
function isOf(login: string, entry: unknown): boolean {
  if (typeof entry === 'string') return entry.startsWith(`${login}|`);
  if (!Array.isArray(entry)) return true;
  const [scope, id] = entry as unknown[];
  return scope === login || (typeof scope === 'string' && scope.startsWith(`${login}|`)) || (scope === 'login' && id === login);
}

/** Takes one login's out, and what can't be told apart by login. */
export function forgetMailTracesOf(login: string): void {
  for (const area of ['local', 'session'] as const) {
    for (const key of [RECEIPTS_KEY, ...REMEMBERED_KEYS] as const) {
      try {
        const byLogin = key === RECEIPTS_KEY || REMEMBERED[key].byLogin;
        const entries = JSON.parse(browserStorage(area)?.getItem(key) ?? 'null') as unknown;
        const kept = byLogin && Array.isArray(entries) ? entries.filter((entry) => !isOf(login, entry)) : [];
        if (kept.length > 0) browserStorage(area)?.setItem(key, JSON.stringify(kept));
        else browserStorage(area)?.removeItem(key);
      } catch {
        removeKeys((name) => name === key, area);
      }
    }
  }
  for (const readAgain of readers) readAgain();
}
