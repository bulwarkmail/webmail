import { KEYWORD_SEEN } from "@/lib/jmap/patch-pointer";
import type { Email, Mailbox } from "@/lib/jmap/types";
import { emailInMailbox } from "@/lib/move-targets";
import { useAuthStore } from "@/stores/auth-store";
import { useSettingsStore } from "@/stores/settings-store";

type MailboxLists = { mailboxes: Mailbox[]; accountMailboxes: Record<string, Mailbox[]> };

/**
 * What to add to a folder's counts (negative: taken away): messages, unread
 * messages, and the conversations and unread conversations they make up.
 * Without the conversation numbers each message counts as a conversation.
 */
interface CountDelta {
  total: number;
  unread: number;
  threads?: number;
  unreadThreads?: number;
}

/**
 * A folder with `delta` added to its counts; never below zero. The same
 * object when the delta is zero, so a folder nothing happened to renders as
 * before.
 */
export function shiftCounts(mailbox: Mailbox, delta: CountDelta): Mailbox {
  const threads = delta.threads ?? delta.total;
  const unreadThreads = delta.unreadThreads ?? delta.unread;
  if (delta.total === 0 && delta.unread === 0 && threads === 0 && unreadThreads === 0) return mailbox;
  return {
    ...mailbox,
    totalEmails: Math.max(0, mailbox.totalEmails + delta.total),
    unreadEmails: Math.max(0, mailbox.unreadEmails + delta.unread),
    totalThreads: Math.max(0, mailbox.totalThreads + threads),
    unreadThreads: Math.max(0, mailbox.unreadThreads + unreadThreads),
  };
}

type CountedEmail = Pick<Email, 'id' | 'threadId' | 'mailboxIds' | 'sourceAccountId' | 'keywords'>;

const isUnseen = (email: Pick<Email, 'keywords'>) => !email.keywords?.[KEYWORD_SEEN];

/** The conversation a message counts toward, in its account; a message without one is its own. */
const conversationOf = (email: Pick<Email, 'id' | 'threadId' | 'sourceAccountId'>) =>
  `${email.sourceAccountId ?? ''}|${email.threadId ?? `#${email.id}`}`;

const messageKey = (email: Pick<Email, 'id' | 'sourceAccountId'>) => `${email.sourceAccountId ?? ''}#${email.id}`;

/**
 * The messages the store knows of besides those an action changes: the
 * list's rows and the loaded members of unfolded conversations. They tell
 * whether a conversation keeps other messages in a folder, or already has
 * some there.
 */
export function knownMessages(state: { emails: Email[]; threadEmailsCache: Map<string, Email[]> }): Email[] {
  const known = [...state.emails];
  for (const members of state.threadEmailsCache.values()) known.push(...members);
  return known;
}

/** The conversations of `staying` messages (all but `changed`) in `mailbox`: all of them, and the unread ones. */
function conversationsIn(mailbox: Mailbox, staying: readonly CountedEmail[], changed: readonly CountedEmail[]): { all: Set<string>; unread: Set<string> } {
  const changedKeys = new Set(changed.map(messageKey));
  const all = new Set<string>();
  const unread = new Set<string>();
  for (const email of staying) {
    if (changedKeys.has(messageKey(email)) || !emailInMailbox(email, mailbox)) continue;
    all.add(conversationOf(email));
    if (isUnseen(email)) unread.add(conversationOf(email));
  }
  return { all, unread };
}

/**
 * Messages and conversations a set of messages adds (`sign` 1) or takes away
 * (-1) in `mailbox`. A conversation counts once however many of its messages
 * are in the set: in a threaded list one row selects all of its messages in
 * the folder, and the folder's conversation count is what "Select all"
 * shows. A conversation with other known messages in the folder (`others`)
 * neither leaves it nor arrives anew; one the store knows nothing more of
 * counts as wholly moved, and the folder's next read corrects that.
 */
function countSet<T extends CountedEmail>(emails: readonly T[], isUnread: (email: T) => boolean, sign: 1 | -1, others: { all: Set<string>; unread: Set<string> }): Required<CountDelta> {
  const threads = new Set<string>();
  const unreadThreads = new Set<string>();
  let unread = 0;
  for (const email of emails) {
    const conversation = conversationOf(email);
    if (!others.all.has(conversation)) threads.add(conversation);
    if (isUnread(email)) {
      unread++;
      if (!others.unread.has(conversation)) unreadThreads.add(conversation);
    }
  }
  return { total: sign * emails.length, unread: sign * unread, threads: sign * threads.size, unreadThreads: sign * unreadThreads.size };
}

const plus = (a: Required<CountDelta>, b: Required<CountDelta>): Required<CountDelta> => ({
  total: a.total + b.total, unread: a.unread + b.unread, threads: a.threads + b.threads, unreadThreads: a.unreadThreads + b.unreadThreads,
});

