import { trashChildren, trashIds } from '@/lib/folder-trash';
import { KEYWORD_FLAGGED, KEYWORD_SEEN } from "@/lib/jmap/patch-pointer";
import { customViewName, isCustomView } from "@/lib/jmap/types";
import type { Email, Mailbox, UnifiedMailboxRole, CrossView } from '@/lib/jmap/types';
import { CROSS_EXCLUDED_ROLES } from '@/lib/jmap/types';
import type { IJMAPClient, SearchEmailsResult, SearchRequestOptions } from '@/lib/jmap/client-interface';
import type { DeferredSnippetBatch } from '@/lib/search-snippet';
import { andFilters, textConditions, textFilter } from '@/lib/jmap/search-utils';
import { NOTE_KEYWORD } from '@/lib/team-mailboxes/hidden-folders';
import { compareEmails, type SortLevel } from '@/lib/message-list-order';
import { errorMessage } from '@/lib/error-message';
import type { CustomFolder } from '@/lib/custom-unified';

export interface UnifiedAccountClient {
  // Display reference (avatar color / label). For personal entries this is the
  // AccountEntry.id; for shared entries it is the JMAP owner id (see Email.accountId).
  accountId: string;
  accountLabel: string;
  client: IJMAPClient;
  mailboxes: Mailbox[];
  // AccountEntry.id of the logged-in client this entry uses (`getClientForAccount`
  // key). Stamped onto each email as `sourceClientAccountId` so single-email and
  // batch actions can resolve the reaching client without scanning capabilities.
  clientAccountId: string;
  // JMAP account id of the data this entry reads (personal: the client's primary;
  // shared: the owner id). Stamped onto each email as `sourceAccountId` and passed
  // as the JMAP `accountId` for owner-scoped routing + mailbox-id namespacing.
  jmapAccountId: string;
  // When true, this entry represents a group/shared account owned by
  // `accountId` but accessed through someone else's `client`. JMAP requests
  // must use the mailbox's `originalId` and explicitly target this accountId
  // so the server routes to the owner's data.
  isShared?: boolean;
  // Store-side mailbox ids that make up THIS account's contribution to the
  // cross views (All mail / Unread / Starred). It is intentionally per-account,
  // not a global list: mailbox ids are account-scoped, so an id from one account
  // is meaningless in another. The effective folder set of a cross view is the
  // UNION across every account's entry (one UnifiedAccountClient per account),
  // i.e. the sum of the respective per-account selections.
  //
  // For personal accounts this is the user's folder selection
  // (`allMailFolderIds[accountId]`); shared/group accounts are not individually
  // configurable and leave this undefined. When undefined, getCrossIncludedMailboxes
  // falls back to the role-exclusion default (inbox + custom folders).
  crossIncludedMailboxIds?: string[];
  customFolders?: CustomFolder[];
  // Set when the login's folder list could not be read: `mailboxes` is empty
  // then, and a fan-out reports the account in its `errors`.
  loadError?: string;
}

export interface UnifiedFetchResult {
  emails: Email[];
  total: number;
  hasMore: boolean;
  errors: Map<string, string>; // accountKey -> error message
  /** Deferred search snippets per account (see SearchRequestOptions.deferSnippets). */
  snippets?: Promise<DeferredSnippetBatch[]>;
}

export interface UnifiedMailboxCounts {
  role: UnifiedMailboxRole;
  unreadEmails: number;
  totalEmails: number;
}

const ALL_UNIFIED_ROLES: UnifiedMailboxRole[] = [
  'inbox', 'sent', 'drafts', 'trash', 'archive', 'junk',
];

/**
 * Resolves the display name of the folder an email lives in, for the aggregate
 * "All …" views. Matches the email's mailbox membership against the account's
 * mailbox list (originalId for shared/namespaced mailboxes). Returns the first
 * match, or undefined if none of the account's known folders contain it.
 */
export function resolveSourceFolderName(email: Email, mailboxes: Mailbox[]): string | undefined {
  return sourceMailboxOf(email, mailboxes)?.name;
}

/**
 * The role of that folder, so the list can name it the way the sidebar does
 * (localizeMailboxName): "Sent", not the server's "Sent Items".
 */
export function resolveSourceFolderRole(email: Email, mailboxes: Mailbox[]): string | undefined {
  return sourceMailboxOf(email, mailboxes)?.role ?? undefined;
}

