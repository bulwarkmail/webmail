// Area l of the assistant's host APIs, host side (see README.md): lookups.
// api.email.query is the mail search with what api.email.search lacks: the
// total, read state, stars, tags, a recipient in any field, a whole shared
// account, folders to leave out and a count mode. It builds its filter the
// way the app's advanced search does and reads the page through the same
// list query.

import type { InstalledPlugin, Permission } from '../../plugin-types';
import type { Mailbox } from '../../jmap/types';
import type { IJMAPClient } from '../../jmap/client-interface';
import { NOT_MINE } from './not-mine';
import { MAX_MAIL_QUERY_EXCLUDED, MAX_MAIL_QUERY_RESULTS } from './l.types';
import type { AreaHostFeaturesL, MailQueryResult } from './l.types';
import { knownMailboxes } from '../host-api-mail';
import { readBoolean, readId, readInteger, readObject, readString, sessionClient, withinRate } from '../host-api-input';
import { DEFAULT_SEARCH_FILTERS, andFilters, buildJMAPFilter, textFilter } from '@/lib/jmap/search-utils';
import { emailSummary } from '@/lib/plugin-projection';

/** Method → permission, joined into PERM_PER_METHOD. */
export const PERMS: Readonly<Record<string, Permission | null>> = {
  'email.query': 'email:read',
};

/** Mail queries a plugin may make per minute (an assistant's answer makes a handful). */
export const MAX_MAIL_QUERIES_PER_MINUTE = 120;

const TEXT_FIELDS = ['text', 'from', 'to', 'recipient', 'subject', 'body'] as const;
const DATE_FIELDS = ['after', 'before'] as const;
const FLAG_FIELDS = ['hasAttachment', 'unread', 'flagged', 'oldestFirst', 'countOnly'] as const;
const QUERY_FIELDS = [...TEXT_FIELDS, ...DATE_FIELDS, ...FLAG_FIELDS, 'keyword', 'mailboxId', 'accountId', 'excludeMailboxIds', 'limit', 'position'] as const;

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
    hasAttachment: flag('hasAttachment'),
    isUnread: flag('unread'),
    isStarred: flag('flagged'),
  });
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

/** Runs a method of this area; NOT_MINE for any other. */
export async function dispatch(plugin: InstalledPlugin, method: string, args: unknown[]): Promise<unknown> {
  switch (method) {
    case 'email.query': return doEmailQuery(plugin, args[0]);
    default: return NOT_MINE;
  }
}

/** This area's flags in api.host.features, right now. */
export function features(): AreaHostFeaturesL {
  return { mailQuery: true };
}
