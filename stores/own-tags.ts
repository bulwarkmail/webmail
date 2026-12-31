/**
 * The tags of each login's own account, wherever they are kept: in the
 * account itself (its Inbox's metadata, stores/shared-tags-store.ts), or in
 * this browser's list (`emailKeywords`) as long as the account keeps none.
 * Everything that shows or changes a person's own tags goes through here.
 *
 * - The account's copy counts as soon as there is one, and the two lists are
 *   never mirrored. What this browser's list still holds is for accounts
 *   without a copy, and for an older version of the app.
 * - The first change in an account without a copy writes the whole list the
 *   person sees as its copy.
 * - With settings sync each login has a browser list of its own, and only the
 *   active one's is here. Another login shows what everybody starts with, and
 *   its first change writes that tag alone. Without sync there is one list for
 *   all logins of this browser. An admin signed in as somebody else never gets
 *   their own list shown or written there.
 * - A list the person made in this browser moves into one account, once
 *   (stores/own-tags-sync.ts).
 * - With tags set by the admin nothing is read from the account and nothing
 *   is written. A change made before that is known waits, and shows meanwhile.
 */

import { MetadataTooLargeError } from '@/lib/jmap/bulwark-metadata';
import { IS_LITE } from '@/lib/lite';
import { mailServerKey } from '@/lib/offline/state';
import {
  NO_OWN_TAGS,
  applySharedTagChanges,
  ownTagChanges,
  planSharedTagsSave,
  rebaseChanges,
  storedFromList,
  type SharedTagChange,
  type StoredSharedTags,
} from '@/lib/shared-tags';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { DEFAULT_KEYWORDS, type KeywordDefinition } from '@/stores/settings-keywords';
import { settingsSyncOffered, shownSettingsOwner } from '@/stores/settings-owner';
import { useSettingsStore } from '@/stores/settings-store';
import {
  changeOwnEntry,
  loadSharedTags,
  noteOwnTagsRefused,
  ownTagsKey,
  useSharedTagsStore,
  type SharedTagsClient,
  type SharedTagsEntry,
} from '@/stores/shared-tags-store';
import { tagPolicy, type TagPolicy } from '@/stores/tag-policy';

export const activeLogin = () => useAuthStore.getState().activeAccountId;
export const entryFor = (loginId: string) => useSharedTagsStore.getState().entries[ownTagsKey(loginId)];
const accountOf = (login: string) => useAccountStore.getState?.()?.accounts?.find((account) => account.id === login);
/** An admin is signed in to this login as somebody else. */
export const isImpersonated = (login: string): boolean => accountOf(login)?.impersonated === true;

// ─── Reading ──────────────────────────────────────────────────

/** Whether each login has a browser list of its own, kept with its settings on the server. Assumed until it is known. */
export const listsAreSynced = (): boolean =>
  !IS_LITE && settingsSyncOffered() !== false && !useSettingsStore.getState().settingsSyncDisabled;

/** Whether this browser's list is one of the login's. */
export function hasBrowserList(login: string | null | undefined): boolean {
  if (!login) return true;
  if (isImpersonated(login)) return false;
  if (!listsAreSynced()) return true;
  const shown = shownSettingsOwner();
  return login === activeLogin() && (!shown || shown === login);
}

/** What a login without a copy in its account shows. */
const listFor = (login: string | null | undefined, policy: TagPolicy, browserList: KeywordDefinition[]): KeywordDefinition[] =>
  (hasBrowserList(login) ? browserList : policy.adminTags ?? DEFAULT_KEYWORDS);

/** The copy of an account: on its server, or for a login without a list and without metadata only here. */
const copyOf = (entry: SharedTagsEntry | undefined): StoredSharedTags | null =>
  (entry && (entry.status !== 'unsupported' || entry.unsaved) ? entry.stored : null);

/** A login's own tags from what the stores hold. */
export function ownTagsFrom(login: string | null | undefined, policy: TagPolicy, entry: SharedTagsEntry | undefined, browserList: KeywordDefinition[]): KeywordDefinition[] {
  if (!policy.allowed) return policy.adminTags ?? listFor(login, policy, browserList);
  return entry && copyOf(entry) ? entry.tags : listFor(login, policy, browserList);
}

/** The own tags of a login (the active one when left out), in the person's order. */
export function ownTags(loginId?: string | null): KeywordDefinition[] {
  const login = loginId ?? activeLogin();
  return ownTagsFrom(login, tagPolicy(login), login ? entryFor(login) : undefined, useSettingsStore.getState().emailKeywords ?? []);
}

export function clientForLogin(loginId: string): SharedTagsClient | null {
  const auth = useAuthStore.getState();
  return (auth.getClientForAccount?.(loginId) as SharedTagsClient | undefined)
    ?? (loginId === auth.activeAccountId ? (auth.client as SharedTagsClient | null) : null);
}

type OwnClient = SharedTagsClient & { getAccountId?: () => string; getServerUrl?: () => string };

/** Reads a login's own tags from its account, once per sign-in, as soon as it is known that the organisation lets it. */
export function loadOwnTags(loginId: string): void {
  const client = clientForLogin(loginId) as OwnClient | null;
  const accountId = client?.getAccountId?.();
  if (!client || !accountId) return;
  const { allowed, settled } = tagPolicy(loginId);
  if (!allowed || !settled) return;
  const server = mailServerKey(client.getServerUrl?.() ?? accountOf(loginId)?.serverUrl ?? '');
  void loadSharedTags(ownTagsKey(loginId), accountId, client, { server });
}

// ─── Changing ─────────────────────────────────────────────────

