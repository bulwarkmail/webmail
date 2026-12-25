// Keywords: the ones on a message (jmap.* and email.*), the user's tag
// definitions (keywords.*), and the counts and discovery that read mail
// metadata.

import type { InstalledPlugin } from '../plugin-types';
import { WRITE_RATES, type ApiMethods } from './api-method';
import type { IJMAPClient } from '../jmap/client-interface';
import type { Email } from '../jmap/types';
import { frontMailView } from '@/stores/email/front-view';
import { resolveEmailBlobContext } from '@/stores/email/routing';
import {
  KEYWORD_PALETTE,
  type KeywordDefinition,
  type KeywordVisibility,
} from '@/stores/settings-keywords';
import { emailKeywordsChosenPatch } from '@/stores/settings-policy';
import { useSettingsStore } from '@/stores/settings-store';
import { keywordPointer } from '../jmap/patch-pointer';
import { DEFAULT_KEYWORD_SCAN_LIMIT } from '../jmap/email-list';
import { isServerSetKeyword } from '../jmap/server-keywords';
import { suggestKeywordColor } from '../keyword-discovery';
import { isValidKeywordDefinitionId, MAX_KEYWORD_LABEL_LENGTH } from '../keyword-nesting';
import { emailKeyFor } from '../thread-utils';
import { isPlainRecord, requireClient } from './host-api-input';

// ─── Email keyword mutations ──────────────────────────────────

// Syntactic JMAP keyword check (RFC 5788 charset, conservative). Semantics
// (reserved keywords for category tabs) are enforced by the tabs store.
const PLUGIN_KEYWORD_RE = /^[a-z0-9$][a-z0-9$_.:-]{0,127}$/i;

function assertPluginKeyword(keyword: unknown): string {
  if (typeof keyword !== 'string' || !PLUGIN_KEYWORD_RE.test(keyword)) {
    throw new Error(`Invalid JMAP keyword "${String(keyword)}"`);
  }
  // Stalwart 1.0 derives hasAttachment from these; adding or removing one
  // would misreport the message.
  if (isServerSetKeyword(keyword)) {
    throw new Error(`JMAP keyword "${keyword}" is set by the server`);
  }
  return keyword;
}

/**
 * Keywords that change what the app and the server do with a message, not
 * just how it is labelled: a draft opens in the composer, $junk and
 * $notjunk train the spam filter, $phishing hides the content. Every method
 * that changes a message's keywords leaves them to the app's own actions.
 */
const PROTECTED_KEYWORDS = new Set(['$draft', '$junk', '$notjunk', '$phishing']);

function assertMailKeyword(keyword: unknown): string {
  const checked = assertPluginKeyword(keyword);
  if (PROTECTED_KEYWORDS.has(checked.toLowerCase())) {
    throw new Error(`JMAP keyword "${checked}" can't be changed by a plugin`);
  }
  return checked;
}

function assertPluginKeywords(value: unknown): Record<string, true> {
  if (!isPlainRecord(value)) {
    throw new Error('jmap.setKeywords: keywords must be an object');
  }
  const entries = Object.entries(value);
  if (entries.length > MAX_PLUGIN_KEYWORD_DEFINITIONS) {
    throw new Error(`jmap.setKeywords: at most ${MAX_PLUGIN_KEYWORD_DEFINITIONS} keywords are allowed`);
  }
  const keywords: Record<string, true> = {};
  for (const [keyword, enabled] of entries) {
    assertPluginKeyword(keyword);
    if (enabled !== true) {
      throw new Error(`jmap.setKeywords: keyword "${keyword}" must be true; omit it to remove it`);
    }
    keywords[keyword] = true;
  }
  return keywords;
}

/**
 * A message's whole keyword map as a plugin may leave it. The protected
 * marks stay as they are on the message, whether the plugin's map names them
 * or not; one the message doesn't have can't be added this way either. The
 * server's own attachment marks stay too: `hasAttachment` comes from them.
 */
async function withProtectedKeywords(client: IJMAPClient, emailId: string, keywords: Record<string, true>, accountId: string | undefined): Promise<Record<string, true>> {
  const [email] = await client.getEmailFields([emailId], ['keywords'], accountId);
  if (!email) throw new Error('jmap.setKeywords: message not found');
  const current = (email.keywords ?? {}) as Record<string, boolean>;
  const kept = Object.keys(current).filter((keyword) => current[keyword] && (PROTECTED_KEYWORDS.has(keyword.toLowerCase()) || isServerSetKeyword(keyword)));
  const present = new Set(kept.map((keyword) => keyword.toLowerCase()));
  const own = Object.keys(keywords).filter((keyword) => !present.has(keyword.toLowerCase()));
  return Object.fromEntries([...kept, ...own.map(assertMailKeyword)].map((keyword) => [keyword, true as const]));
}