function sourceMailboxOf(email: Email, mailboxes: Mailbox[]): Mailbox | undefined {
  for (const m of mailboxes) {
    // All fetch paths now namespace shared emails' mailboxIds to the store id
    // (`${ownerId}:${origId}`), so matching `m.id` works for own and shared
    // alike. The `originalId` check stays as a defensive fallback for any email
    // that still carries a bare owner id. (#281 V3)
    if (email.mailboxIds?.[m.id]) return m;
    if (m.originalId && email.mailboxIds?.[m.originalId]) return m;
  }
  return undefined;
}

/**
 * Finds the first mailbox matching the given role.
 */
export function findMailboxByRole(
  mailboxes: Mailbox[],
  role: UnifiedMailboxRole,
): Mailbox | undefined {
  return mailboxes.find((m) => m.role === role);
}

/** The ids of the folders a unified role's row counts, one per account that has one. */
export function unifiedRoleMailboxIds(
  accounts: readonly Pick<UnifiedAccountClient, 'mailboxes'>[],
  role: UnifiedMailboxRole,
): string[] {
  return accounts.flatMap((account) => findMailboxByRole(account.mailboxes, role)?.id ?? []);
}

/**
 * The folders "Empty trash (all accounts)" empties for `role`: each of the
 * user's own logins' folder, and a group or delegated account's folder when
 * the user may delete from it (mayRemoveItems). A shared folder in a login's
 * own list is left to that account's own entry. `kept` are the shared
 * accounts with such a folder that the user may not delete from. (#1738)
 */
export function unifiedEmptyTargets(
  accounts: UnifiedAccountClient[],
  role: UnifiedMailboxRole,
): { targets: { account: UnifiedAccountClient; mailbox: Mailbox }[]; kept: UnifiedAccountClient[] } {
  const targets: { account: UnifiedAccountClient; mailbox: Mailbox }[] = [];
  const kept: UnifiedAccountClient[] = [];
  for (const account of accounts) {
    const mailbox = account.isShared
      ? findMailboxByRole(account.mailboxes, role)
      : account.mailboxes.find((m) => m.role === role && !m.isShared);
    if (!mailbox) continue;
    if (account.isShared && mailbox.myRights?.mayRemoveItems !== true) kept.push(account);
    else targets.push({ account, mailbox });
  }
  return { targets, kept };
}

/**
 * What the "Empty trash (all accounts)" dialog says: how many messages go,
 * and which shared accounts it empties and which it keeps.
 */
export function unifiedEmptySummary(
  accounts: UnifiedAccountClient[],
  role: UnifiedMailboxRole,
): { count: number; folders?: number; shared: string[]; kept: string[] } {
  const { targets, kept } = unifiedEmptyTargets(accounts, role);
  const children = targets.flatMap(({ account, mailbox }) => trashChildren(mailbox, account.mailboxes));
  return {
    ...(children.length && { folders: children.length }),
    count: [...children, ...targets.map(t => t.mailbox)].reduce((sum, m) => sum + (m.totalEmails ?? 0), 0),
    shared: targets.filter(({ account }) => account.isShared).map(({ account }) => account.accountLabel),
    kept: kept.map((account) => account.accountLabel),
  };
}

/**
 * The id the owning account's server knows a folder by: shared folders carry
 * a namespaced store id (`accountId:id`) and the server's own as `originalId`.
 */
export function jmapIdOf(mailbox: Pick<Mailbox, 'id' | 'originalId'>): string {
  return mailbox.originalId || mailbox.id;
}

/** The id a JMAP request names this entry's mailbox by (the owner's raw id for shared entries). */
export function jmapMailboxIdOf(account: UnifiedAccountClient, mailbox: Mailbox): string {
  return account.isShared ? jmapIdOf(mailbox) : mailbox.id;
}

/**
 * A query without a folder (search, tag views, "All mail" search, global
 * search) for this account: `filter` AND never a team note
 * (lib/team-mailboxes/hidden-folders.ts), AND not in Trash or Junk when
 * asked (the search panel's default scope). The notes are always left out:
 * their folder is never listed, so nothing a user picks can include it.
 * One `inMailboxOtherThan` carries both the hidden folders and Trash/Junk.
 */
export function withFolderlessExclusion(
  filter: Record<string, unknown>,
  account: UnifiedAccountClient,
  excludeTrashAndJunk: boolean,
): Record<string, unknown> {
  const out = andFilters(filter, { notKeyword: NOTE_KEYWORD });
  const ids = [
    ...account.client.hiddenMailboxIds(account.jmapAccountId),
    ...(excludeTrashAndJunk ? trashAndJunkIds(account) : []),
  ];
  return ids.length > 0 ? andFilters(out, { inMailboxOtherThan: ids }) : out;
}

