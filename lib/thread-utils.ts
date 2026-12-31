import { mayShareOrigin } from "@/lib/jmap/core/origin";
import type { Email, ThreadGroup } from "./jmap/types";
import { shownSenderName } from "./sender-name";
import { compareEmails, hasTextLevels, type HeldKeywords, type SortLevel } from "./message-list-order";

/**
 * Client-side identity of a thread.
 *
 * JMAP thread ids are only unique within their account (Stalwart hands out
 * per-account counters such as "b", "c", …), so in views that merge several
 * accounts two unrelated conversations can share a `threadId`. Emails fetched
 * through the aggregate paths carry their source stamps; scoping the key by
 * them keeps those threads apart. Unstamped emails (single-account views) keep
 * the bare id, so nothing changes there. `ThreadGroup.threadId` stays the raw
 * id for JMAP calls - `threadIdFromKey` is the reverse mapping.
 */
export function threadKeyFor(
  email: Pick<Email, "threadId" | "sourceClientAccountId" | "sourceAccountId">,
): string {
  const scope = [email.sourceClientAccountId, email.sourceAccountId].filter(Boolean).join("/");
  return scope ? `${scope}:${email.threadId}` : email.threadId;
}

/**
 * Client-side identity of a single message.
 *
 * Email ids are per-account too, so in a merged view two unrelated messages can
 * share an `id` - `eiaaaabc` exists in every account that got that far. Batch
 * selection is what makes that dangerous: keyed by the bare id, ticking one row
 * also ticks its namesake in another account, and delete, move or archive then
 * act on both. Same scoping as `threadKeyFor`; unstamped emails keep the bare
 * id, so single-account views are untouched.
 */
export function emailKeyFor(
  email: Pick<Email, "id" | "sourceClientAccountId" | "sourceAccountId">,
): string {
  const scope = [email.sourceClientAccountId, email.sourceAccountId].filter(Boolean).join("/");
  return scope ? `${scope}:${email.id}` : email.id;
}

/**
 * The JMAP thread id behind a `threadKeyFor` key. JMAP ids never contain ":"
 * (RFC 8620 §1.2 limits them to the URL-safe base64 alphabet), so the last
 * separator always splits the scope from the id.
 */
export function threadIdFromKey(threadKey: string): string {
  const at = threadKey.lastIndexOf(":");
  return at === -1 ? threadKey : threadKey.slice(at + 1);
}

/**
 * Groups emails by their threadId and creates ThreadGroup objects for UI display.
 * Single-email threads are still returned as ThreadGroups with emailCount=1.
 * When disableThreading is true, each email is placed into its own group using
 * its message ID as the key, so the list shows individual messages.
 *
 * @param threadEmailCounts - Optional map of threadKey → total email count across
 *   all folders (from Thread/get). When provided, emailCount reflects the full
 *   thread size rather than just the emails in the current folder.
 */
