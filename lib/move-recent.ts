/**
 * The folders messages were last moved to, per account, most recent first.
 * Kept on this device only; the Move lists show the few that still exist.
 */

import { readStoredRecord } from "./stored-record";

const KEY = "bulwark.moveRecent.v1";
const KEPT = 8;

type Store = Record<string, string[]>;

function read(): Store {
  return readStoredRecord(KEY, (ids) =>
    Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string").slice(0, KEPT) : undefined);
}

export function readRecentMoveTargets(accountId: string | undefined): string[] {
  if (!accountId) return [];
  return read()[accountId] ?? [];
}

export function noteMoveTarget(accountId: string | undefined, mailboxId: string): void {
  if (!accountId || !mailboxId) return;
  const store = read();
  store[accountId] = [mailboxId, ...(store[accountId] ?? []).filter((id) => id !== mailboxId)].slice(0, KEPT);
  try {
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch {
    // Storage full or off: the list just has no recents.
  }
}