/** What `emails` add to `mailbox`, the folder they arrive in (arrivesUnread: unread there); `staying`: knownMessages. */
export function arrivalCounts<T extends CountedEmail>(emails: readonly T[], mailbox: Mailbox, staying: readonly CountedEmail[] = [], arrivesUnread: (email: T) => boolean = isUnseen): CountDelta {
  return countSet(emails, arrivesUnread, 1, conversationsIn(mailbox, staying, emails));
}

/**
 * Counters for messages that leave their folders, each arriving in the folder
 * `destinationOf` names (null or undefined: nowhere, as a permanent delete).
 * A message already in its destination leaves and arrives there, so that
 * folder's count stays. `arrivesUnread`: whether it arrives unread (a move
 * that marks read too). `isUnread`: its read state when it left. `staying`:
 * the messages known to stay where they are (knownMessages).
 */
export function movedCounts<T extends CountedEmail>(
  emails: readonly T[],
  destinationOf: (email: T) => string | null | undefined,
  arrivesUnread: (email: T) => boolean = isUnseen,
  isUnread: (email: T) => boolean = isUnseen,
  staying: readonly CountedEmail[] = [],
): (mailbox: Mailbox) => Mailbox {
  return (mailbox) => {
    const leaving = emails.filter((email) => emailInMailbox(email, mailbox));
    const arriving = emails.filter((email) => destinationOf(email) === mailbox.id);
    const others = conversationsIn(mailbox, staying, emails);
    return shiftCounts(mailbox, plus(countSet(leaving, isUnread, -1, others), countSet(arriving, arrivesUnread, 1, others)));
  };
}

/** Counters for messages that leave their folders for none of them (a batch delete or move out); `staying`: knownMessages. */
export function countOut<T extends CountedEmail>(mailbox: Mailbox, group: readonly T[], staying: readonly CountedEmail[] = []): Mailbox {
  return movedCounts(group, () => null, undefined, undefined, staying)(mailbox);
}

/**
 * Counters for messages whose read state changed to `read`: each folder that
 * holds some gains or loses them as unread messages, and their conversations
 * as unread conversations (each once). `staying`: knownMessages.
 */
export function readCounts<T extends CountedEmail>(
  emails: readonly T[],
  read: boolean,
  staying: readonly CountedEmail[] = [],
): (mailbox: Mailbox) => Mailbox {
  return (mailbox) => {
    const held = emails.filter((email) => emailInMailbox(email, mailbox));
    if (held.length === 0) return mailbox;
    const sign = read ? -1 : 1;
    const delta = sign * held.length;
    // A conversation with other unread known messages in the folder stays
    // unread when some are read, and was unread already when one is unread.
    const others = conversationsIn(mailbox, staying, emails).unread;
    const threadDelta = sign * new Set(held.map(conversationOf).filter((conversation) => !others.has(conversation))).size;
    return {
      ...mailbox,
      unreadEmails: Math.max(0, mailbox.unreadEmails + delta),
      unreadThreads: Math.max(0, mailbox.unreadThreads + threadDelta),
    };
  };
}

// Apply a per-mailbox counter adjustment to the mailbox list that actually holds
// the email's folders, and return the matching `set()` partial.
//
// In aggregate views an email may belong to another logged-in account. The
// sidebar shows the active account's folders from `mailboxes` (its
// getAllMailboxes, incl. its delegated shared folders) and every *other*
// account's folders from `accountMailboxes[<AccountEntry.id>]`. Updating the
// wrong list silently corrupts counters - and because JMAP mailbox ids can
// collide across accounts, blindly matching `mailboxes` would even decrement the
// *active* account's folder for a different account's email. So route by the
// email's source login: a different account → its `accountMailboxes` entry,
// otherwise (active account, its shared folders, or a non-aggregate view) →
// `mailboxes`. (#281)
export function applyMailboxCounterUpdate(
  state: MailboxLists,
  email: { sourceClientAccountId?: string },
  adjust: (mb: Mailbox) => Mailbox,
): { mailboxes?: Mailbox[]; accountMailboxes?: Record<string, Mailbox[]> } {
  const srcClient = email.sourceClientAccountId;
  const activeId = useAuthStore.getState().activeAccountId;
  if (srcClient && srcClient !== activeId) {
    const list = state.accountMailboxes[srcClient];
    if (!list) return {};
    return { accountMailboxes: { ...state.accountMailboxes, [srcClient]: list.map(adjust) } };
  }
  return { mailboxes: state.mailboxes.map(adjust) };
}

