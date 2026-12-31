import type { Email } from "@/lib/jmap/types";
import { emailKeyFor } from "@/lib/thread-utils";
import { mayShareOrigin } from "@/lib/jmap/core/origin";
import { actionKeyFor, originOf, splitActionKey } from "@/lib/mail-origin";
import type { EmailStore } from "@/stores/email/types";

type ListState = { emails: Email[]; selectedEmail: Email | null };
type ShownListState = ListState & Pick<EmailStore, 'oldRows'>;
type CountedListState = ListState & { totalEmails: number };
type Keywords = Record<string, boolean>;

// Nothing ticked stays the same object: a new empty set re-renders all that reads the selection.
export const NO_SELECTION = (state: { selectedEmailKeys: Set<string> }) => ({
  selectedEmailKeys: state.selectedEmailKeys.size === 0 ? state.selectedEmailKeys : new Set<string>(),
  lastSelectedEmailKey: null,
});

/** Drop the matching emails from a key-based selection. */
export function dropFromSelection(
  state: { emails: Email[]; selectedEmailKeys: Set<string> },
  matches: (email: Email) => boolean,
): Set<string> {
  const next = new Set(state.selectedEmailKeys);
  for (const email of state.emails) if (matches(email)) next.delete(emailKeyFor(email));
  return next;
}

/**
 * Matches the list row a single-email action is about. Email ids repeat across
 * accounts, so in a merged view (unified inbox, tags) the bare id also matches
 * the other account's namesake: deleting one row moved or hid the other as
 * well (#857). With the row's `emailKeyFor` key only that row matches, with its
 * `actionKeyFor` key no message read from elsewhere either.
 */
export function singleEmailMatcher(emailId: string, emailKey?: string): (email: Email) => boolean {
  if (!emailKey) return (email) => email.id === emailId;
  const { rowKey, origin } = splitActionKey(emailKey);
  return (email) => emailKeyFor(email) === rowKey && (!origin || originOf(email) === origin);
}

/** Matches the rows that are `message`, whatever is listed by then. */
export const messageMatcher = (message: Email): (email: Email) => boolean => singleEmailMatcher(message.id, actionKeyFor(message));

type RowKey = Parameters<typeof emailKeyFor>[0];

/** Whether the list has a row for `message`: its own, or one in an unfolded conversation. */
export function isListed({ emails, threadEmailsCache }: Pick<EmailStore, 'emails' | 'threadEmailsCache'>, message: RowKey): boolean {
  const isIt = singleEmailMatcher(message.id, actionKeyFor(message));
  return emails.some(isIt) || [...threadEmailsCache.values()].some((members) => members.some(isIt));
}

/** Whether the row under the key of `message` is another message, going by where both were read. */
export function isOtherRow(rows: readonly Email[], message: Email): boolean {
  const key = emailKeyFor(message);
  const isIt = messageMatcher(message);
  return rows.some((row) => row.id === message.id && emailKeyFor(row) === key && !isIt(row));
}

/** Matches the rows that are one of `messages`, as messageMatcher. */
export function messagesMatcher(messages: Email[]): (email: Email) => boolean {
  const matchers = new Map(messages.map((email) => [emailKeyFor(email), messageMatcher(email)]));
  return (email) => !!matchers.get(emailKeyFor(email))?.(email);
}

/**
 * The message `isTarget` matches: its listed row, else the open message. One
 * opened by a link is not listed when it is further down than the pages loaded.
 */
export function listedOrOpen({ emails, selectedEmail }: ListState, isTarget: (email: Email) => boolean): Email | undefined {
  return emails.find(isTarget) ?? (selectedEmail && isTarget(selectedEmail) ? selectedEmail : undefined);
}

/**
 * The message to show once the rows `isRemoved` matches leave the list: the
 * open one when it stays, else the next row that stays, else the one before.
 * None while the rows are still those of the folder open before.
 */
