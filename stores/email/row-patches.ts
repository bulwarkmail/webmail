import type { Email } from "@/lib/jmap/types";
import { emailKeyFor } from "@/lib/thread-utils";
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
 * well (#857). With the row's `emailKeyFor` key only that row matches.
 */
export function singleEmailMatcher(emailId: string, emailKey?: string): (email: Email) => boolean {
  return emailKey ? (email) => emailKeyFor(email) === emailKey : (email) => email.id === emailId;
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

  const selectedKey = emailKeyFor(selected);
  let idx = state.emails.findIndex(e => emailKeyFor(e) === selectedKey);
  if (idx === -1) idx = state.emails.findIndex(e => e.id === selected.id);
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