// Batch variant of applyMailboxCounterUpdate: a set of emails may span accounts,
// so group them by the list that holds them and run `mapMailbox` per list using
// only that group's emails. Each account's counters are adjusted in its own list
// (active account → `mailboxes`, others → `accountMailboxes[sourceClientAccountId]`),
// avoiding cross-account id collisions. (#281)
export function applyBatchMailboxCounterUpdate<T extends { sourceClientAccountId?: string }>(
  state: MailboxLists,
  emails: readonly T[],
  mapMailbox: (mb: Mailbox, emailsForList: T[]) => Mailbox,
): MailboxLists {
  const activeId = useAuthStore.getState().activeAccountId;
  const ACTIVE = '__active__';
  const groups = new Map<string, T[]>();
  for (const e of emails) {
    const k = e.sourceClientAccountId && e.sourceClientAccountId !== activeId ? e.sourceClientAccountId : ACTIVE;
    const g = groups.get(k);
    if (g) g.push(e); else groups.set(k, [e]);
  }
  let mailboxes = state.mailboxes;
  const accountMailboxes = { ...state.accountMailboxes };
  for (const [k, es] of groups) {
    if (k === ACTIVE) {
      mailboxes = mailboxes.map((mb) => mapMailbox(mb, es));
    } else if (accountMailboxes[k]) {
      accountMailboxes[k] = accountMailboxes[k].map((mb) => mapMailbox(mb, es));
    }
  }
  return { mailboxes, accountMailboxes };
}

/**
 * The folder list of `viewing`, the login that was on screen when the action
 * started (viewingAccountId then), with `adjust` applied: that login's own
 * list when it is loaded, else `mailboxes`. Taken before the request, as the
 * browsed login may change while it is out.
 */
export function patchViewedFolders(
  state: MailboxLists,
  viewing: string | null,
  adjust: (mb: Mailbox) => Mailbox,
): { mailboxes: Mailbox[] } | { accountMailboxes: Record<string, Mailbox[]> } {
  if (viewing && state.accountMailboxes[viewing]) {
    return { accountMailboxes: { ...state.accountMailboxes, [viewing]: state.accountMailboxes[viewing].map(adjust) } };
  }
  return { mailboxes: state.mailboxes.map(adjust) };
}

/**
 * applyBatchMailboxCounterUpdate for the rows of a list that may have been left meanwhile:
 * stamped ones in their own login's folders, the others in those of `viewing`, the login
 * browsed when the action started (patchViewedFolders).
 */
export function applyListCounterUpdate<T extends { sourceClientAccountId?: string }>(
  state: MailboxLists,
  emails: readonly T[],
  viewing: string | null,
  mapMailbox: (mb: Mailbox, emailsForList: T[]) => Mailbox,
): MailboxLists {
  const stamped = emails.filter((email) => email.sourceClientAccountId);
  const unstamped = emails.filter((email) => !email.sourceClientAccountId);
  const lists = stamped.length > 0
    ? applyBatchMailboxCounterUpdate(state, stamped, mapMailbox)
    : { mailboxes: state.mailboxes, accountMailboxes: state.accountMailboxes };
  return unstamped.length > 0 ? { ...lists, ...patchViewedFolders(lists, viewing, (mb) => mapMailbox(mb, unstamped)) } : lists;
}

// Sidebar tag badges render from `tagCounts`, which is *fetched from the server*
// (`fetchTagCounts` -> `getTagCounts`) rather than derived from `state.emails`.
// So a read/unread mutation has to keep it in step locally, exactly as it does
// for `mailboxes[].unreadEmails` - otherwise the tag unread count (and the bold
// tag name) stays stale until a full page reload.
//
// `changes` carries one entry per email whose read state *actually changed*
// (callers already compute that), with delta -1 when it became read and +1 when
// it became unread. Only `unread` moves: read state never changes tag
// membership, so `total` is left alone.
export function applyTagCountReadDelta(
  tagCounts: Record<string, { total: number; unread: number }>,
  changes: Array<{ keywords?: Record<string, boolean>; delta: number }>,
): Record<string, { total: number; unread: number }> {
  const keywordIds = useSettingsStore.getState().emailKeywords.map(k => k.id);
  if (keywordIds.length === 0) return tagCounts;

  let next: Record<string, { total: number; unread: number }> | null = null;
  for (const { keywords, delta } of changes) {
    if (!keywords || delta === 0) continue;
    for (const id of keywordIds) {
      if (!keywords[`$label:${id}`]) continue;
      const current = (next ?? tagCounts)[id];
      if (!current) continue; // Tag not in the fetched counts yet; nothing to adjust.
      next = next ?? { ...tagCounts };
      next[id] = { total: current.total, unread: Math.max(0, current.unread + delta) };
    }
  }
  return next ?? tagCounts;
}