function assertEmailId(value: unknown, method: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${method}: emailId is required`);
  }
  return value;
}

function assertOptionalAccountId(value: unknown, method: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${method}: accountId must be a non-empty string`);
  }
  return value;
}

/** Most keywords one email.updateKeywords call changes. */
export const MAX_PLUGIN_KEYWORD_CHANGES = 20;

/**
 * Set (true) and clear (false) several keywords of one message in one
 * Email/set, so a swap (one assignee for another) never leaves both or
 * neither. A message listed in the open view, or the open one, changes
 * through the list as the app's own actions do: the row shows the new
 * keywords at once and the keyword hooks run. Another message is changed on
 * the server only. `accountId` names the message's account (a click's
 * context carries it for team and shared mailboxes); without it the
 * signed-in account's.
 */
export async function doEmailUpdateKeywords(emailIdArg: unknown, changesArg: unknown, accountArg: unknown): Promise<boolean> {
  const method = 'email.updateKeywords';
  const emailId = assertEmailId(emailIdArg, method);
  if (!isPlainRecord(changesArg)) throw new Error(`${method}: changes must be an object of keyword: true | false`);
  const entries = Object.entries(changesArg);
  if (entries.length > MAX_PLUGIN_KEYWORD_CHANGES) throw new Error(`${method}: at most ${MAX_PLUGIN_KEYWORD_CHANGES} keywords at once`);
  const changes: Record<string, boolean> = {};
  for (const [keyword, value] of entries) {
    assertMailKeyword(keyword);
    if (typeof value !== 'boolean') throw new Error(`${method}: keyword "${keyword}" must be true (set) or false (clear)`);
    changes[keyword] = value;
  }
  const accountId = assertOptionalAccountId(accountArg, method);
  if (entries.length === 0) return true;
  const client = requireClient();
  const own = client.getAccountId();
  const wanted = accountId && accountId !== own ? accountId : undefined;
  const state = frontMailView().getState();
  const isTarget = (email: Email) => {
    if (email.id !== emailId) return false;
    const owner = resolveEmailBlobContext(frontMailView().getState, email, client);
    if (owner.client !== client) return false;
    return (owner.accountId && owner.accountId !== own ? owner.accountId : undefined) === wanted;
  };
  const row = [...state.emails, ...(state.selectedEmail ? [state.selectedEmail] : [])].find(isTarget);
  let done = true;
  if (row) {
    done = await state.patchEmailKeywords(client, emailId, changes, emailKeyFor(row));
  } else {
    const patch = Object.fromEntries(Object.entries(changes).map(([keyword, value]) => [keywordPointer(keyword), value ? true : null]));
    await client.batchUpdateKeywords([emailId], patch, wanted);
  }
  if (done) patchThreadCache(isTarget, changes);
  return done;
}

/**
 * The same change on the messages of expanded conversations
 * (threadEmailsCache), whose inner rows patchEmailKeywords doesn't touch.
 */
function patchThreadCache(isTarget: (email: Email) => boolean, changes: Record<string, boolean>): void {
  frontMailView().setState((state) => {
    let cache: Map<string, Email[]> | null = null;
    for (const [key, members] of state.threadEmailsCache) {
      if (!members.some(isTarget)) continue;
      cache ??= new Map(state.threadEmailsCache);
      cache.set(key, members.map((email) => {
        if (!isTarget(email)) return email;
        const keywords = { ...email.keywords };
        for (const [keyword, on] of Object.entries(changes)) {
          if (on) keywords[keyword] = true;
          else delete keywords[keyword];
        }
        return { ...email, keywords };
      }));
    }
    return cache ? { threadEmailsCache: cache } : {};
  });
}

// ─── Native keyword definitions ──────────────────────────────

const MAX_PLUGIN_KEYWORD_DEFINITIONS = 500;
const MAX_PLUGIN_KEYWORD_LABEL_LENGTH = MAX_KEYWORD_LABEL_LENGTH;
const VALID_VISIBILITIES = new Set<KeywordVisibility>(['show', 'hide', 'unread']);

