// Area l of the assistant's host APIs (lookups): its permissions and its
// flags in api.host.features (see README.md). Pure: no imports from the app
// (the view types below are type-only).

import type { EmailSummary } from '../../plugin-types';

/** Permissions this area adds to ALL_PERMISSIONS. */
export const PERMISSIONS = [] as const;

/** Flags this area adds to api.host.features (missing on older webmails: read them as `=== true`). */
export interface AreaHostFeaturesL {
  /** api.email.query: a mail search with the total, paging, read state, tags and a count mode. */
  mailQuery?: boolean;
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
