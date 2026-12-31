/**
 * The last known tags of each login's own account, kept in the browser under
 * the login's id: the names are right in the first frame and without a
 * connection, and changes the server hasn't taken yet survive a reload.
 */

import { isRecord } from '@/lib/is-record';
import type { SharedTagChange, StoredSharedTags } from '@/lib/shared-tags';
import { readStoredRecord, writeStoredRecord } from '@/lib/stored-record';

export const OWN_TAGS_KEY = 'account-tags';

export interface OwnTagsRecord {
  /** The JMAP account they are of: the same address can become another one. */
  accountId: string;
  stored: StoredSharedTags | null;
  /** `stored` as a whole isn't on the server yet. */
  unsaved?: boolean;
  pending: SharedTagChange[];
}

function readRecord(value: unknown): OwnTagsRecord | undefined {
  if (!isRecord(value) || typeof value.accountId !== 'string') return undefined;
  const { stored, unsaved } = value;
  return {
    accountId: value.accountId,
    stored: isRecord(stored) && isRecord(stored.entries) && isRecord(stored.extra) ? stored as unknown as StoredSharedTags : null,
    ...(unsaved === true ? { unsaved } : {}),
    pending: Array.isArray(value.pending) ? value.pending.filter((change) => isRecord(change) && typeof change.id === 'string') as unknown as SharedTagChange[] : [],
  };
}

export const readOwnTags = (): Record<string, OwnTagsRecord> => readStoredRecord(OWN_TAGS_KEY, readRecord);

/** Keeps a login's record; one with nothing in it goes. */
export function writeOwnTags(loginId: string, record: OwnTagsRecord | null): void {
  const all = readOwnTags();
  if (record && (record.stored || record.pending.length > 0)) all[loginId] = record;
  else if (loginId in all) delete all[loginId];
  else return;
  writeStoredRecord(OWN_TAGS_KEY, all);
}

/**
 * Takes a login's record out. With `keepUnsent` what the server hasn't got
 * stays for the login's next sign-in, as with templates.
 */
export function forgetOwnTags(loginId: string, { keepUnsent = false } = {}): void {
  const record = readOwnTags()[loginId];
  if (!record) return;
  writeOwnTags(loginId, keepUnsent ? { ...record, stored: record.unsaved ? record.stored : null } : null);
}

/** Two copies of the storage value: per login the newer one, after the older one's unsent changes. */
export function joinOwnTags(older: string, newer: string): string {
  const [before, after] = [older, newer].map((value) => JSON.parse(value) as Record<string, OwnTagsRecord>);
  const all = { ...before };
  for (const [login, record] of Object.entries(after)) {
    const old = before[login];
    if (old?.accountId !== record.accountId) all[login] = record;
    else all[login] = { ...(record.stored ? record : old), pending: [...old.pending, ...record.pending] };
  }
  return JSON.stringify(all);
}