export function groupEmailsByThread(
  emails: Email[],
  disableThreading = false,
  threadEmailCounts?: Map<string, number>,
): ThreadGroup[] {
  // Group by the account-scoped thread key (or message key when threading is
  // disabled): bare ids collide across accounts in aggregate views.
  const threadMap = new Map<string, Email[]>();

  for (const email of emails) {
    const key = disableThreading ? emailKeyFor(email) : threadKeyFor(email);
    if (!threadMap.has(key)) {
      threadMap.set(key, []);
    }
    threadMap.get(key)!.push(email);
  }

  // Convert to ThreadGroup array
  const threadGroups: ThreadGroup[] = [];

  for (const [threadKey, threadEmails] of threadMap) {
    // Sort emails by receivedAt descending (newest first)
    const sortedEmails = [...threadEmails].sort(
      (a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
    );

    const latestEmail = sortedEmails[0];

    // Collect unique participant names from all emails in thread
    const participantNames = getThreadParticipants(sortedEmails);

    // Check for unread, starred, pinned, and attachments
    const hasUnread = sortedEmails.some(e => !e.keywords?.$seen);
    const hasStarred = sortedEmails.some(e => e.keywords?.$flagged);
    const hasPinned = sortedEmails.some(e => e.keywords?.['$pinned']);
    const hasAttachment = sortedEmails.some(e => e.hasAttachment);
    const hasAnswered = sortedEmails.some(e => e.keywords?.$answered);
    const hasForwarded = sortedEmails.some(e => e.keywords?.$forwarded);

    threadGroups.push({
      // With threading off the "thread" is the single message, keyed by its id.
      threadId: disableThreading ? latestEmail.id : latestEmail.threadId,
      threadKey,
      emails: sortedEmails,
      latestEmail,
      participantNames,
      hasUnread,
      hasStarred,
      hasPinned,
      hasAttachment,
      hasAnswered,
      hasForwarded,
      emailCount: threadEmailCounts?.get(threadKey) ?? sortedEmails.length,
    });
  }

  return threadGroups;
}

/**
 * The messages a conversation row stands for, given one of them: every
 * message of its conversation the list holds. A message the list doesn't
 * hold stands alone. Only rows read where the message was are of it.
 */
export function conversationInList(email: Email, listEmails: Email[]): Email[] {
  if (!email.threadId) return [email];
  const key = emailKeyFor(email);
  const threadKey = threadKeyFor(email);
  const members = listEmails.filter((e) => e.threadId && threadKeyFor(e) === threadKey && mayShareOrigin(email, e));
  return members.some((e) => emailKeyFor(e) === key) ? members : [email];
}

/**
 * A conversation's messages without those deleted to Trash, so a message
 * deleted on its own stays out of its conversation (#2124). Read from Trash
 * (`open` is there) the conversation shows them all.
 */
export function withoutTrashed<T extends Pick<Email, 'id' | 'mailboxIds'>>(emails: T[], open: Pick<Email, 'id' | 'mailboxIds'>, trashIds: ReadonlySet<string>): T[] {
  const trashed = (email: Pick<Email, 'mailboxIds'>) => {
    const ids = Object.keys(email.mailboxIds ?? {}).filter((id) => email.mailboxIds![id]);
    return ids.length > 0 && ids.every((id) => trashIds.has(id));
  };
  if (trashIds.size === 0 || trashed(open)) return emails;
  return emails.filter((e) => e.id === open.id || !trashed(e));
}

/**
 * The messages a star click changes. A conversation row is starred while any
 * of its messages is, so its star takes the star off every starred one;
 * otherwise it stars `email`, the newest (#1985).
 */
export function starToggleTargets(email: Email, conversation?: Email[]): Email[] {
  const starred = (conversation ?? []).filter((e) => e.keywords?.$flagged === true);
  return starred.length > 0 ? starred : [email];
}

/**
 * Sorts thread groups to mirror the order the email list was fetched in.
 * Threads containing a pinned email ($pinned keyword) stay on top, mirroring
 * the server-side pinned-first sort of the email list. Below that, each thread
 * takes the position of whichever of its emails sorts first under `order`
 * (RFC 8621 §4.4.3 thread collapsing semantics) - with the default order that
 * is the latest email's receivedAt date, newest first. `held` emails sort by
 * the keywords they had when their conversation was opened.
 *
 * A sender or subject order the list keeps as the server collated it
 * (`keepServerTextOrder`, Stalwart 1.0; see `hasTextLevels`) is not re-sorted.
 * The groups arrive in fetched order - groupEmailsByThread keeps the order in
 * which each thread first appears - so each thread already sits where its
 * first-ranked email does, and only pinned threads move.
 *
 * The third argument is either the held keywords or an options object
 * carrying them together with `keepServerTextOrder`.
 */
export function sortThreadGroups(
  groups: ThreadGroup[],
  order: SortLevel[] = [],
  heldOrOpts?: HeldKeywords | { keepServerTextOrder?: boolean; held?: HeldKeywords },
): ThreadGroup[] {
  const opts = heldOrOpts instanceof Map ? { held: heldOrOpts as HeldKeywords } : (heldOrOpts as { keepServerTextOrder?: boolean; held?: HeldKeywords } | undefined) ?? {};
  if (opts.keepServerTextOrder && hasTextLevels(order)) {
    return [...groups].sort((a, b) => (b.hasPinned ? 1 : 0) - (a.hasPinned ? 1 : 0));
  }
  const compare = compareEmails(order, { held: opts.held });
  const representative = new Map<ThreadGroup, Email>();
  for (const group of groups) {
    representative.set(
      group,
      group.emails.reduce((best, email) => (compare(email, best) < 0 ? email : best), group.emails[0] ?? group.latestEmail),
    );
  }
  return [...groups].sort(
    (a, b) =>
      (b.hasPinned ? 1 : 0) - (a.hasPinned ? 1 : 0) ||
      compare(representative.get(a)!, representative.get(b)!)
  );
}

/** Someone in a conversation as its row names them: the name as shown, else the address before its @. */
export function participantName(person: { name?: string | null; email: string }): string {
  return shownSenderName(person.name, person.email) || person.email.split('@')[0];
}

/**
 * Extracts unique participant names from a list of emails.
 */
export function getThreadParticipants(emails: Email[], maxNames: number = 4): string[] {
  const seen = new Set<string>();
  const names: string[] = [];

  for (const email of emails) {
    // Add sender
    if (email.from && email.from.length > 0) {
      const sender = email.from[0];
      const senderName = participantName(sender);
      const key = sender.email.toLowerCase();

      if (!seen.has(key)) {
        seen.add(key);
        names.push(senderName);
      }
    }

    // Stop if we have enough names
    if (names.length >= maxNames) break;
  }

  return names;
}

/** Active prefix for new keyword tags written to JMAP */
export const KEYWORD_PREFIX = "$label:";
/** Legacy prefix still recognised when reading */
export const KEYWORD_PREFIX_LEGACY = "$color:";

const isTagKeyword = (key: string) => key.startsWith(KEYWORD_PREFIX) || key.startsWith(KEYWORD_PREFIX_LEGACY);

/** The keywords that name a tag when read; new ones are written with the first. */
export function tagKeywords(tagId: string): string[] {
  return [KEYWORD_PREFIX + tagId, KEYWORD_PREFIX_LEGACY + tagId];
}

/**
 * The keywords a click on a tag changes on a message with `keywords`: the tag
 * goes in every spelling that is set, or is added when none is. `null`, "no
 * tags", takes them all off. Other keywords ($seen, $answered) are left out.
 */
export function tagChanges(keywords: Record<string, boolean>, tagId: string | null): Record<string, boolean> {
  const present = (tagId === null ? Object.keys(keywords).filter(isTagKeyword) : tagKeywords(tagId)).filter((key) => keywords[key]);
  if (tagId !== null && present.length === 0) return { [KEYWORD_PREFIX + tagId]: true };
  return Object.fromEntries(present.map((key) => [key, false]));
}

/**
 * Gets every tag id set on a message.
 * Reads both the current $label: prefix and the legacy $color: prefix.
 * A tag written under both spellings is one tag, so it is returned once.
 */
export function getEmailTagIds(keywords: Record<string, boolean> | undefined): string[] {
  if (!keywords) return [];
  const tags = new Set<string>();
  for (const key of Object.keys(keywords)) {
    if (isTagKeyword(key) && keywords[key] === true) {
      tags.add(
        key.startsWith(KEYWORD_PREFIX)
          ? key.slice(KEYWORD_PREFIX.length)
          : key.slice(KEYWORD_PREFIX_LEGACY.length)
      );
    }
  }
  return [...tags];
}

/**
 * Every tag anywhere in a thread, deduplicated.
 *
 * A collapsed thread row stands in for all its messages, so it has to account
 * for all their tags - showing only the first message's would hide the rest
 * with nothing to indicate they exist.
 */
export function getThreadTagIds(emails: Email[]): string[] {
  const tags = new Set<string>();
  for (const email of emails) {
    for (const tag of getEmailTagIds(email.keywords)) {
      tags.add(tag);
    }
  }
  return [...tags];
}