/** The JMAP ids of an account's Trash and Junk folders (those it has). */
export function trashAndJunkIds(account: UnifiedAccountClient): string[] {
  return (['trash', 'junk'] as const)
    .map((role) => findMailboxByRole(account.mailboxes, role))
    .filter((mailbox): mailbox is Mailbox => Boolean(mailbox))
    .flatMap(m => [m, ...trashChildren(m, account.mailboxes)])
    .map((mailbox) => jmapMailboxIdOf(account, mailbox));
}

/**
 * Where each account's next page starts. The merged list interleaves the
 * accounts, so its length is no single account's position: passing it made
 * every account skip the rows between its own count and the merged length.
 * A map gives each account the number of its rows already shown (see
 * positionsByAccount), by accountKey; a plain number still means the same
 * for all.
 */
export type FanOutPosition = number | Readonly<Record<string, number>>;

/** One key per entry: two servers can share a group mailbox under the same account id, so that id goes with the login. */
function accountKey(login: string | undefined, accountId: string): string {
  return login && login !== accountId ? `${login}/${accountId}` : accountId;
}

function positionFor(position: FanOutPosition, account: UnifiedAccountClient): number {
  return typeof position === 'number' ? position : (position[accountKey(account.clientAccountId, account.accountId)] ?? 0);
}

/** Per-account positions for the next page of a merged list. */
export function positionsByAccount(emails: readonly Email[]): Record<string, number> {
  const positions: Record<string, number> = {};
  for (const email of emails) {
    if (!email.accountId) continue;
    const key = accountKey(email.sourceClientAccountId, email.accountId);
    positions[key] = (positions[key] ?? 0) + 1;
  }
  return positions;
}

/** One account's page in a fan-out; null when the account takes no part (no such folder). */
type AccountPage = { emails: Email[]; total: number; hasMore: boolean; snippets?: SearchEmailsResult['snippets'] };

/**
 * Runs `run` for every account at once, stamps every returned email with its
 * source account and merges the pages under `sort`. A failing account lands in
 * `errors` and does not hide the others. Deferred search snippets are kept per
 * account (see SearchRequestOptions.deferSnippets).
 */
async function fanOutPages(
  accounts: UnifiedAccountClient[],
  run: (account: UnifiedAccountClient) => Promise<AccountPage | null>,
  sort: (a: Email, b: Email) => number,
): Promise<UnifiedFetchResult> {
  const errors = new Map<string, string>();

  const promises = accounts.map(async (account) => {
    if (account.loadError !== undefined) {
      errors.set(account.accountId, account.loadError);
      return null;
    }
    try {
      const result = await run(account);
      return result ? { account, result } : null;
    } catch (err) {
      errors.set(accountKey(account.clientAccountId, account.accountId), errorMessage(err));
      return null;
    }
  });

  const results = await Promise.allSettled(promises);

  let mergedEmails: Email[] = [];
  let totalSum = 0;
  let anyHasMore = false;
  const snippetBatches: Promise<DeferredSnippetBatch | null>[] = [];

  for (const outcome of results) {
    if (outcome.status !== 'fulfilled' || outcome.value === null) continue;
    const { account, result } = outcome.value;
    if (result.snippets) {
      snippetBatches.push(result.snippets.then((list) => (list ? { accountId: account.accountId, clientAccountId: account.clientAccountId, list } : null)));
    }
    // Decorate shallow copies, not the shared client-returned objects. The
    // source stamps are what routes every later action (read, move, delete,
    // thread expansion) back to the owning account.
    const decorated = result.emails.map((email) => ({
      ...email,
      accountId: account.accountId,
      accountLabel: account.accountLabel,
      sourceClientAccountId: account.clientAccountId,
      sourceAccountId: account.jmapAccountId,
      sourceFolder: resolveSourceFolderName(email, account.mailboxes),
      sourceFolderRole: resolveSourceFolderRole(email, account.mailboxes),
    }));
    mergedEmails = mergedEmails.concat(decorated);
    totalSum += result.total;
    if (result.hasMore) anyHasMore = true;
  }

  mergedEmails.sort(sort);

  const snippets = snippetBatches.length > 0
    ? Promise.all(snippetBatches).then((batches) => batches.filter((batch): batch is DeferredSnippetBatch => batch !== null))
    : undefined;
  return { emails: mergedEmails, total: totalSum, hasMore: anyHasMore, errors, ...(snippets ? { snippets } : {}) };
}

/**
 * Per-account extra JMAP filter for unified/cross-account browse queries:
 * return a JMAP filter object to AND into that account's query, `false` to
 * skip the account altogether (e.g. non-team accounts while a team filter is
 * active), or `null`/`undefined` to query normally.
 */
