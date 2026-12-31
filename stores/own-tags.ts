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
 * - A list the person made in this browser moves into one account, once
 *   (stores/own-tags-sync.ts).
 * - With tags set by the admin nothing is read from the account and nothing
 *   is written.
 */

import { isRecord } from '@/lib/is-record';
import { MetadataTooLargeError } from '@/lib/jmap/bulwark-metadata';
import {
  applySharedTagChanges,
  ownDefinitions,
  ownTagChanges,
  planSharedTagsSave,
  storedFromList,
  type SharedTagChange,
  type StoredSharedTags,
} from '@/lib/shared-tags';
import { useAuthStore } from '@/stores/auth-store';
import { usePolicyStore } from '@/stores/policy-store';
import type { KeywordDefinition } from '@/stores/settings-keywords';
import { ownTagsAllowed, policyKeywordList } from '@/stores/policy-keywords';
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

type PolicyState = ReturnType<typeof usePolicyStore.getState>;

// ─── Reading ──────────────────────────────────────────────────

let adminTagsOf: { source: unknown; tags: KeywordDefinition[] | null } = { source: undefined, tags: null };

/** The admin's own list, read once per policy. */
export function adminTags(policy: PolicyState['policy']): KeywordDefinition[] | null {
  const source = isRecord(policy.defaults) ? policy.defaults.emailKeywords : undefined;
  if (adminTagsOf.source !== source) adminTagsOf = { source, tags: policyKeywordList(source) };
  return adminTagsOf.tags;
}

/** The copy an account keeps, when it has one and its server can hold it. */
const copyOf = (entry: SharedTagsEntry | undefined): StoredSharedTags | null =>
  (entry && entry.status !== 'unsupported' ? entry.stored : null);

/** A login's own tags from what the stores hold. */
export function ownTagsFrom(policy: PolicyState, entry: SharedTagsEntry | undefined, browserList: KeywordDefinition[]): KeywordDefinition[] {
  if (!ownTagsAllowed(policy)) return adminTags(policy.policy) ?? browserList;
  return entry && copyOf(entry) ? entry.tags : browserList;
}

export const activeLogin = () => useAuthStore.getState().activeAccountId;
export const entryFor = (loginId: string) => useSharedTagsStore.getState().entries[ownTagsKey(loginId)];

/** The own tags of a login (the active one when left out), in the person's order. */
export function ownTags(loginId?: string | null): KeywordDefinition[] {
  const login = loginId ?? activeLogin();
  return ownTagsFrom(usePolicyStore.getState(), login ? entryFor(login) : undefined, useSettingsStore.getState().emailKeywords ?? []);
}

export function clientForLogin(loginId: string): SharedTagsClient | null {
  const auth = useAuthStore.getState();
  return (auth.getClientForAccount?.(loginId) as SharedTagsClient | undefined)
    ?? (loginId === auth.activeAccountId ? (auth.client as SharedTagsClient | null) : null);
}

/** Reads a login's own tags from its account, once per sign-in. */
export function loadOwnTags(loginId: string): void {
  const client = clientForLogin(loginId) as (SharedTagsClient & { getAccountId?: () => string }) | null;
  const accountId = client?.getAccountId?.();
  if (!client || !accountId || !usePolicyStore.getState().loaded || !ownTagsAllowed()) return;
  void loadSharedTags(ownTagsKey(loginId), accountId, client);
}

// ─── Changing ─────────────────────────────────────────────────

/** Logins whose server turned their list down as too large, below our own limit: this browser goes on keeping it. */
export const noRoom = new Set<string>();

function keepsTags(loginId: string): boolean {
  if (noRoom.has(loginId)) return false;
  loadOwnTags(loginId);
  const entry = entryFor(loginId);
  if (!entry || entry.status === 'unsupported') return false;
  if (entry.stored) return true;
  const client = clientForLogin(loginId) as (SharedTagsClient & { getAccountId?: () => string }) | null;
  return client?.advertisesBulwarkMetadata?.(client.getAccountId?.()) === true;
}

export const nowInSeconds = () => Math.floor(Date.now() / 1000);

export function changeBrowserList(tags: KeywordDefinition[]): void {
  const { emailKeywords, emailKeywordsMoved, setEmailKeywords } = useSettingsStore.getState();
  // Once the list has moved into an account, what is made here is for one that keeps none, and stays.
  const moved = Object.keys(emailKeywordsMoved).length > 0 ? { ...emailKeywordsMoved } : null;
  if (moved) for (const tag of tags) if (!emailKeywords.includes(tag)) moved[tag.id.toLowerCase()] = false;
  setEmailKeywords(tags, moved ?? undefined);
}

type TagsChange = (tags: KeywordDefinition[]) => KeywordDefinition[];

/**
 * What a change means for the account: null when the login's tags are in this
 * browser. Throws MetadataTooLargeError when the account has no room for it.
 */
function planChange(change: TagsChange, login: string | null): { changes: SharedTagChange[]; first?: StoredSharedTags } | null {
  if (!login || !keepsTags(login)) return null;
  const entry = entryFor(login)!;
  const stored = entry.stored ?? storedFromList(ownTags(login));
  const shown = applySharedTagChanges(stored, entry.pending);
  const before = entry.stored ? entry.tags : ownDefinitions(shown);
  const after = change(before);
  const changes = after === before ? [] : ownTagChanges(shown, after, nowInSeconds());
  try {
    planSharedTagsSave(stored, [...entry.pending, ...changes]);
  } catch (error) {
    // A list that never fitted stays in this browser, and can be changed here.
    if (!entry.stored && error instanceof MetadataTooLargeError) return null;
    throw error;
  }
  return { changes, ...(entry.stored ? {} : { first: stored }) };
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
  if (!ownTagsAllowed() || !hasRoomForTags(change, loginId)) return false;
  const login = loginId ?? activeLogin();
  const plan = planChange(change, login);
  if (plan) {
    if (plan.changes.length > 0) changeOwnEntry(ownTagsKey(login!), plan.changes, plan.first);
    return true;
  }
  const { emailKeywords } = useSettingsStore.getState();
  const tags = change(emailKeywords);
  if (tags !== emailKeywords) changeBrowserList(tags);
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