type PluginKeywordDefinitionInput = Omit<KeywordDefinition, 'color'> & { color?: string };

/** The fields of a definition a plugin may set; keywords.update sends only the ones it changes. */
type PluginKeywordPatch = Pick<KeywordDefinition, 'id'> &
  Partial<Pick<KeywordDefinition, 'label' | 'color' | 'visibility'>>;

function assertKeywordFields(
  value: unknown,
  index: number,
  method: 'keywords.add' | 'keywords.update',
): PluginKeywordPatch {
  if (!isPlainRecord(value)) {
    throw new Error(`${method}: definitions[${index}] must be an object`);
  }

  const id = value.id;
  const label = value.label;
  const color = value.color;
  const visibility = value.visibility;

  if (typeof id !== 'string' || !isValidKeywordDefinitionId(id)) {
    throw new Error(`${method}: definitions[${index}].id is not a valid JMAP label id`);
  }
  // add needs a label; update leaves an omitted one as it is.
  if (
    (label !== undefined || method === 'keywords.add') &&
    (typeof label !== 'string' || label.trim().length === 0 ||
      label.length > MAX_PLUGIN_KEYWORD_LABEL_LENGTH)
  ) {
    throw new Error(
      `${method}: definitions[${index}].label must be 1-${MAX_PLUGIN_KEYWORD_LABEL_LENGTH} characters`,
    );
  }
  // Palette keys only. A tag the user coloured in settings may hold a custom
  // #rrggbb, which keywords.list passes on as stored.
  if (
    color !== undefined &&
    (typeof color !== 'string' || !Object.prototype.hasOwnProperty.call(KEYWORD_PALETTE, color))
  ) {
    throw new Error(`${method}: definitions[${index}].color is not in the keyword palette`);
  }
  if (visibility !== undefined && !VALID_VISIBILITIES.has(visibility as KeywordVisibility)) {
    throw new Error(`${method}: definitions[${index}].visibility is invalid`);
  }

  return {
    id,
    ...(typeof label === 'string' ? { label: label.trim() } : {}),
    ...(color === undefined ? {} : { color }),
    ...(visibility === undefined ? {} : { visibility: visibility as KeywordVisibility }),
  };
}

function assertKeywordDefinition(value: unknown, index: number): PluginKeywordDefinitionInput {
  const { label, ...rest } = assertKeywordFields(value, index, 'keywords.add');
  // assertKeywordFields requires the label for add.
  return { ...rest, label: label as string };
}

function assertKeywordPatch(value: unknown, index: number): PluginKeywordPatch {
  const patch = assertKeywordFields(value, index, 'keywords.update');
  if (patch.label === undefined && patch.color === undefined && patch.visibility === undefined) {
    throw new Error(`keywords.update: definitions[${index}] changes nothing; give a label, color or visibility`);
  }
  return patch;
}

function assertKeywordDefinitionArray(value: unknown): PluginKeywordDefinitionInput[] {
  if (!Array.isArray(value)) throw new Error('keywords.add: definitions must be an array');
  if (value.length > MAX_PLUGIN_KEYWORD_DEFINITIONS) {
    throw new Error(`keywords.add: at most ${MAX_PLUGIN_KEYWORD_DEFINITIONS} definitions may be added at once`);
  }
  return value.map(assertKeywordDefinition);
}

function assertKeywordPatchArray(value: unknown): PluginKeywordPatch[] {
  if (!Array.isArray(value)) throw new Error('keywords.update: definitions must be an array');
  if (value.length > MAX_PLUGIN_KEYWORD_DEFINITIONS) {
    throw new Error(`keywords.update: at most ${MAX_PLUGIN_KEYWORD_DEFINITIONS} definitions may be updated at once`);
  }
  return value.map(assertKeywordPatch);
}

function assertKeywordIdArray(value: unknown, method: string): string[] {
  if (
    !Array.isArray(value) || value.length > MAX_PLUGIN_KEYWORD_DEFINITIONS ||
    value.some((id) => typeof id !== 'string')
  ) {
    throw new Error(`${method}: ids must be an array of at most ${MAX_PLUGIN_KEYWORD_DEFINITIONS} strings`);
  }
  return value;
}

function doKeywordsList(): KeywordDefinition[] {
  return useSettingsStore.getState().emailKeywords.map((keyword) => ({ ...keyword }));
}

