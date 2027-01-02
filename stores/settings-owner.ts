import { createListeners } from '@/lib/listeners';

// Which account the local settings mirror, and whose settings load from
// the server has finished in this page.

import { readText, writeText } from '@/lib/browser-storage';

// settings-storage is one store for the whole browser. This key names the
// account whose server copy it currently mirrors, so a different account
// signing in can tell the local settings are not its own (#1185). Unset in
// browsers that never synced, where the local settings are the user's own
// device settings and the first sign-in adopts them.
const SETTINGS_OWNER_KEY = 'settings-sync-owner';

/** What it found: the account's settings, none yet, or no answer. */
export type SettingsLoadOutcome = 'copy' | 'none' | 'failed';

// Accounts whose settings load from the server has finished (with or
// without a copy) since this page loaded.
const settledLoads = new Map<string, SettingsLoadOutcome>();

/** Whether this account's settings load has finished in this page. */
export function isSettingsLoadSettled(accountId: string): boolean {
  return settledLoads.has(accountId);
}

/** What this account's last settings load found; undefined while there was none. */
export function settingsLoadOutcome(accountId: string): SettingsLoadOutcome | undefined {
  return settledLoads.get(accountId);
}

const settledListeners = createListeners<[accountId: string]>();

/** Called whenever an account's settings load finishes (with or without a copy). */
export const onSettingsLoadSettled = settledListeners.subscribe;

/** The account whose server copy the local settings (and template list) mirror; null if none. */
export function readSettingsOwner(): string | null {
  return readText(SETTINGS_OWNER_KEY);
}

export function writeSettingsOwner(accountId: string | null): void {
  writeText(SETTINGS_OWNER_KEY, accountId || null);
}

// The account whose settings this tab has in memory. Another tab can write its
// own account's into the storage without this one taking them over. Undefined
// until settings sync starts: then the storage says it.
let shownOwner: string | null | undefined;
const shownOwnerListeners = createListeners<[]>();

export const shownSettingsOwner = (): string | null | undefined => shownOwner;

export const onShownSettingsOwnerChange = shownOwnerListeners.subscribe;

export function setShownSettingsOwner(accountId: string | null | undefined): void {
  shownOwner = accountId;
  shownOwnerListeners.notify();
}

// Whether this server offers settings sync; undefined until its config is here.
let syncOffered: boolean | undefined;

export const settingsSyncOffered = (): boolean | undefined => syncOffered;

export function noteSettingsSyncOffered(offered: boolean | undefined): void {
  syncOffered = offered;
}

/** The settings load of this account finished, with or without a copy. */
export function settleSettingsLoad(accountId: string, outcome: SettingsLoadOutcome): void {
  settledLoads.set(accountId, outcome);
  settledListeners.notify(accountId);
}
