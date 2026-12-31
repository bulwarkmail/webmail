/**
 * What happens around the own tags of a login (stores/own-tags.ts): this
 * browser's list moves into an account, once (`emailKeywordsMoved` notes which
 * tags did, and a tag deleted from the account doesn't come back that way from
 * any browser), plugins hear of changes, and a sign-out leaves nothing.
 */

import { getCachedConfig } from '@/hooks/use-config';
import { IS_LITE } from '@/lib/lite';
import { readOwnTags } from '@/lib/own-tags-storage';
import { settingsHooks } from '@/lib/plugin-hooks';
import {
  applySharedTagChanges,
  ownTagChanges,
  planSharedTagsSave,
  storedFromList,
  wasTagDeleted,
  type SharedTagChange,
  type StoredSharedTags,
} from '@/lib/shared-tags';
import { onBeforeSignOut, onFullSignOut } from '@/lib/sign-out-cleanup';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { activeLogin, adminTags, changeBrowserList, changeOwnTags, entryFor, loadOwnTags, noRoom, nowInSeconds, ownTags } from '@/stores/own-tags';
import { ownTagsAllowed, sameSettingValue } from '@/stores/policy-keywords';
import { usePolicyStore } from '@/stores/policy-store';
import { DEFAULT_KEYWORDS, type KeywordDefinition } from '@/stores/settings-keywords';
import { isSettingsLoadSettled, onSettingsLoadSettled, readSettingsOwner } from '@/stores/settings-owner';
import { builtInDefault } from '@/stores/settings-state';
import { useSettingsStore } from '@/stores/settings-store';
import { storageIsAnothers } from '@/stores/settings-sync';
import {
  changeOwnEntry,
  flushOwnTags,
  forgetTagsOf,
  noteOwnTagsRefused,
  onOwnTagsGivenUp,
  ownTagsKey,
  useSharedTagsStore,
  type SharedTagsEntry,
} from '@/stores/shared-tags-store';

// ─── This browser's list moves into an account ────────────────

/**
 * The login this browser's list belongs to; undefined while that isn't
 * known. With settings sync each account has a list of its own, which is
 * here once its settings have loaded. Without it the list is of the account
 * the settings were synced with last, else of the active one.
 */
function listOwner(): string | undefined {
  const active = activeLogin();
  const config = getCachedConfig();
  if (!active || (!IS_LITE && !config)) return undefined;
  const owner = readSettingsOwner();
  if (!IS_LITE && config?.settingsSyncEnabled === true && !useSettingsStore.getState().settingsSyncDisabled) {
    if (!isSettingsLoadSettled(active) || storageIsAnothers()) return undefined;
    return owner === null || owner === active ? active : undefined;
  }
  return owner && useAccountStore.getState().accounts.some((account) => account.id === owner) ? owner : active;
}

/** Whether the account's own server has answered since the sign-in. */
const wasRead = (entry: SharedTagsEntry | undefined): entry is SharedTagsEntry =>
  entry?.status === 'ready' && entry.loadedAt > 0 && entry.readFailedAt === null;

/** As many of the tags as fit behind the others. */
function thatFit(stored: StoredSharedTags, pending: SharedTagChange[], shown: KeywordDefinition[], tags: KeywordDefinition[]): SharedTagChange[] {
  for (let count = tags.length; count > 0; count--) {
    const changes = ownTagChanges(applySharedTagChanges(stored, pending), [...shown, ...tags.slice(0, count)], nowInSeconds());
    try {
      planSharedTagsSave(stored, [...pending, ...changes]);
      return changes;
    } catch {
      // One less.
    }
  }
  return [];
}

/**
 * Moves the tags a person made in this browser into the account the list
 * belongs to. An account without tags gets the list as it is; one that has
 * some gets the tags it doesn't know, and keeps its own names and colors.
 */