/** Whether keywords.update and keywords.remove may touch this definition: only the plugin's own. */
function isOwnKeyword(plugin: InstalledPlugin, keyword: KeywordDefinition): boolean {
  return keyword.addedBy === plugin.id;
}

function doKeywordsAdd(plugin: InstalledPlugin, value: unknown): { added: KeywordDefinition[]; skipped: string[] } {
  const definitions = assertKeywordDefinitionArray(value);
  const existing = useSettingsStore.getState().emailKeywords;
  const known = new Set(existing.map((keyword) => keyword.id.toLowerCase()));
  const takenColors = new Set(existing.map((keyword) => keyword.color));
  const added: KeywordDefinition[] = [];
  const skipped: string[] = [];

  for (const definition of definitions) {
    const foldedId = definition.id.toLowerCase();
    if (known.has(foldedId)) {
      skipped.push(definition.id);
      continue;
    }
    known.add(foldedId);
    const color = definition.color ?? suggestKeywordColor(definition.id, takenColors);
    takenColors.add(color);
    added.push({ ...definition, color, addedBy: plugin.id });
  }

  if (added.length > 0) {
    // One atomic append keeps concurrent plugin calls from partially
    // overwriting the list and triggers the normal persist/settings-sync path.
    // A plugin's tags make the list chosen, so no admin default wipes them.
    useSettingsStore.setState((state) => ({
      emailKeywords: [...state.emailKeywords, ...added],
      ...emailKeywordsChosenPatch(state),
    }));
  }

  return { added: added.map((keyword) => ({ ...keyword })), skipped };
}

function doKeywordsUpdate(plugin: InstalledPlugin, value: unknown): { updated: KeywordDefinition[]; skipped: string[] } {
  const patches = assertKeywordPatchArray(value);
  const byId = new Map(patches.map((patch) => [patch.id.toLowerCase(), patch]));
  let updated: KeywordDefinition[] = [];

  // Read and write in one functional update, as reorder does, so a concurrent
  // settings write is not overwritten by a list built from an older state.
  useSettingsStore.setState((state) => {
    updated = [];
    const emailKeywords = state.emailKeywords.map((keyword) => {
      const patch = isOwnKeyword(plugin, keyword) ? byId.get(keyword.id.toLowerCase()) : undefined;
      if (!patch) return keyword;
      // The id is what the messages carry, so it never changes here.
      const next = { ...keyword, ...patch, id: keyword.id };
      updated.push(next);
      return next;
    });
    return updated.length > 0 ? { emailKeywords, ...emailKeywordsChosenPatch(state) } : state;
  });

  const done = new Set(updated.map((keyword) => keyword.id.toLowerCase()));
  const skipped = patches.filter((patch) => !done.has(patch.id.toLowerCase())).map((patch) => patch.id);
  return { updated: updated.map((keyword) => ({ ...keyword })), skipped };
}

function doKeywordsRemove(plugin: InstalledPlugin, value: unknown): { removed: string[]; skipped: string[] } {
  const ids = assertKeywordIdArray(value, 'keywords.remove');
  const wanted = new Set(ids.map((id) => id.toLowerCase()));
  let removed: string[] = [];

  // Drops the definitions only, as Settings → Tags does; the keywords on
  // messages stay (jmap.setKeywords removes those, with email:write).
  useSettingsStore.setState((state) => {
    removed = [];
    const emailKeywords = state.emailKeywords.filter((keyword) => {
      const drop = isOwnKeyword(plugin, keyword) && wanted.has(keyword.id.toLowerCase());
      if (drop) removed.push(keyword.id);
      return !drop;
    });
    return removed.length > 0 ? { emailKeywords, ...emailKeywordsChosenPatch(state) } : state;
  });

  const done = new Set(removed.map((id) => id.toLowerCase()));
  return { removed, skipped: ids.filter((id) => !done.has(id.toLowerCase())) };
}

