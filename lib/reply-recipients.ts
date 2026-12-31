import { comparableAddress, comparableBaseAddress, uniqueAddresses } from '@/lib/rfc5322-mailbox';

export interface ReplyAddress {
  email?: string;
  name?: string;
}

export interface ReplySource {
  from?: ReplyAddress[];
  /** Addresses from the original message's Reply-To header. */
  replyToAddresses?: ReplyAddress[];
  to?: ReplyAddress[];
  cc?: ReplyAddress[];
}

export interface ReplyRecipientsResult {
  to: ReplyAddress[];
  cc: ReplyAddress[];
}

/**
 * Does `email` belong to the user? Matches exactly first, then with `+tag`
 * sub-addressing stripped (info+news@ is still info@).
 */
function isOwnAddress(email: string | undefined, ownEmails: string[]): boolean {
  if (!email?.trim()) return false;
  const exact = comparableAddress(email);
  if (ownEmails.some((own) => comparableAddress(own) === exact)) return true;
  const base = comparableBaseAddress(email);
  return ownEmails.some((own) => comparableBaseAddress(own) === base);
}

/**
 * The addresses a reply treats as the user's own: their identities plus the
 * account's login and primary address. Identities load from the server after
 * the app starts and aren't persisted, so a composer opened before they arrive
 * saw none and reply-all kept the user in To/Cc (#803). The account's
 * addresses are known from the start and cover the usual case until then.
 * A bare login name without a domain can't match an address, so it's skipped.
 */
export function ownReplyAddresses(
  identityEmails: (string | undefined | null)[],
  accountAddresses: (string | undefined | null)[] = [],
): string[] {
  return uniqueAddresses(identityEmails, accountAddresses).filter((email) => email.includes('@'));
}

/**
 * The addresses a reply treats as the sender's own for "self-sent".
 *
 * Inside a shared/group mailbox that is the mailbox's address alone: a message
 * the user's personal address sent there is incoming from the mailbox's point
 * of view, so the reply goes from the mailbox back to the sender (#2194).
 *
 * In the user's personal mailbox, delegated group identities the user may send
 * from stay out (#2699): the server lists a group's send-as identity among the
 * member's own identities (#2514), but a message received in the personal
 * mailbox from that group was sent by the group, not by the personal mailbox.
 * Counting it as self-sent would address the reply to the user instead of the
 * group and answer from the group's identity instead of the personal one.
 */
export function selfSentAddresses(
  ownEmails: string[],
  { sharedMailboxEmail, groupEmails = [] }: { sharedMailboxEmail?: string; groupEmails?: string[] } = {},
): string[] {
  if (sharedMailboxEmail) return [sharedMailboxEmail];
  const groups = new Set(groupEmails.map(comparableAddress));
  return ownEmails.filter((email) => !groups.has(comparableAddress(email)));
}

/**
 * Is this a message the user themself sent? True when the From address is one
 * of their own identities - the case that shows up when browsing a thread and
 * replying to your own last message.
 */
export function isSelfSent(source: ReplySource | undefined, ownEmails: string[]): boolean {
  return isOwnAddress(source?.from?.[0]?.email, ownEmails);
}

/** Every address once, ignoring case: first within To, then Cc without those already in To. */
function withoutRepeats({ to, cc }: ReplyRecipientsResult): ReplyRecipientsResult {
  const seen = new Set<string>();
  const once = (list: ReplyAddress[]) => list.filter(({ email }) => {
    const key = comparableAddress(email ?? '');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { to: once(to), cc: once(cc) };
}

/**
 * Work out the To/Cc a reply should open with.
 *
 * Normal case: reply goes to the Reply-To header if the original carried one,
 * else to From (RFC 5322). Reply-all adds the other original recipients,
 * minus the user's own addresses.
 *
 * Self-sent case (#703): replying to your own message inside a thread must
 * continue the conversation, not mail yourself. Gmail and Thunderbird address
 * the reply to the message's original recipients instead, so that's what we do
 * - the original To for reply, plus the original Cc for reply-all. Those
 * addresses were the user's own choice, so they're kept verbatim (no self-
 * filtering) and the Reply-To header is ignored, since answering your own
 * Reply-To would land the mail back in your inbox again.
 *
 * A self-sent message with no visible recipients (Bcc-only) has nothing to
 * continue to, so it falls back to the normal behaviour.
 *
 * `selfSentEmails` decides what counts as "self-sent" and defaults to
 * `ownEmails`. With several connected accounts, `ownEmails` holds every
 * account's addresses (so reply-all still drops all of them), but a message
 * one of those accounts sent to another is a received message for the
 * account it landed in: pass only that account's addresses here, or the
 * reply goes back to the original To - the account itself.
 *
 * `groupEmails` are the addresses of the user's group identities: a group
 * mailbox the server gives every member an identity for. Reply-all keeps
 * them in To/Cc, because the group's other members are meant to receive the
 * answer (#2514). They still count as own for "self-sent" and Reply-To.
 */
export function buildReplyRecipients(
  source: ReplySource | undefined,
  mode: 'reply' | 'replyAll',
  ownEmails: string[],
  selfSentEmails: string[] = ownEmails,
  groupEmails: string[] = [],
): ReplyRecipientsResult {
  if (!source) return { to: [], cc: [] };

  const withEmail = (list: ReplyAddress[] | undefined) => (list ?? []).filter((r) => Boolean(r.email));

  const replyToList = withEmail(source.replyToAddresses);
  const externalReplyTo = replyToList.filter((r) => !isOwnAddress(r.email, ownEmails));

  if (!externalReplyTo.length && isSelfSent(source, selfSentEmails)) {
    const originalTo = withEmail(source.to);
    if (originalTo.length > 0) {
      return withoutRepeats({
        to: originalTo,
        cc: mode === 'replyAll' ? withEmail(source.cc) : [],
      });
    }
  }

  const replyTarget = replyToList.length
    ? replyToList
    : (source.from?.[0]?.email ? [source.from[0]] : []);

  if (mode === 'reply') {
    return withoutRepeats({ to: replyTarget, cc: [] });
  }

  const others = (list: ReplyAddress[] | undefined) =>
    withEmail(list).filter((r) => !isOwnAddress(r.email, ownEmails) || isOwnAddress(r.email, groupEmails));

  return withoutRepeats({
    to: [...replyTarget, ...others(source.to)],
    cc: others(source.cc),
  });
}

/** Whether a reply to all goes to more people than a reply. */
export function replyAllReachesMore(source: ReplySource | undefined, ownEmails: string[], groupEmails: string[] = []): boolean {
  const count = (mode: 'reply' | 'replyAll') => {
    const { to, cc } = buildReplyRecipients(source, mode, ownEmails, ownEmails, groupEmails);
    return new Set([...to, ...cc].map(({ email }) => comparableAddress(email ?? ''))).size;
  };
  return count('replyAll') > count('reply');
}
