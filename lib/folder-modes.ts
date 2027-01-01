import { readStoredRecord, writeStoredRecord } from "./stored-record";

/** The sections the folder pane can have, in the order its menu lists them. Several can be on at once. */
export const FOLDER_MODES = ["all", "unified", "unread", "favorites", "recent", "tags"] as const;
export type FolderMode = (typeof FOLDER_MODES)[number];

/** Bulwark's own arrangement: what the pane shows until somebody chooses. */
export const DEFAULT_FOLDER_MODES: readonly FolderMode[] = ["all", "unified", "favorites", "tags"];

export function isFolderModes(value: unknown): value is FolderMode[] | null {
  return value === null || (Array.isArray(value) && value.length > 0 && new Set(value).size === value.length
    && value.every((mode) => FOLDER_MODES.includes(mode)));
}

/** `modes` with one switched on or off, in the pane's order. The last one stays on. */
export function toggleFolderMode(modes: readonly FolderMode[], mode: FolderMode): FolderMode[] {
  const next = FOLDER_MODES.filter((m) => modes.includes(m) !== (m === mode));
  return next.length > 0 ? next : [...modes];
}

/** The folders opened last, per login, most recent first. Kept on this device only. */
const RECENT_KEY = "bulwark.foldersRecent.v1";
export const RECENT_FOLDERS = 15;

/** What names a folder of any login. */
export const recentFolderKey = (loginId: string, mailboxId: string): string => `${loginId}\n${mailboxId}`;

function readStore(): Record<string, string[]> {
  return readStoredRecord(RECENT_KEY, (keys) =>
    Array.isArray(keys) ? keys.filter((key): key is string => typeof key === "string").slice(0, RECENT_FOLDERS) : undefined);
}

export function readRecentFolders(): string[] {
  return readStore().opened ?? [];
}

export function noteOpenedFolder(loginId: string, mailboxId: string): string[] {
  const key = recentFolderKey(loginId, mailboxId);
  const opened = [key, ...readRecentFolders().filter((other) => other !== key)].slice(0, RECENT_FOLDERS);
  writeStoredRecord(RECENT_KEY, { opened });
  return opened;
}

/** Drops one login's entries from the recent-folders list when that login leaves. */
export function forgetRecentFolders(loginId: string): void {
  const prefix = `${loginId}\n`;
  const current = readRecentFolders();
  const kept = current.filter((key) => !key.startsWith(prefix));
  if (kept.length === current.length) return;
  writeStoredRecord(RECENT_KEY, kept.length > 0 ? { opened: kept } : {});
}