export type UnifiedExtraFilterFor = (account: UnifiedAccountClient) => Record<string, unknown> | null | false | undefined;

/**
 * Fetches emails from all accounts for a given unified role, merges and sorts
 * them by receivedAt descending. Per-account failures are collected in the
 * errors map while successful results are still returned.
 */
export async function fetchUnifiedEmails(
  accounts: UnifiedAccountClient[],
  role: UnifiedMailboxRole,
  limit: number,
  position: FanOutPosition,
  order: SortLevel[] = [],
  extraFilterFor?: UnifiedExtraFilterFor,
): Promise<UnifiedFetchResult> {
  return fanOutPages(accounts, async (account) => {
    const mailbox = findMailboxByRole(account.mailboxes, role);
    if (!mailbox) return null;
    const extraFilter = extraFilterFor?.(account);
    if (extraFilter === false) return null;
    const { jmapMailboxId, jmapAccountId } = resolveJmapTarget(account, mailbox);
    if (extraFilter) {
      return await account.client.getEmails(jmapMailboxId, jmapAccountId, limit, positionFor(position, account), undefined, true, extraFilter, order);
    }
    // The configured list order (#718) rides along only when set, so the
    // default call shape stays the four-argument one.
    return order.length > 0
      ? await account.client.getEmails(jmapMailboxId, jmapAccountId, limit, positionFor(position, account), undefined, undefined, undefined, order)
      : await account.client.getEmails(jmapMailboxId, jmapAccountId, limit, positionFor(position, account));
  },
  // Merged under the same order each server applied (receivedAt descending by default).
  compareEmails(order));
}

/**
 * Runs a text search across every account that has a mailbox for the given
 * unified role, merging and sorting the results by receivedAt descending. The
 * fan-out / error-collection shape mirrors `fetchUnifiedEmails` so the caller
 * sees consistent behavior between browse and search.
 */
export async function searchUnifiedEmails(
  accounts: UnifiedAccountClient[],
  role: UnifiedMailboxRole,
  query: string,
  limit: number,
  position: FanOutPosition,
): Promise<UnifiedFetchResult> {
  return fanOutUnifiedQuery(accounts, role, async (account, mailbox) => {
    const { jmapMailboxId, jmapAccountId } = resolveJmapTarget(account, mailbox);
    return account.client.searchEmails(query, jmapMailboxId, jmapAccountId, limit, positionFor(position, account));
  });
}

/**
 * Like `searchUnifiedEmails`, but uses the JMAP advanced filter shape. The
 * caller supplies a `filterFor(mailboxId)` factory because each account's role
 * mailbox has a different id and the filter must include the right
 * `inMailbox` clause per request.
 */
export async function advancedSearchUnifiedEmails(
  accounts: UnifiedAccountClient[],
  role: UnifiedMailboxRole,
  filterFor: (mailboxId: string, account: UnifiedAccountClient) => Record<string, unknown>,
  limit: number,
  position: FanOutPosition,
): Promise<UnifiedFetchResult> {
  return fanOutUnifiedQuery(accounts, role, async (account, mailbox) => {
    const { jmapMailboxId, jmapAccountId } = resolveJmapTarget(account, mailbox);
    return account.client.advancedSearchEmails(filterFor(jmapMailboxId, account), jmapAccountId, limit, positionFor(position, account));
  });
}

/**
 * Resolves the JMAP-side mailbox id and accountId for a mailbox living inside
 * a UnifiedAccountClient. For personal-account entries we use the JMAP id as
 * returned by the primary client; for shared-owner entries the mailbox id is
 * namespaced (`${ownerId}:${origId}`) so we must use `originalId` and pass the
 * owner's accountId through the request.
 */
export function resolveJmapTarget(
  account: UnifiedAccountClient,
  mailbox: Mailbox,
): { jmapMailboxId: string; jmapAccountId: string | undefined } {
  return {
    jmapMailboxId: jmapMailboxIdOf(account, mailbox),
    jmapAccountId: account.isShared ? account.accountId : undefined,
  };
}

async function fanOutUnifiedQuery(
  accounts: UnifiedAccountClient[],
  role: UnifiedMailboxRole,
  run: (
    account: UnifiedAccountClient,
    mailbox: Mailbox,
  ) => Promise<{ emails: Email[]; total: number; hasMore: boolean }>,
): Promise<UnifiedFetchResult> {
  return fanOutPages(accounts, async (account) => {
    const mailbox = findMailboxByRole(account.mailboxes, role);
    return mailbox ? run(account, mailbox) : null;
  }, newestFirst);
}