function doKeywordsReorder(value: unknown, rawOptions?: unknown): KeywordDefinition[] {
  if (!Array.isArray(value)) {
    throw new Error('keywords.reorder: ids must be an array');
  }
  if (value.some((id) => typeof id !== 'string')) {
    throw new Error('keywords.reorder: ids must contain only strings');
  }
  if (rawOptions !== undefined && !isPlainRecord(rawOptions)) {
    throw new Error('keywords.reorder: options must be an object');
  }
  const options = rawOptions as Record<string, unknown> | undefined;
  if (options && Object.keys(options).some((key) => key !== 'caseSensitive')) {
    throw new Error('keywords.reorder: options contains an unknown property');
  }
  if (options?.caseSensitive !== undefined && typeof options.caseSensitive !== 'boolean') {
    throw new Error('keywords.reorder: options.caseSensitive must be a boolean');
  }
  const caseSensitive = options?.caseSensitive === true;
  const normalizeId = (id: string) => caseSensitive ? id : id.toLowerCase();
  let result: KeywordDefinition[] = [];

  // Validate and reorder against the state being replaced. Keeping the read
  // inside the functional update prevents a concurrent settings write from
  // being overwritten by a reorder built from an older label list.
  useSettingsStore.setState((state) => {
    const existing = state.emailKeywords;
    if (value.length !== existing.length) {
      throw new Error('keywords.reorder: ids must contain every existing label exactly once');
    }

    const byId = new Map(existing.map((keyword) => [normalizeId(keyword.id), keyword]));
    if (byId.size !== existing.length) {
      throw new Error('keywords.reorder: existing label ids are not unique');
    }

    const seen = new Set<string>();
    const reordered: KeywordDefinition[] = [];
    for (const id of value as string[]) {
      const normalizedId = normalizeId(id);
      if (seen.has(normalizedId)) {
        throw new Error(`keywords.reorder: duplicate label id: ${id}`);
      }
      const keyword = byId.get(normalizedId);
      if (!keyword) {
        throw new Error(`keywords.reorder: unknown label id: ${id}`);
      }
      seen.add(normalizedId);
      reordered.push(keyword);
    }

    // Reuse the existing definitions verbatim so ordering cannot change a
    // label's name, colour, visibility, id casing, or any future metadata.
    result = reordered;
    return { emailKeywords: reordered, ...emailKeywordsChosenPatch(state) };
  });
  return result.map((keyword) => ({ ...keyword }));
}

function assertKeywordIds(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > MAX_PLUGIN_KEYWORD_DEFINITIONS) {
    throw new Error(`keywords.getCounts: ids must be an array of at most ${MAX_PLUGIN_KEYWORD_DEFINITIONS} strings`);
  }
  if (value.some((id) => typeof id !== 'string' || !isValidKeywordDefinitionId(id))) {
    throw new Error('keywords.getCounts: ids contains an invalid label id');
  }
  return value as string[];
}

function doKeywordsGetCounts(value?: unknown): Record<string, { total: number; unread: number }> {
  const ids = assertKeywordIds(value);
  const counts = frontMailView().getState().tagCounts;
  if (!ids) {
    return Object.fromEntries(
      Object.entries(counts).map(([id, count]) => [id, { ...count }]),
    );
  }

  const selected: Record<string, { total: number; unread: number }> = {};
  for (const id of ids) {
    const count = counts[id];
    if (count) selected[id] = { ...count };
  }
  return selected;
}

function keywordDiscoveryOptions(value: unknown, method: string): { limit: number } | undefined {
  if (value !== undefined && !isPlainRecord(value)) {
    throw new Error(`${method}: options must be an object`);
  }
  const rawLimit = value?.limit;
  if (
    rawLimit !== undefined &&
    (typeof rawLimit !== 'number' || !Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > DEFAULT_KEYWORD_SCAN_LIMIT)
  ) {
    throw new Error(`${method}: limit must be an integer from 1 to ${DEFAULT_KEYWORD_SCAN_LIMIT}`);
  }
  return rawLimit === undefined ? undefined : { limit: rawLimit };
}

async function doJmapGetKeywords(value?: unknown) {
  return requireClient().getKeywords(keywordDiscoveryOptions(value, 'jmap.getKeywords'));
}

async function doKeywordsDiscover(value?: unknown) {
  const scan = await requireClient().discoverKeywords(keywordDiscoveryOptions(value, 'keywords.discover'));
  // Stalwart 1.0 puts an attachment keyword on every message. Nobody applied
  // it, and the plugin keyword API refuses to set or remove it.
  return {
    ...scan,
    keywords: Object.fromEntries(Object.entries(scan.keywords).filter(([keyword]) => !isServerSetKeyword(keyword))),
  };
}

async function doKeywordsRefreshCounts(): Promise<Record<string, { total: number; unread: number }>> {
  await frontMailView().getState().fetchTagCounts(requireClient());
  return doKeywordsGetCounts();
}

