// Area l of the assistant's host APIs (lookups): its permissions and its
// flags in api.host.features (see README.md). Pure: no imports from the app
// (the view types below are type-only).

import type { EmailSummary } from '../../plugin-types';
import type { OlderThanFilter } from '../../jmap/search-utils';

/** Flags this area adds to api.host.features (missing on older webmails: read them as `=== true`). */
export interface AreaHostFeaturesL {
  /** api.email.query: a mail search with the total, paging, read state, tags and a count mode. */
  mailQuery?: boolean;
  /** api.email.getListView: the message list on screen, with its folder, search and ticked rows. */
  listView?: boolean;
}

/** Most messages one api.email.query call returns. */
export const MAX_MAIL_QUERY_RESULTS = 50;
/** Most folders one api.email.query call leaves out. */
export const MAX_MAIL_QUERY_EXCLUDED = 20;

/**
 * What api.email.query looks for. Every condition has to match; none at all
 * lists the newest mail. Text conditions follow the search field's rules
 * ("a phrase", prefix*).
 */
export interface MailQueryOptions {
  /** Words in sender, recipients, subject or body. */
  text?: string;
  /** Sender name or address. */
  from?: string;
  /** Name or address in To. */
  to?: string;
  /** Name or address in To, Cc or Bcc. */
  recipient?: string;
  /** Words of the subject. */
  subject?: string;
  /** Words of the body. */
  body?: string;
  /** Received at or after this instant (a date or an ISO 8601 date-time). */
  after?: string;
  /** Received before this instant. */
  before?: string;
  /** Relative age bound (received before the start of the day this far back in the user's time zone). Cannot be combined with `after` or `before`. */
  olderThan?: OlderThanFilter;
  hasAttachment?: boolean;
  /** true: unread only; false: read only. */
  unread?: boolean;
  /** true: starred only; false: not starred. */
  flagged?: boolean;
  /** Only messages with this keyword, e.g. a tag's `$label:<id>` (api.keywords.list). */
  keyword?: string;
  /** Only this folder (an id of api.mailboxes.list). */
  mailboxId?: string;
  /** All folders of this account (EmailSummary.accountId) instead of the signed-in one; a folder names its own. */
  accountId?: string;
  /** Without mailboxId: leave these folders of the account out (Junk, Trash), at most 20. */
  excludeMailboxIds?: string[];
  /** 1 to 50 (default 20). */
  limit?: number;
  /** Skip this many results, to page past the first `limit`. */
  position?: number;
  /** Oldest first instead of newest first. */
  oldestFirst?: boolean;
  /** Only count: `emails` comes back empty, `total` says how many match. */
  countOnly?: boolean;
}

/** What api.email.query answers. */
export interface MailQueryResult {
  /** The page, without bodies (api.email.get reads one); `keywords` has `$seen` on read mail. */
  emails: EmailSummary[];
  /** How many messages match in all. */
  total: number;
  /** The position of the first message of `emails` among the matches. */
  position: number;
  /** Whether more matches follow this page. */
  hasMore: boolean;
}

/** Most rows of the list api.email.getListView hands over, and most ticked rows. */
export const MAX_LIST_VIEW_ROWS = 40;
export const MAX_LIST_VIEW_SELECTION = 50;

/** The search or filter in effect in the list (only the fields that are set). */
export interface MailListSearch {
  /** The words in the search field. */
  text?: string;
  from?: string;
  to?: string;
  subject?: string;
  body?: string;
  /** Dates as the user picked them, YYYY-MM-DD. */
  after?: string;
  before?: string;
  /** Relative age filter as the user picked it (e.g. 3 months). */
  olderThan?: OlderThanFilter;
  unread?: boolean;
  starred?: boolean;
  hasAttachment?: boolean;
  /** Only messages without a tag. */
  untagged?: boolean;
  /** The name of a plugin's own search. */
  plugin?: string;
  /** The search looks in every folder, not only the open one. */
  allFolders: boolean;
}

/**
 * What api.email.getListView answers: the message list on screen. `view`:
 * one folder, a search, a tag's messages, or the unified inbox of several
 * accounts. Rows of another connected login are left out (this login can't
 * read them) but counted in `total`.
 */
export interface MailListView {
  view: 'folder' | 'search' | 'tag' | 'unified';
  /** The open folder; null in a tag view and the unified inbox. */
  folder: { id: string; name: string; role: string | null; accountId?: string } | null;
  /** The tag whose messages are listed. */
  tag?: { id: string; label: string };
  search: MailListSearch | null;
  /** How many messages the list has in all, as far as the app knows. */
  total: number;
  /** Whether more rows can be loaded below the ones in the app. */
  hasMore: boolean;
  /** The first rows in the user's order, at most 40, without bodies. */
  rows: EmailSummary[];
  /** The ticked rows, at most 50. */
  selection: EmailSummary[];
  /** How many rows are ticked, also past the 50 in `selection`. */
  selectedTotal: number;
  /** The message open in the reader, if any. */
  openEmailId: string | null;
  /** The signed-in account's id: rows with another `accountId` are shared or team mail. */
  ownAccountId: string;
}