/**
 * Aggregates unread and total email counts across all accounts for each
 * unified mailbox role. Only includes roles that exist in at least one account.
 */
export function fetchUnifiedMailboxCounts(
  accounts: UnifiedAccountClient[],
): UnifiedMailboxCounts[] {
  const counts: UnifiedMailboxCounts[] = [];

  for (const role of ALL_UNIFIED_ROLES) {
    let unreadEmails = 0;
    let totalEmails = 0;
    let found = false;

    for (const account of accounts) {
      const mailbox = findMailboxByRole(account.mailboxes, role);
      if (mailbox) {
        found = true;
        unreadEmails += mailbox.unreadEmails;
        totalEmails += mailbox.totalEmails;
      }
    }

    if (found) {
      counts.push({ role, unreadEmails, totalEmails });
    }
  }

  return counts;
}

// ─── Cross-account views (unread / starred / all) ─────────────────────────────
//
// These merge messages across EVERY account (including shared) and across all
// folders except the CROSS_EXCLUDED_ROLES (junk, sent, archive, trash, drafts, all),
// i.e. inbox + custom folders, into one date-sorted list. Unlike the per-role
// unified fan-out above, the query spans many mailboxes per account, so the
// filter is built from each account's included-mailbox ids.

/**
 * Mailboxes of an account included in the cross views (All mail / Unread /
 * Starred). When the account carries an explicit `crossIncludedMailboxIds`
 * selection (personal accounts honor the user's folder picker, shared accounts
 * include everything), only those mailboxes are used. Otherwise it falls back
 * to the role-exclusion default: everything whose role is not excluded (inbox +
 * custom/no-role folders).
 */
export function getCrossIncludedMailboxes(account: UnifiedAccountClient): Mailbox[] {
  const trash = trashIds(account.mailboxes);
  const available = account.mailboxes.filter(m => m.role === 'trash' || !trash.has(m.id));
  if (account.crossIncludedMailboxIds) {
    const selected = new Set(account.crossIncludedMailboxIds);
    return available.filter((m) => selected.has(m.id));
  }
  return available.filter((m) => !CROSS_EXCLUDED_ROLES.has(m.role ?? ''));
}

/**
 * Builds the JMAP Email/query filter for a cross-account view over the given
 * JMAP-side mailbox ids. `all` is just the mailbox membership; `unread` and
 * `starred` AND a keyword condition onto it.
 */
export function buildCrossFilter(
  view: CrossView,
  jmapMailboxIds: string[],
): Record<string, unknown> {
  const inAny: Record<string, unknown> = jmapMailboxIds.length === 1
    ? { inMailbox: jmapMailboxIds[0] }
    : { operator: 'OR', conditions: jmapMailboxIds.map((id) => ({ inMailbox: id })) };
  if (view === 'all' || isCustomView(view)) return inAny;
  const keyword = view === 'unread' ? { notKeyword: KEYWORD_SEEN } : { hasKeyword: KEYWORD_FLAGGED };
  return { operator: 'AND', conditions: [inAny, keyword] };
}

/**
 * Total unread count across every account's included cross-view mailboxes. Used
 * for the unread badge on the "All unread" and "All mail" entries. Mirrors the
 * unified count behaviour (sum of per-mailbox unread metadata, no extra query).
 */
export function getCrossUnreadTotal(accounts: UnifiedAccountClient[]): number {
  let unread = 0;
  for (const account of accounts) {
    for (const m of getCrossIncludedMailboxes(account)) unread += m.unreadEmails;
  }
  return unread;
}

async function fanOutCrossQuery(
  view: CrossView,
  accounts: UnifiedAccountClient[],
  run: (
    account: UnifiedAccountClient,
    jmapAccountId: string | undefined,
    includedJmapIds: string[],
  ) => Promise<{ emails: Email[]; total: number; hasMore: boolean } | null>,
): Promise<UnifiedFetchResult> {
  return fanOutPages(accounts, async (account) => {
    // Never fall back to All mail if this login has no matching definition.
    let included: Mailbox[];
    if (isCustomView(view)) {
      if (account.isShared) return null;
      const folder = account.customFolders?.find(f => f.name === customViewName(view));
      if (!folder) return null;
      const selected = new Set(folder.mailboxIds);
      const trash = trashIds(account.mailboxes);
      included = account.mailboxes.filter(m => !m.isShared && selected.has(m.id) && (m.role === 'trash' || !trash.has(m.id)));
    } else {
      included = getCrossIncludedMailboxes(account);
    }
    if (included.length === 0) return null;
    const jmapAccountId = account.isShared ? account.accountId : undefined;
    return run(account, jmapAccountId, included.map((m) => jmapMailboxIdOf(account, m)));
  }, newestFirst);
}

