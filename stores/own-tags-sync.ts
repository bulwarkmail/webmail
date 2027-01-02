/**
 * What happens around the own tags of a login (stores/own-tags.ts): this
 * browser's list moves into an account, once (`emailKeywordsMoved` notes which
 * tags did, and a tag deleted from the account doesn't come back that way from
 * any browser), plugins hear of changes, and a sign-out leaves nothing.
 */

import { getCachedConfig } from '@/hooks/use-config';
import { IS_LITE } from '@/lib/lite';
import { settingsHooks } from '@/lib/plugin-hooks';
import {
  applySharedTagChanges,
  listWithChanges,
  ownTagChanges,
  planSharedTagsSave,
  storedFromList,
  wasTagDeleted,
  type SharedTagChange,
  type StoredSharedTags,
} from '@/lib/shared-tags';
import { forgetOwnTags, readListUsers, readOwnTags, writeListUsers } from '@/lib/own-tags-storage';
import { onBeforeSignOut, onFullSignOut, onSignedOutElsewhere } from '@/lib/sign-out-cleanup';
import { useAccountStore } from '@/stores/account-store';
import { useAccountSubjects } from '@/lib/org/account-subjects';
import { useAuthStore } from '@/stores/auth-store';
import {
  activeLogin, changeBrowserList, changeOwnTags, clientForLogin, entryFor, hasBrowserList, isImpersonated, listForAccount, listsAreSynced, loadOwnTags, ownTags,
} from '@/stores/own-tags';
import { sameSettingValue } from '@/stores/policy-keywords';
import { usePolicyStore } from '@/stores/policy-store';
import { DEFAULT_KEYWORDS, type KeywordDefinition } from '@/stores/settings-keywords';
import { isSettingsLoadSettled, onSettingsLoadSettled, readSettingsOwner } from '@/stores/settings-owner';
import { builtInDefault } from '@/stores/settings-state';
import { useSettingsStore } from '@/stores/settings-store';
import {
  changeOwnEntry,
  dropUnsent,
  endBegun,
  flushOwnTags,
  forgetTagsOf,
  loginsWithUnsent,
  ownTagsKey,
  tellNoRoom,
  useSharedTagsStore,
  type SharedTagsEntry,
} from '@/stores/shared-tags-store';
import { tagPolicy } from '@/stores/tag-policy';

// ─── This browser's list moves into an account ────────────────

/**
 * The login this browser's list belongs to; undefined while that isn't
 * known. With settings sync each account has a list of its own, which is
 * here once its settings have loaded. Without it the list is of the account
 * the settings were synced with last, and of nobody here once that one has
 * signed out. Never synced, it is of the active one.
 */
function listOwner(): string | undefined {
  const active = activeLogin();
  if (!active || (!IS_LITE && !getCachedConfig())) return undefined;
  if (listsAreSynced()) return isSettingsLoadSettled(active) && hasBrowserList(active) ? active : undefined;
  const owner = readSettingsOwner();
  if (!owner) return active;
  return useAccountStore.getState().accounts.some((account) => account.id === owner) ? owner : undefined;
}

/** Whether the account's own server has answered since the sign-in. */
const wasRead = (entry: SharedTagsEntry | undefined): entry is SharedTagsEntry =>
  entry?.status === 'ready' && entry.loadedAt > 0 && entry.readFailedAt === null;