export function nextSelectedAfterRemoval(state: ShownListState, isRemoved: (email: Email) => boolean): Email | null {
  const selected = state.selectedEmail;
  if (!selected || !isRemoved(selected)) return selected;
  if (state.oldRows === 'loading') return null;

  let idx = state.emails.findIndex(messageMatcher(selected));
  if (idx === -1) idx = state.emails.findIndex(e => e.id === selected.id && mayShareOrigin(selected, e));
  if (idx === -1) return null;

  for (let nextIndex = idx + 1; nextIndex < state.emails.length; nextIndex++) {
    if (!isRemoved(state.emails[nextIndex])) return state.emails[nextIndex];
  }
  for (let prevIndex = idx - 1; prevIndex >= 0; prevIndex--) {
    if (!isRemoved(state.emails[prevIndex])) return state.emails[prevIndex];
  }
  return null;
}

/**
 * `current` with the rows of `page` it doesn't list yet, by row key (ids
 * repeat across accounts); `current` itself when none is new. Called with
 * the list as it is when the page is added, not as it was when it was asked
 * for: a refresh or a delete may have landed meanwhile.
 */
export function withNewRows(current: Email[], page: Email[]): Email[] {
  const listed = new Set(current.map(emailKeyFor));
  const fresh = page.filter(e => !listed.has(emailKeyFor(e)));
  return fresh.length === 0 ? current : [...current, ...fresh];
}

/** The list without the rows `isRemoved` matches, how many it has in all by then, and the message shown next (nextSelectedAfterRemoval). */
export function withoutRows(state: CountedListState & ShownListState, isRemoved: (email: Email) => boolean): CountedListState {
  const emails = state.emails.filter(e => !isRemoved(e));
  return {
    emails,
    totalEmails: Math.max(emails.length, state.totalEmails - (state.emails.length - emails.length)),
    selectedEmail: nextSelectedAfterRemoval(state, isRemoved),
  };
}

/**
 * The list and the open message with `retag` applied to the keywords of the
 * rows `isTarget` matches. Other rows, and an open message it doesn't match,
 * keep their objects.
 */
export function withRowKeywords(
  state: ListState,
  isTarget: (email: Email) => boolean,
  retag: (keywords: Keywords | undefined) => Keywords,
): ListState {
  return {
    emails: state.emails.map(e => (isTarget(e) ? { ...e, keywords: retag(e.keywords) } : e)),
    selectedEmail: state.selectedEmail && isTarget(state.selectedEmail)
      ? { ...state.selectedEmail, keywords: retag(state.selectedEmail.keywords) }
      : state.selectedEmail,
  };
}

/** The list, the open message and the loaded conversations with each message in the folders `now` gives for it, if any. */
export function withFolders(
  state: ListState & { threadEmailsCache: Map<string, Email[]> },
  now: (email: Email) => Record<string, boolean> | undefined,
): ListState & { threadEmailsCache: Map<string, Email[]> } {
  const moved = (email: Email) => {
    const mailboxIds = now(email);
    return mailboxIds ? { ...email, mailboxIds } : email;
  };
  return {
    emails: state.emails.map(moved),
    selectedEmail: state.selectedEmail && moved(state.selectedEmail),
    threadEmailsCache: new Map([...state.threadEmailsCache].map(([key, members]) => [key, members.some(now) ? members.map(moved) : members])),
  };
}

/** A retag that sets one keyword to `value`. */
export function setKeyword(keyword: string, value: boolean): (keywords: Keywords | undefined) => Keywords {
  return (keywords) => ({ ...keywords, [keyword]: value });
}

/** The thread cache with one keyword set on the messages `target` matches (withCachedKeywords). */
export function withCachedKeyword(
  cache: Map<string, Email[]>,
  target: (email: Email) => boolean,
  keyword: string,
  value: boolean,
): Map<string, Email[]> {
  return withCachedKeywords(cache, target, setKeyword(keyword, value));
}

/**
 * The thread cache with `retag` applied to the keywords of the messages
 * `target` matches, or the same map when none of them is cached.
 */
export function withCachedKeywords(
  cache: Map<string, Email[]>,
  target: (email: Email) => boolean,
  retag: (keywords: Keywords | undefined) => Keywords,
): Map<string, Email[]> {
  let next: Map<string, Email[]> | null = null;
  for (const [key, members] of cache) {
    if (!members.some(target)) continue;
    next ??= new Map(cache);
    next.set(key, members.map((e) => (target(e) ? { ...e, keywords: retag(e.keywords) } : e)));
  }
  return next ?? cache;
}