/**
 * Fetches a cross-account view (browse), merging and date-sorting across all
 * accounts. Per-account failures are collected in the errors map.
 */
export async function fetchCrossViewEmails(
  accounts: UnifiedAccountClient[],
  view: CrossView,
  limit: number,
  position: FanOutPosition,
  extraFilterFor?: UnifiedExtraFilterFor,
): Promise<UnifiedFetchResult> {
  return fanOutCrossQuery(view, accounts, (account, jmapAccountId, ids) => {
    const extraFilter = extraFilterFor?.(account);
    if (extraFilter === false) return Promise.resolve(null);
    const membership = buildCrossFilter(view, ids);
    const filter = extraFilter
      ? { operator: 'AND', conditions: [membership, extraFilter] }
      : membership;
    return account.client.advancedSearchEmails(filter, jmapAccountId, limit, positionFor(position, account));
  });
}

/**
 * Text search within a cross-account view: the view filter AND the free-text
 * conditions (one per quoted phrase or `word*` part, see splitSearchText),
 * fanned out across accounts.
 *
 * Searching from "All mail" is the exception: it searches every folder of
 * every account except Trash and Junk, the standard search panel's default
 * scope. The All mail list leaves Sent, Archive and Drafts out (or whatever
 * the folder picker excludes), and narrowing the search to that list hid
 * every sent reply from it. Unread and Starred still narrow to their list.
 */
export async function searchCrossViewEmails(
  accounts: UnifiedAccountClient[],
  view: CrossView,
  query: string,
  limit: number,
  position: FanOutPosition,
): Promise<UnifiedFetchResult> {
  if (view === 'all') {
    return searchAcrossAccounts(accounts, query, limit, position, { excludeTrashAndJunk: true });
  }
  return fanOutCrossQuery(view, accounts, (account, jmapAccountId, ids) =>
    account.client.advancedSearchEmails(
      { operator: 'AND', conditions: [buildCrossFilter(view, ids), ...textConditions(query)] },
      jmapAccountId,
      limit,
      positionFor(position, account),
    ));
}

/** The same filter for every account, or one worked out for each: tag ids differ by login. */
export type AccountFilter = Record<string, unknown> | ((account: UnifiedAccountClient) => Record<string, unknown>);

const filterOf = (filter: AccountFilter, account: UnifiedAccountClient): Record<string, unknown> =>
  (typeof filter === 'function' ? filter(account) : filter);

/**
 * Like `searchCrossViewEmails`, but applies an advanced filter (text + field
 * conditions from `buildJMAPFilter`, built WITHOUT an `inMailbox` clause) on top
 * of the cross-view membership. `extraFilter` may be empty ({}), in which case
 * only the membership filter is used (equivalent to a plain browse). A
 * non-empty filter on "All mail" searches every folder except Trash and Junk,
 * as in `searchCrossViewEmails`.
 */
export async function advancedSearchCrossViewEmails(
  accounts: UnifiedAccountClient[],
  view: CrossView,
  extraFilter: AccountFilter,
  limit: number,
  position: FanOutPosition,
): Promise<UnifiedFetchResult> {
  const hasExtra = accounts.some((account) => Object.keys(filterOf(extraFilter, account)).length > 0);
  if (view === 'all' && hasExtra) {
    return advancedSearchAcrossAccounts(accounts, extraFilter, limit, position, { excludeTrashAndJunk: true });
  }
  return fanOutCrossQuery(view, accounts, (account, jmapAccountId, ids) => {
    const membership = buildCrossFilter(view, ids);
    const filter = hasExtra
      ? { operator: 'AND', conditions: [membership, filterOf(extraFilter, account)] }
      : membership;
    return account.client.advancedSearchEmails(filter, jmapAccountId, limit, positionFor(position, account));
  });
}

/**
 * Fetches every message carrying a tag keyword across all the given accounts.
 *
 * A tag is a user-level concept: the same `$label:<id>` keyword is set on
 * messages in the user's own account and in the group/shared accounts they
 * can reach, and the sidebar tag entry should list all of them. Querying only
 * the account of the folder that happened to be selected made the tag view
 * flip between the personal and the group messages depending on which folder
 * the user came from (#1038).
 *
 * No `inMailbox` constraint: a tag spans folders. Each account is asked for
 * the same page (`limit`/`position`) with pinned-first ordering plus the
 * configured list order, mirroring `fetchEmails`, and the pages are merged
 * under that same order. Per-account failures land in `errors`.
 *
 * Trash and Junk are left out, as in Gmail's label views: a deleted message
 * keeps its keywords, so it stayed listed under the tag (and came back on
 * every refresh after Delete removed the row), looking no different from
 * live mail (#1156). It is still reachable from the Trash folder itself.
 */