export const KEYWORD_METHODS: ApiMethods = {
  // Narrow read-only JMAP facade. This intentionally does not expose an
  // arbitrary request primitive that could turn email:read into Email/set.
  'jmap.getKeywords': { permission: 'email:read', run: (_plugin, args) => doJmapGetKeywords(args[0]) },
  // Replace one message's complete keyword map. Kept separate from the raw
  // request surface so email:write authorizes exactly this mutation.
  'jmap.setKeywords': {
    permission: 'email:write',
    rate: WRITE_RATES.keywords,
    run: async (_plugin, args) => {
      const emailId = assertEmailId(args[0], 'jmap.setKeywords');
      const accountId = assertOptionalAccountId(args[2], 'jmap.setKeywords');
      const keywords = assertPluginKeywords(args[1]);
      const client = requireClient();
      await client.updateEmailKeywords(emailId, await withProtectedKeywords(client, emailId, keywords, accountId), accountId);
    },
  },
  'jmap.setKeyword': {
    permission: 'email:write',
    rate: WRITE_RATES.keywords,
    run: async (_plugin, args) => {
      const emailId = assertEmailId(args[0], 'jmap.setKeyword');
      const keyword = assertMailKeyword(args[1]);
      const accountId = assertOptionalAccountId(args[2], 'jmap.setKeyword');
      await requireClient().setKeyword(emailId, keyword, accountId);
    },
  },
  'jmap.removeKeyword': {
    permission: 'email:write',
    rate: WRITE_RATES.keywords,
    run: async (_plugin, args) => {
      const emailId = assertEmailId(args[0], 'jmap.removeKeyword');
      const keyword = assertMailKeyword(args[1]);
      const accountId = assertOptionalAccountId(args[2], 'jmap.removeKeyword');
      await requireClient().removeKeyword(emailId, keyword, accountId);
    },
  },
  'email.setKeyword': {
    permission: 'email:write',
    rate: WRITE_RATES.keywords,
    run: async (_plugin, args) => {
      const emailId = assertEmailId(args[0], 'email.setKeyword');
      const keyword = assertMailKeyword(args[1]);
      const accountId = assertOptionalAccountId(args[2], 'email.setKeyword');
      await requireClient().setKeyword(emailId, keyword, accountId);
    },
  },
  'email.removeKeyword': {
    permission: 'email:write',
    rate: WRITE_RATES.keywords,
    run: async (_plugin, args) => {
      const emailId = assertEmailId(args[0], 'email.removeKeyword');
      const keyword = assertMailKeyword(args[1]);
      const accountId = assertOptionalAccountId(args[2], 'email.removeKeyword');
      await requireClient().removeKeyword(emailId, keyword, accountId);
    },
  },
  'email.updateKeywords': { permission: 'email:write', rate: WRITE_RATES.keywords, run: (_plugin, args) => doEmailUpdateKeywords(args[0], args[1], args[2]) },
  // Native keyword definitions are a deliberately narrow settings API: a
  // plugin can read definitions, append missing ones, or reorder the complete
  // existing set, but cannot overwrite or remove user-managed tags.
  // Discovery/counts reveal mail metadata and therefore use email:read rather
  // than a settings permission.
  'keywords.list': { permission: 'settings:read', run: () => doKeywordsList() },
  'keywords.add': { permission: 'settings:write', rate: WRITE_RATES.tags, run: (plugin, args) => doKeywordsAdd(plugin, args[0]) },
  'keywords.update': { permission: 'settings:write', rate: WRITE_RATES.tags, run: (plugin, args) => doKeywordsUpdate(plugin, args[0]) },
  'keywords.remove': { permission: 'settings:write', rate: WRITE_RATES.tags, run: (plugin, args) => doKeywordsRemove(plugin, args[0]) },
  'keywords.reorder': { permission: 'settings:write', rate: WRITE_RATES.tags, run: (_plugin, args) => doKeywordsReorder(args[0], args[1]) },
  'keywords.discover': { permission: 'email:read', run: (_plugin, args) => doKeywordsDiscover(args[0]) },
  'keywords.getCounts': { permission: 'email:read', run: (_plugin, args) => doKeywordsGetCounts(args[0]) },
  'keywords.refreshCounts': { permission: 'email:read', run: () => doKeywordsRefreshCounts() },
};