/** Whether a login's tags go into its account. Also while it isn't connected: the change waits then. */
function keepsTags(login: string): boolean {
  const client = clientForLogin(login) as OwnClient | null;
  if (!client) return !!accountOf(login) || !!entryFor(login);
  if (typeof client.getAccountId !== 'function') return false;
  const accountId = client.getAccountId();
  return !accountId || client.advertisesBulwarkMetadata?.(accountId) === true;
}

export const nowInSeconds = () => Math.floor(Date.now() / 1000);

/**
 * Changes this browser's list for `login`, whose account keeps no tags. A tag
 * made there is marked as that login's: it never moves into another account.
 */
export function changeBrowserList(tags: KeywordDefinition[], login: string | null): void {
  const { emailKeywords, emailKeywordsMoved, setEmailKeywords } = useSettingsStore.getState();
  let moved = emailKeywordsMoved;
  const had = new Set(emailKeywords.map((tag) => tag.id.toLowerCase()));
  for (const tag of tags) {
    const id = tag.id.toLowerCase();
    if (login && !emailKeywords.includes(tag) && (!had.has(id) || moved[id] === true)) moved = { ...moved, [id]: login };
  }
  setEmailKeywords(tags, moved === emailKeywordsMoved ? undefined : moved);
}

/** The tags of this browser's list that may go into an account of `login`: not the ones made for another one. */
export function listForAccount(login: string, tags: KeywordDefinition[]): KeywordDefinition[] {
  const { emailKeywordsMoved } = useSettingsStore.getState();
  return tags.filter((tag) => {
    const mark = emailKeywordsMoved[tag.id.toLowerCase()];
    return typeof mark !== 'string' || mark === login;
  });
}

type TagsChange = (tags: KeywordDefinition[]) => KeywordDefinition[];

/**
 * What a change means for the account: null when the login's tags are in this
 * browser. Throws MetadataTooLargeError when the account has no room for it.
 */
function planChange(change: TagsChange, login: string | null): { changes: SharedTagChange[]; first?: { stored: StoredSharedTags; begun: boolean } } | null {
  if (!login) return null;
  const isInAccount = keepsTags(login);
  const hasList = hasBrowserList(login);
  // Without metadata the change goes into the browser's list, and where that isn't this login's it is kept beside it.
  if (!isInAccount && hasList) return null;
  loadOwnTags(login);
  const entry = entryFor(login);
  const pending = entry?.pending ?? [];
  const copy = entry ? copyOf(entry) : null;
  const before = ownTags(login);
  const after = change(before);
  if (after === before) return { changes: [] };
  if (copy) {
    const changes = ownTagChanges(applySharedTagChanges(copy, pending), after, nowInSeconds());
    planSharedTagsSave(copy, [...pending, ...changes]);
    return { changes };
  }
  const seen = storedFromList(before);
  // An admin in somebody else's account writes what that account shows: never a list of their own.
  const begun = !hasList && !isImpersonated(login);
  const stored = begun ? NO_OWN_TAGS : hasList ? storedFromList(listForAccount(login, before)) : seen;
  const changes = rebaseChanges(ownTagChanges(seen, after, nowInSeconds()), seen, stored);
  if (changes.length === 0) return { changes };
  try {
    planSharedTagsSave(stored, [...pending, ...changes]);
  } catch (error) {
    // A list that never fitted stays in this browser, and can be changed here.
    if (hasList && error instanceof MetadataTooLargeError) return null;
    throw error;
  }
  return { changes, first: { stored, begun } };
}

/** Whether a login's own tags can take the change; when not, the person is told. */
export function hasRoomForTags(change: TagsChange, loginId?: string | null): boolean {
  const login = loginId ?? activeLogin();
  try {
    planChange(change, login);
    return true;
  } catch (error) {
    if (!(error instanceof MetadataTooLargeError)) throw error;
    noteOwnTagsRefused(login!);
    return false;
  }
}

/**
 * Changes a login's own tags (the active one's when left out): `change` gets
 * the list and returns the new one. Shows at once; the account gets it as
 * soon as it can. False when nothing changed because there is no room
 * (onOwnTagsRefused tells the person) or the admin sets the tags.
 */
export function changeOwnTags(change: TagsChange, loginId?: string | null): boolean {
  const login = loginId ?? activeLogin();
  if (!tagPolicy(login).allowed || !hasRoomForTags(change, login)) return false;
  const plan = planChange(change, login);
  if (plan) {
    if (plan.changes.length > 0) changeOwnEntry(ownTagsKey(login!), plan.changes, plan.first);
    return true;
  }
  const { emailKeywords } = useSettingsStore.getState();
  const tags = change(emailKeywords);
  if (tags !== emailKeywords) changeBrowserList(tags, login);
  return true;
}

export const addOwnTag = (tag: KeywordDefinition, loginId?: string | null) =>
  changeOwnTags((tags) => (tags.some((known) => known.id === tag.id) ? tags : [...tags, tag]), loginId);

/** The list with `next` in the place of the tag `id`; a new id is another tag for the server. */
export const withTag = (id: string, next: Partial<KeywordDefinition>): TagsChange => (tags) =>
  (tags.some((tag) => tag.id === id) ? tags.map((tag) => (tag.id === id ? { ...tag, ...next } : tag)) : tags);

export const updateOwnTag = (id: string, next: Partial<KeywordDefinition>, loginId?: string | null) =>
  changeOwnTags(withTag(id, next), loginId);

export const removeOwnTag = (id: string, loginId?: string | null) =>
  changeOwnTags((tags) => tags.filter((tag) => tag.id !== id), loginId);