export async function fetchTagEmails(
  accounts: UnifiedAccountClient[],
  keyword: string,
  limit: number,
  position: FanOutPosition,
  order: SortLevel[] = [],
  extraFilter?: Record<string, unknown>,
): Promise<UnifiedFetchResult> {
  return fanOutAccountQuery(
    accounts,
    (account, jmapAccountId) => {
      const filter = withFolderlessExclusion(extraFilter ?? {}, account, true);
      return account.client.getEmails(
        undefined, jmapAccountId, limit, positionFor(position, account), keyword, true,
        filter, order,
      );
    },
    compareEmails(order, { pinnedFirst: true }),
  );
}

export interface AcrossAccountsSearchOptions extends SearchRequestOptions {
  /**
   * Leave every account's Trash and Junk out: the search panel's default
   * scope, "All folders except Spam and Trash". Its "All folders" scope
   * searches them too.
   */
  excludeTrashAndJunk?: boolean;
}

/**
 * Text search over every folder of every given account: the folder-less
 * scopes of the standard search panel. One query per account with no
 * `inMailbox` constraint, merged newest first.
 *
 * The unscoped search used to ask only the login's own account, so mail in
 * the group/shared accounts the same login reaches (whose folders sit right
 * there in the sidebar) was silently missing from every "All folders"
 * search - an ordinary "No results found" with no hint (#1082).
 */
export async function searchAcrossAccounts(
  accounts: UnifiedAccountClient[],
  query: string,
  limit: number,
  position: FanOutPosition,
  options: AcrossAccountsSearchOptions = {},
): Promise<UnifiedFetchResult> {
  return fanOutAccountQuery(
    accounts,
    // Always the filtered form: even "All folders" leaves the team notes out.
    // searchEmails(query) sends textFilter(query) the same way.
    (account, jmapAccountId) => account.client.advancedSearchEmails(
      withFolderlessExclusion(textFilter(query), account, options.excludeTrashAndJunk === true),
      jmapAccountId, limit, positionFor(position, account),
      ...searchRequestOptions(options),
    ),
    newestFirst,
  );
}

/**
 * Like `searchAcrossAccounts`, with a JMAP advanced filter that was built
 * WITHOUT an `inMailbox` clause (`buildJMAPFilter(query, filters, undefined)`).
 */
export async function advancedSearchAcrossAccounts(
  accounts: UnifiedAccountClient[],
  filter: AccountFilter,
  limit: number,
  position: FanOutPosition,
  options: AcrossAccountsSearchOptions = {},
): Promise<UnifiedFetchResult> {
  return fanOutAccountQuery(
    accounts,
    (account, jmapAccountId) => account.client.advancedSearchEmails(
      withFolderlessExclusion(filterOf(filter, account), account, options.excludeTrashAndJunk === true),
      jmapAccountId,
      limit,
      positionFor(position, account),
      ...searchRequestOptions(options),
    ),
    newestFirst,
  );
}

/**
 * The named messages, read from the account each names (its JMAP account id;
 * none is the login's own account) and stamped with that account like any
 * folder-less search result. Messages an account doesn't have, and ids of
 * accounts this login doesn't reach, are left out. In the order given.
 */
export async function emailsByIdAcrossAccounts(
  accounts: UnifiedAccountClient[],
  wanted: { id: string; accountId?: string }[],
): Promise<UnifiedFetchResult> {
  const own = accounts.find((account) => !account.isShared);
  const accountOf = (entry: { accountId?: string }) => entry.accountId ?? own?.jmapAccountId;
  const reached = accounts.filter((account) => wanted.some((entry) => accountOf(entry) === account.jmapAccountId));
  const fetched = await fanOutAccountQuery(
    reached,
    async (account, jmapAccountId) => {
      const ids = wanted.filter((entry) => accountOf(entry) === account.jmapAccountId).map((entry) => entry.id);
      const emails = await account.client.getSomeEmails(ids, jmapAccountId);
      return { emails, total: emails.length, hasMore: false };
    },
    newestFirst,
  );
  const key = (accountId: string | undefined, id: string) => `${accountId}/${id}`;
  const rank = new Map(wanted.map((entry, index) => [key(accountOf(entry), entry.id), index]));
  const emails = fetched.emails
    .filter((email) => rank.has(key(email.sourceAccountId, email.id)))
    .sort((a, b) => rank.get(key(a.sourceAccountId, a.id))! - rank.get(key(b.sourceAccountId, b.id))!);
  return { ...fetched, emails, total: emails.length, hasMore: false };
}

