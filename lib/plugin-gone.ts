// When the server says an administrator's plugin is gone, the browser runs
// its onUninstall and deletes its code, data and connected accounts. One
// answer is not enough for that: a registry the server couldn't read once
// used to come back empty, and every open browser deleted every admin
// plugin's data at its next refresh. A plugin goes once two answers at least
// GONE_CONFIRM_MS apart said so, with no answer between them that still
// listed it. The first answer is kept in localStorage, so the two may come
// from two page loads.

import { readStoredRecord, writeStoredRecord } from '@/lib/stored-record';

const GONE_SEEN_KEY = 'plugin-gone-seen';
/** The second answer comes at least this long after the first. */
export const GONE_CONFIRM_MS = 60_000;
/** A first answer older than this counts as never given. */
export const GONE_FORGET_MS = 60 * 60_000;

/**
 * One answer of the server: it was asked about `asked` and says `gone` of
 * them are gone. Returns the ids that may go now: said gone before, at least
 * GONE_CONFIRM_MS and at most GONE_FORGET_MS ago, and in no answer since.
 */
export function confirmGone(asked: Iterable<string>, gone: readonly string[], now = Date.now()): string[] {
  // Storage blocked: every answer is a first one, and nothing is removed.
  const seen = readStoredRecord(GONE_SEEN_KEY, (at) => (typeof at === 'number' && Number.isFinite(at) ? at : undefined));
  const goneNow = new Set(gone);
  // Listed again: a later gone starts over.
  for (const id of asked) if (!goneNow.has(id)) delete seen[id];
  for (const [id, at] of Object.entries(seen)) if (now - at > GONE_FORGET_MS || at > now) delete seen[id];
  const confirmed: string[] = [];
  for (const id of goneNow) {
    const at = seen[id];
    if (at === undefined) seen[id] = now;
    else if (now - at >= GONE_CONFIRM_MS) {
      confirmed.push(id);
      delete seen[id];
    }
  }
  writeStoredRecord(GONE_SEEN_KEY, seen);
  return confirmed;
}
