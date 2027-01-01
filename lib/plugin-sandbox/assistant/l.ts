// Area l of the assistant's host APIs, host side (see README.md): lookups.
// api.email.query is the mail search with what api.email.search lacks: the
// total, read state, stars, tags, a recipient in any field, a whole shared
// account, folders to leave out and a count mode. It builds its filter the
// way the app's advanced search does and reads the page through the same
// list query. api.email.getListView is the message list on screen: its
// folder, the search or filter in effect, its first rows and the ticked ones.

import type { InstalledPlugin } from '../../plugin-types';
import type { ApiMethods } from '../api-method';
import type { Mailbox } from '../../jmap/types';
import type { IJMAPClient } from '../../jmap/client-interface';
import { MAX_LIST_VIEW_ROWS, MAX_LIST_VIEW_SELECTION, MAX_MAIL_QUERY_EXCLUDED, MAX_MAIL_QUERY_RESULTS } from './l.types';
import type { AreaHostFeaturesL, MailListSearch, MailListView, MailQueryResult } from './l.types';
import { knownMailboxes } from '../host-api-mail';
import { readBoolean, readId, readInteger, readObject, readString, sessionClient, withinRate } from '../host-api-input';
import { DEFAULT_SEARCH_FILTERS, MAX_OLDER_THAN_BY_UNIT, OLDER_THAN_UNITS, andFilters, buildJMAPFilter, isFilterEmpty, textFilter, type OlderThanFilter, type OlderThanUnit } from '@/lib/jmap/search-utils';
import { getEffectiveTimeZone } from '@/lib/timezone';
import type { Email } from '../../jmap/types';
import { isAllFoldersSearchScope } from '@/lib/search-scope-folders';
import { frontMailView } from '@/stores/email/front-view';
import { hasOldRows } from '@/stores/email/list-requests';
import { resolveEmailBlobContext } from '@/stores/email/routing';
import { resolveSelectedEmails } from '@/stores/email/source-batches';
import { ownTags } from '@/stores/own-tags';
import { emailSummary } from '@/lib/plugin-projection';

/** Mail queries a plugin may make per minute (an assistant's answer makes a handful). */
export const MAX_MAIL_QUERIES_PER_MINUTE = 120;

const TEXT_FIELDS = ['text', 'from', 'to', 'recipient', 'subject', 'body'] as const;
const DATE_FIELDS = ['after', 'before'] as const;
const FLAG_FIELDS = ['hasAttachment', 'unread', 'flagged', 'oldestFirst', 'countOnly'] as const;
const QUERY_FIELDS = [...TEXT_FIELDS, ...DATE_FIELDS, 'olderThan', ...FLAG_FIELDS, 'keyword', 'mailboxId', 'accountId', 'excludeMailboxIds', 'limit', 'position'] as const;