/** The trailing SearchRequestOptions argument, left off when nothing is asked of it. */
function searchRequestOptions(options: AcrossAccountsSearchOptions): [] | [SearchRequestOptions] {
  return options.deferSnippets ? [{ deferSnippets: true }] : [];
}

const newestFirst = compareEmails([]);

/**
 * Runs one folder-less request per account (own entries against the client's
 * primary account, shared entries against the owner's JMAP accountId), stamps
 * every returned email with its source account and merges the pages under
 * `sort`. A failing account lands in `errors` and does not hide the others.
 */
async function fanOutAccountQuery(
  accounts: UnifiedAccountClient[],
  run: (
    account: UnifiedAccountClient,
    jmapAccountId: string | undefined,
  ) => Promise<SearchEmailsResult>,
  sort: (a: Email, b: Email) => number,
): Promise<UnifiedFetchResult> {
  return fanOutPages(accounts, (account) => run(account, account.isShared ? account.accountId : undefined), sort);
}

/**
 * Only growth is interesting. A shrink (sign-out, disconnect) is already driven
 * by the flow that caused it, so refetching there would race it. See #950.
 */
export function connectedAccountsGrew(previous: string | null, current: string): boolean {
  if (previous === null || previous === current) return false;
  const before = new Set(previous ? previous.split(',').filter(Boolean) : []);
  return current.split(',').some((id) => id !== '' && !before.has(id));
}

/** The server a client talks to, compared without case or a trailing slash. */
export function unifiedServerKey(client: Pick<IJMAPClient, 'getServerUrl'> | undefined): string {
  return (client?.getServerUrl() ?? '').trim().replace(/\/+$/, '').toLowerCase();
}

/**
 * How far the unified scope has got while logins are still reconnecting:
 * `{ loaded, total }` while some logins expected in it are not there yet,
 * `null` once it is complete, when it spans only one login, or when no
 * restore is running (a login that did not make it must not keep the note up).
 */
export function unifiedLoadProgress(input: {
  crossAccountActive: boolean;
  restoring: boolean;
  scope: Pick<UnifiedAccountClient, 'clientAccountId' | 'isShared'>[];
  accounts: { hasError?: boolean }[];
}): { loaded: number; total: number } | null {
  if (!input.crossAccountActive || !input.restoring) return null;
  const total = input.accounts.filter((a) => !a.hasError).length;
  if (total < 2) return null;
  const loaded = new Set(input.scope.filter((e) => !e.isShared).map((e) => e.clientAccountId)).size;
  return loaded < total ? { loaded, total } : null;
}

/**
 * Drops mailboxes that are reachable through more than one logged-in account,
 * so each folder contributes to the aggregate views exactly once.
 *
 * A folder shared with a second login (owner + grantee both logged in), or
 * shared with two logins at once, otherwise yields one entry per reaching
 * login: its messages list twice and its unread count is summed twice.
 *
 * A mailbox is identified by its server, its owning JMAP account and its
 * server-side id (a shared entry's `originalId`). JMAP account and mailbox ids
 * are only unique on one server (Stalwart hands out short ids like "b" or "c"
 * everywhere), so logins on different servers never cover each other's
 * folders. Personal entries always win and are never trimmed, so
 * an owner's folder is read through the owner's own login and honors their
 * folder selection. Shared entries keep only mailboxes not already covered and
 * are dropped when none remain. Order is preserved.
 */
export function dedupeUnifiedAccounts(accounts: UnifiedAccountClient[]): UnifiedAccountClient[] {
  const seen = new Set<string>();
  const key = (account: UnifiedAccountClient, mailboxId: string) =>
    `${unifiedServerKey(account.client)}\u0000${account.jmapAccountId}\u0000${mailboxId}`;
  for (const account of accounts) {
    if (account.isShared) continue;
    for (const m of account.mailboxes) seen.add(key(account, m.id));
  }
  const out: UnifiedAccountClient[] = [];
  for (const account of accounts) {
    if (!account.isShared) {
      out.push(account);
      continue;
    }
    const mailboxes = account.mailboxes.filter((m) => {
      const k = key(account, jmapIdOf(m));
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    if (mailboxes.length === 0) continue;
    out.push(mailboxes.length === account.mailboxes.length ? account : { ...account, mailboxes });
  }
  return out;
}