export function moveBrowserList(): void {
  const settings = useSettingsStore.getState();
  const policy = usePolicyStore.getState();
  const login = listOwner();
  if (!login || !policy.loaded || !ownTagsAllowed(policy) || !settings.explicitSettings.includes('emailKeywords')) return;
  if (noRoom.has(login) || useAccountStore.getState().getAccountById(login)?.impersonated) return;
  const list = settings.emailKeywords;
  const moved = settings.emailKeywordsMoved;
  const waiting = list.filter((tag) => !Object.hasOwn(moved, tag.id.toLowerCase()));
  // Nobody made these: the stock tags, or the admin's.
  if (waiting.length === 0 || sameSettingValue(list, DEFAULT_KEYWORDS) || sameSettingValue(list, adminTags(policy.policy))) return;
  loadOwnTags(login);
  const entry = entryFor(login);
  if (!wasRead(entry)) return;

  const key = ownTagsKey(login);
  if (!entry.stored) {
    // The list is in another account already. This one shows it until its first change.
    if (Object.keys(moved).length > 0) return;
    const stored = storedFromList(list);
    try {
      planSharedTagsSave(stored, []);
    } catch {
      // Too many for an account: they stay in this browser.
      return;
    }
    changeOwnEntry(key, [], stored);
    return;
  }
  const known = new Set(entry.tags.map((tag) => tag.id.toLowerCase()));
  const shown = applySharedTagChanges(entry.stored, entry.pending);
  const usable = new Set(Object.keys(storedFromList(waiting).entries));
  const missing = waiting.filter((tag) => usable.has(tag.id) && !known.has(tag.id.toLowerCase()) && !wasTagDeleted(shown, tag.id));
  if (missing.length === 0) {
    // All of them are on the server, or were deleted there.
    if (entry.unsaved || entry.pending.length > 0) return;
    const ids = waiting.map((tag) => [tag.id.toLowerCase(), true] as const);
    useSettingsStore.getState().updateSetting('emailKeywordsMoved', { ...moved, ...Object.fromEntries(ids) });
    return;
  }
  const changes = thatFit(entry.stored, entry.pending, entry.tags, missing);
  if (changes.length === 0) {
    // They stay in this browser, and move once there is room.
    if (!toldNoRoom.has(login)) noteOwnTagsRefused(login);
    toldNoRoom.add(login);
    return;
  }
  changeOwnEntry(key, changes);
}

const toldNoRoom = new Set<string>();

/** After a settings file was read in: the tags of its list the active account doesn't have come back, deleted ones too. */
export function restoreImportedTags(): void {
  const login = activeLogin();
  if (!login || !entryFor(login)?.stored) return;
  const { emailKeywords } = useSettingsStore.getState();
  changeOwnTags((tags) => {
    const known = new Set(tags.map((tag) => tag.id.toLowerCase()));
    const missing = emailKeywords.filter((tag) => !known.has(tag.id.toLowerCase()));
    return missing.length > 0 ? [...tags, ...missing] : tags;
  }, login);
}

// ─── What happens around them ─────────────────────────────────

let lastTold: { tags: KeywordDefinition[]; json: string } | null = null;

/** Tells plugins when the active login's tags became other ones, whoever changed them. */
function tellPlugins(): void {
  const tags = ownTags();
  if (tags === lastTold?.tags) return;
  const json = JSON.stringify(tags);
  const changed = lastTold !== null && json !== lastTold.json;
  lastTold = { tags, json };
  // The color goes out as stored: a palette key, or a custom #rrggbb picked in settings.
  if (changed) void settingsHooks.onKeywordChange.emit({ keywords: tags.map((tag) => ({ id: tag.id, name: tag.label, color: tag.color })) });
}

/** Everything that follows from other stores: the list that moves, the plugins, a sign-out. Called by OwnTagSync; the result ends it. */
export function startOwnTags(): () => void {
  tellPlugins();
  const stops = [
    useSettingsStore.subscribe(tellPlugins),
    usePolicyStore.subscribe(tellPlugins),
    useAuthStore.subscribe(tellPlugins),
    useSharedTagsStore.subscribe((state, before) => {
      tellPlugins();
      // Each answer of the server can be the one the list waited for.
      const login = listOwner();
      const key = login ? ownTagsKey(login) : '';
      if (login && state.entries[key] !== before.entries[key]) queueMicrotask(moveBrowserList);
    }),
    onSettingsLoadSettled(moveBrowserList),
    onOwnTagsGivenUp((login, tags) => {
      noRoom.add(login);
      if (login === activeLogin()) changeBrowserList(tags);
    }),
  ];
  return () => { for (const stop of stops) stop(); };
}

onBeforeSignOut(async (accountId) => {
  await Promise.all((accountId === 'all' ? Object.keys(readOwnTags()) : [accountId]).map(flushOwnTags));
});

onFullSignOut(() => {
  // Their copies in browser storage are gone already (lib/sign-out-cleanup.ts).
  forgetTagsOf(null);
  forgetMovedList();
});

/** The next person at this browser starts without the names of a list that an account keeps now. */
function forgetMovedList(): void {
  const { emailKeywords, emailKeywordsMoved, explicitSettings, applyAdminPolicy } = useSettingsStore.getState();
  if (!explicitSettings.includes('emailKeywords') || emailKeywords.some((tag) => emailKeywordsMoved[tag.id.toLowerCase()] !== true)) return;
  useSettingsStore.setState({
    emailKeywords: builtInDefault('emailKeywords') as KeywordDefinition[],
    emailKeywordsMoved: {},
    explicitSettings: explicitSettings.filter((key) => key !== 'emailKeywords'),
  });
  applyAdminPolicy();
}