/** As many of the tags as fit behind the others. */
function thatFit(stored: StoredSharedTags, pending: SharedTagChange[], shown: KeywordDefinition[], tags: KeywordDefinition[]): SharedTagChange[] {
  for (let count = tags.length; count > 0; count--) {
    const changes = ownTagChanges(applySharedTagChanges(stored, pending), [...shown, ...tags.slice(0, count)], null);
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
function moveList(): void {
  const login = listOwner();
  if (!login || isImpersonated(login)) return;
  const { allowed, settled, adminTags } = tagPolicy(login);
  if (!allowed || !settled) return;
  loadOwnTags(login);
  const key = ownTagsKey(login);
  const entry = entryFor(login);
  const settings = useSettingsStore.getState();
  const list = settings.emailKeywords;
  if (entry?.status === 'unsupported') {
    // Changed while the login wasn't connected, or another one was active: its own list is here now.
    if (!entry.unsaved) return;
    const tags = listWithChanges(list, entry.pending);
    if (tags !== list) changeBrowserList(tags, login);
    dropUnsent(key);
    return;
  }
  const moved = settings.emailKeywordsMoved;
  // Nobody made these: the stock tags, or the admin's. An account that was started with one tag gets them all the same.
  const isMade = settings.explicitSettings.includes('emailKeywords') && !sameSettingValue(list, DEFAULT_KEYWORDS) && !sameSettingValue(list, adminTags);
  if (!isMade && !entry?.begun) return;
  const waiting = listForAccount(login, list).filter((tag) => moved[tag.id.toLowerCase()] !== true);
  if (!wasRead(entry)) return;
  if (waiting.length === 0) {
    endBegun(key);
    return;
  }

  if (!entry.stored) {
    // The list is in another account already. This one shows it until its first change.
    if (Object.values(moved).includes(true)) return;
    const stored = storedFromList(waiting);
    try {
      planSharedTagsSave(stored, []);
    } catch {
      // Too many for an account: they stay in this browser.
      return;
    }
    changeOwnEntry(key, [], { stored, begun: false });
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
    endBegun(key);
    return;
  }
  const changes = thatFit(entry.stored, entry.pending, entry.tags, missing);
  if (changes.length > 0) changeOwnEntry(key, changes);
  // The others stay in this browser, and move once there is room.
  else tellNoRoom(key, missing.map((tag) => `list:${tag.id.toLowerCase()}`));
}

/** Notes who still shows a list that has moved, while they are signed in: at a sign-out their own copies go first. */
function noteListUsers(): void {
  if (listsAreSynced() || !Object.values(useSettingsStore.getState().emailKeywordsMoved).includes(true)) return;
  const before = readListUsers();
  const users = new Set(before);
  const records = readOwnTags();
  for (const { id } of useAccountStore.getState().accounts) {
    const hasCopy = !!entryFor(id)?.stored || records[id]?.some((record) => record.stored);
    if (hasCopy || isImpersonated(id)) users.delete(id);
    else users.add(id);
  }
  if (users.size !== before.length || before.some((login) => !users.has(login))) writeListUsers([...users]);
}

export function moveBrowserList(): void {
  moveList();
  noteListUsers();
}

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

/** What waited for the organisation's word, a sign-in or the settings goes on. */
function goOn(): void {
  const active = activeLogin();
  if (active) loadOwnTags(active);
  for (const login of loginsWithUnsent()) {
    const { allowed, settled } = tagPolicy(login);
    if (settled && !allowed && clientForLogin(login)) {
      // Made before it was known that the organisation sets the tags.
      dropUnsent(ownTagsKey(login));
      continue;
    }
    loadOwnTags(login);
    void flushOwnTags(login);
  }
  moveBrowserList();
}

/** Everything that follows from other stores: the list that moves, the plugins, a sign-out. Called by OwnTagSync; the result ends it. */
export function startOwnTags(): () => void {
  tellPlugins();
  const stops = [
    useSettingsStore.subscribe(tellPlugins),
    usePolicyStore.subscribe(() => {
      tellPlugins();
      goOn();
    }),
    useAccountSubjects.subscribe(goOn),
    useAuthStore.subscribe((state, before) => {
      tellPlugins();
      if (state.connectedAccountsRevision !== before.connectedAccountsRevision || state.client !== before.client) goOn();
    }),
    useSharedTagsStore.subscribe((state, before) => {
      tellPlugins();
      // Each answer of the server can be the one the list waited for.
      const login = listOwner();
      const key = login ? ownTagsKey(login) : '';
      if (login && state.entries[key] !== before.entries[key]) queueMicrotask(moveBrowserList);
      else if (state.entries !== before.entries) queueMicrotask(noteListUsers);
    }),
    onSettingsLoadSettled(moveBrowserList),
  ];
  return () => { for (const stop of stops) stop(); };
}

onBeforeSignOut(async (accountId) => {
  await Promise.all((accountId === 'all' ? loginsWithUnsent() : [accountId]).map(flushOwnTags));
});

function forgetEveryone(): void {
  forgetTagsOf(null);
  forgetMovedList();
}

// Their copies in browser storage are gone already (lib/sign-out-cleanup.ts).
onFullSignOut(forgetEveryone);
if (typeof window !== 'undefined') {
  onSignedOutElsewhere(() => {
    forgetEveryone();
    // This tab can have written since the other one took them out.
    for (const login of Object.keys(readOwnTags())) forgetOwnTags(login, { keepUnsent: true });
  });
}

/** The next person at this browser starts without the names of a list that an account keeps now, unless another account shows it. */
function forgetMovedList(): void {
  const { emailKeywords, emailKeywordsMoved, explicitSettings, applyAdminPolicy } = useSettingsStore.getState();
  if (!explicitSettings.includes('emailKeywords') || emailKeywords.some((tag) => emailKeywordsMoved[tag.id.toLowerCase()] !== true)) return;
  if (readListUsers().length > 0) return;
  useSettingsStore.setState({
    emailKeywords: builtInDefault('emailKeywords') as KeywordDefinition[],
    emailKeywordsMoved: {},
    explicitSettings: explicitSettings.filter((key) => key !== 'emailKeywords'),
  });
  applyAdminPolicy();
}