/** A JMAP keyword: an atom without spaces, brackets or wildcards (RFC 8621 section 4.1.1). */
const KEYWORD_RE = /^[^\s(){\]%*"\\]{1,255}$/;

/** The id the server knows a folder by (shared folders carry a namespaced id in the app). */
const serverId = (mailbox: Mailbox): string => mailbox.originalId || mailbox.id;
/** The account a folder is in when that is not the signed-in one. */
const accountOf = (mailbox: Mailbox): string | undefined => (mailbox.isShared ? mailbox.accountId : undefined);

/**
 * Where a query looks: one folder, or every folder of an account (the
 * signed-in one, or a shared or team account this login shows) without the
 * ones to leave out.
 */
async function queryScope(
  client: IJMAPClient,
  method: string,
  opts: Record<string, unknown>,
): Promise<{ mailboxId?: string; accountId?: string; excluded: string[] }> {
  const mailboxes = await knownMailboxes(client);
  let accountId: string | undefined;
  if (opts.accountId !== undefined) {
    const named = readId(opts.accountId, method, 'accountId');
    if (named !== client.getAccountId()) {
      if (!mailboxes.some((m) => m.isShared && m.accountId === named)) throw new Error(`${method}: no account "${named}" among the user's mailboxes`);
      accountId = named;
    }
  }
  if (opts.mailboxId !== undefined) {
    const id = readId(opts.mailboxId, method, 'mailboxId');
    const mailbox = mailboxes.find((m) => m.id === id);
    if (!mailbox) throw new Error(`${method}: no mailbox with id "${id}"`);
    if (opts.accountId !== undefined && accountOf(mailbox) !== accountId) throw new Error(`${method}: the mailbox "${id}" is not in that account`);
    if (opts.excludeMailboxIds !== undefined) throw new Error(`${method}: excludeMailboxIds needs a search without mailboxId`);
    return { mailboxId: serverId(mailbox), accountId: accountOf(mailbox), excluded: [] };
  }
  const excluded: string[] = [];
  if (opts.excludeMailboxIds !== undefined) {
    const list = opts.excludeMailboxIds;
    if (!Array.isArray(list) || list.length > MAX_MAIL_QUERY_EXCLUDED) throw new Error(`${method}: excludeMailboxIds must be a list of at most ${MAX_MAIL_QUERY_EXCLUDED} mailbox ids`);
    list.forEach((entry, i) => {
      const id = readId(entry, method, `excludeMailboxIds[${i}]`);
      const mailbox = mailboxes.find((m) => m.id === id);
      if (!mailbox) throw new Error(`${method}: no mailbox with id "${id}"`);
      // A folder of another account can't be in this search anyway.
      if (accountOf(mailbox) === accountId) excluded.push(serverId(mailbox));
    });
  }
  return { accountId, excluded };
}

/**
 * Messages matching every given condition, newest first (or oldest first),
 * with how many match in all. `countOnly` answers the total alone: one
 * message is asked of the server and none reaches the plugin.
 */
export async function doEmailQuery(plugin: InstalledPlugin, options: unknown): Promise<MailQueryResult> {
  const method = 'email.query';
  const opts = readObject(options, method, 'query', QUERY_FIELDS, true);
  const text: Partial<Record<(typeof TEXT_FIELDS)[number], string>> = {};
  for (const key of TEXT_FIELDS) {
    if (opts[key] === undefined) continue;
    const value = readString(opts[key], method, key, 500).trim();
    if (value) text[key] = value;
  }
  const dates: Record<string, string>[] = [];
  for (const key of DATE_FIELDS) {
    if (opts[key] === undefined) continue;
    const value = readString(opts[key], method, key, 40).trim();
    const date = new Date(value);
    if (!value || Number.isNaN(date.getTime())) throw new Error(`${method}: ${key} must be a date like 2026-05-01 or a date-time`);
    dates.push({ [key]: date.toISOString() });
  }
  let olderThan: OlderThanFilter | null = null;
  if (opts.olderThan !== undefined) {
    if (dates.length > 0) throw new Error(`${method}: olderThan cannot be combined with after or before`);
    const raw = readObject(opts.olderThan, method, 'olderThan', ['value', 'unit']);
    const unit = readString(raw.unit, method, 'olderThan.unit', 16);
    if (!(OLDER_THAN_UNITS as readonly string[]).includes(unit)) {
      throw new Error(`${method}: olderThan.unit must be one of ${OLDER_THAN_UNITS.join(', ')}`);
    }
    const validUnit = unit as OlderThanUnit;
    const amount = readInteger(raw.value, method, 'olderThan.value', 1, MAX_OLDER_THAN_BY_UNIT[validUnit]);
    olderThan = { value: amount, unit: validUnit };
  }
  const flag = (key: (typeof FLAG_FIELDS)[number]): boolean | null => (opts[key] === undefined ? null : readBoolean(opts[key], method, key));
  const countOnly = flag('countOnly') === true;
  const limit = opts.limit === undefined ? 20 : readInteger(opts.limit, method, 'limit', 1, MAX_MAIL_QUERY_RESULTS);
  const position = opts.position === undefined ? 0 : readInteger(opts.position, method, 'position', 0, 1_000_000);
  let keyword: string | undefined;
  if (opts.keyword !== undefined) {
    keyword = readString(opts.keyword, method, 'keyword', 255);
    if (!KEYWORD_RE.test(keyword)) throw new Error(`${method}: keyword must be one JMAP keyword, like $flagged or $label:id`);
  }
  if (!withinRate(method, plugin.id, MAX_MAIL_QUERIES_PER_MINUTE)) throw new Error(`${method}: too many searches, try again in a minute`);
  const client = sessionClient(method);
  const scope = await queryScope(client, method, opts);

  // The conditions the advanced search has, built by its own builder.
  let filter = buildJMAPFilter(text.text ?? '', {
    ...DEFAULT_SEARCH_FILTERS,
    from: text.from ?? '',
    to: text.to ?? '',
    subject: text.subject ?? '',
    body: text.body ?? '',
    olderThan,
    hasAttachment: flag('hasAttachment'),
    isUnread: flag('unread'),
    isStarred: flag('flagged'),
  }, undefined, [], olderThan ? getEffectiveTimeZone() : undefined);
  // The ones it lacks: a recipient in any field, exact instants, a keyword, folders left out.
  if (text.recipient) {
    const inTo = textFilter(text.recipient, 'to');
    filter = andFilters(filter, { operator: 'OR', conditions: (['to', 'cc', 'bcc'] as const).map((field) => renamed(inTo, field)) });
  }
  for (const date of dates) filter = andFilters(filter, date);
  if (keyword) filter = andFilters(filter, { hasKeyword: keyword });
  if (scope.excluded.length) filter = andFilters(filter, { inMailboxOtherThan: scope.excluded });

  const order = flag('oldestFirst') === true ? [{ criterion: 'receivedAt' as const, direction: 'asc' as const }] : [];
  const extra = Object.keys(filter).length ? filter : undefined;
  const page = await client.getEmails(scope.mailboxId, scope.accountId, countOnly ? 1 : limit, countOnly ? 0 : position, undefined, false, extra, order);
  if (countOnly) return { emails: [], total: page.total, position: 0, hasMore: false };
  const accountId = scope.accountId ?? client.getAccountId();
  return {
    emails: page.emails.map((email) => emailSummary(email, accountId)),
    // A server that doesn't count answers 0 with a full page: never less than what is here.
    // An empty page past the end proves nothing.
    total: page.emails.length ? Math.max(page.total, position + page.emails.length) : page.total,
    position,
    hasMore: page.hasMore,
  };
}

/** A `to` text filter as the same filter on another address field. */
function renamed(filter: Record<string, unknown>, field: 'to' | 'cc' | 'bcc'): Record<string, unknown> {
  if (Array.isArray(filter.conditions)) {
    return { operator: filter.operator, conditions: (filter.conditions as Record<string, unknown>[]).map((c) => renamed(c, field)) };
  }
  return { [field]: filter.to };
}

/** List views a plugin may read per minute. */
export const MAX_LIST_VIEWS_PER_MINUTE = 60;

/**
 * The message list on screen: where it is (a folder, a search, a tag, the
 * unified inbox), the search or filter in effect, its first rows in the
 * user's order and the ticked rows. Read from what the app has loaded: no
 * request to the server. Rows of another connected login are left out, as
 * in the reader panel's listSelection.
 */
export function doEmailGetListView(plugin: InstalledPlugin): MailListView {
  const method = 'email.getListView';
  if (!withinRate(method, plugin.id, MAX_LIST_VIEWS_PER_MINUTE)) throw new Error(`${method}: too many reads, try again in a minute`);
  const client = sessionClient(method);
  const shown = frontMailView().getState();
  // Not the rows of the folder before, still there while this one loads.
  const state = hasOldRows(shown) ? { ...shown, emails: [], totalEmails: 0, hasMoreEmails: false } : shown;
  const own = client.getAccountId();
  const summaries = (emails: Email[], max: number) => {
    const out = [];
    for (const email of emails) {
      if (out.length >= max) break;
      const owner = resolveEmailBlobContext(frontMailView().getState, email, client);
      if (owner.client !== client) continue;
      out.push(emailSummary(email, owner.accountId ?? email.sourceAccountId ?? own));
    }
    return out;
  };
  const f = state.searchFilters;
  const searching = !!state.searchQuery.trim() || !isFilterEmpty(f);
  const search: MailListSearch | null = searching ? {
    ...(state.searchQuery.trim() ? { text: state.searchQuery.trim() } : {}),
    ...(f.from ? { from: f.from } : {}),
    ...(f.to ? { to: f.to } : {}),
    ...(f.subject ? { subject: f.subject } : {}),
    ...(f.body ? { body: f.body } : {}),
    ...(f.dateAfter ? { after: f.dateAfter } : {}),
    ...(f.dateBefore ? { before: f.dateBefore } : {}),
    ...(f.olderThan ? { olderThan: { value: f.olderThan.value, unit: f.olderThan.unit } } : {}),
    ...(f.isUnread !== null ? { unread: f.isUnread } : {}),
    ...(f.isStarred !== null ? { starred: f.isStarred } : {}),
    ...(f.hasAttachment !== null ? { hasAttachment: f.hasAttachment } : {}),
    ...(f.untagged ? { untagged: true } : {}),
    ...(f.pluginFilter ? { plugin: f.pluginFilter.label } : {}),
    allFolders: !state.isUnifiedView && isAllFoldersSearchScope(state.searchMailboxId),
  } : null;
  const tagId = state.selectedKeyword;
  const view: MailListView['view'] = state.isUnifiedView ? 'unified' : tagId ? 'tag' : search ? 'search' : 'folder';
  const mailbox = view === 'unified' || view === 'tag' ? undefined : state.mailboxes.find((m) => m.id === state.selectedMailbox);
  return {
    view,
    folder: mailbox ? { id: mailbox.id, name: mailbox.name, role: mailbox.role ?? null, ...(accountOf(mailbox) ? { accountId: accountOf(mailbox) } : {}) } : null,
    ...(tagId ? { tag: { id: tagId, label: ownTags().find((k) => k.id === tagId)?.label ?? tagId } } : {}),
    search,
    total: Math.max(state.totalEmails || 0, state.emails.length),
    hasMore: state.hasMoreEmails === true,
    rows: summaries(state.emails, MAX_LIST_VIEW_ROWS),
    selection: summaries(resolveSelectedEmails(state), MAX_LIST_VIEW_SELECTION),
    selectedTotal: state.selectedEmailKeys.size,
    openEmailId: state.selectedEmail?.id ?? null,
    ownAccountId: own,
  };
}

/** This area's methods, joined into the host's method list. */
export const METHODS: ApiMethods = {
  'email.query': { permission: 'email:read', run: (plugin, args) => doEmailQuery(plugin, args[0]) },
  'email.getListView': { permission: 'email:read', run: (plugin) => doEmailGetListView(plugin) },
};

/** This area's flags in api.host.features, right now. */
export function features(): AreaHostFeaturesL {
  return { mailQuery: true, listView: true };
}
