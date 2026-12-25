import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Email } from '@/lib/jmap/types';
import { threadKeyFor } from '@/lib/thread-utils';
import { resolveEmailBlobContext } from '@/stores/email/routing';
import { type EmailWriteSource } from '@/stores/email/types';
import type { StoreGet, StoreSet } from '@/stores/email/types';

/**
 * After a reply went out: reads the answered message's conversation again
 * when it is expanded in the list on screen, so the reply shows there
 * without the conversation collapsing.
 *
 * The conversation is the one of the listed row that is the answered
 * message: the row with its id in the login and account the reply was
 * written to (`source`). Message and thread ids repeat across accounts and
 * logins, so a row of another account with that id is another message, and
 * its conversation is left alone. Without a source the row has to be the
 * only one with the id.
 *
 * It is read through that row's own login (its stamp, else the login
 * browsed) and account, and not at all while that login has no client.
 */
export async function refreshRepliedThread(
  get: StoreGet, set: StoreSet, emailId: string,
  source: EmailWriteSource | null | undefined,
  passedClient: IJMAPClient | null,
): Promise<void> {
  const state = get();
  const rows = state.emails.filter((row) => row.id === emailId);
  const placeOf = (row: (typeof rows)[number]) => resolveEmailBlobContext(get, row, passedClient);
  const row = source?.clientAccountId
    ? rows.find((candidate) => {
        const place = placeOf(candidate);
        const own = place.client?.getAccountId();
        return place.clientAccountId === source.clientAccountId && (place.accountId ?? own) === (source.accountId ?? own);
      })
    : rows.length === 1 ? rows[0] : undefined;
  if (!row?.threadId || !state.expandedThreadIds.has(threadKeyFor(row))) return;

  const place = placeOf(row);
  if (!place.client) return;
  // The reply is sent already: when this fails, the conversation stays as listed.
  const fetched = await place.client.getThreadEmails(row.threadId, place.accountId ?? place.client.getAccountId())
    .catch((error: unknown): Email[] => {
      console.error('Failed to read the answered conversation again:', error);
      return [];
    });
  if (fetched.length === 0) return;
  // The conversation's messages carry the row's stamps, as fetchThreadEmails
  // gives them: what is done to one of them in the expanded conversation
  // (a tag, Report spam, a move) routes by them, and Email/get returns none.
  // A row of a folder of one account has none, and its messages get none.
  const fullEmails = fetched.map((email) => ({
    ...email,
    accountId: row.accountId,
    accountLabel: row.accountLabel,
    sourceClientAccountId: row.sourceClientAccountId,
    sourceAccountId: row.sourceAccountId,
  }));
  set((current) => {
    const cache = new Map(current.threadEmailsCache);
    cache.set(threadKeyFor(row), fullEmails);
    return { threadEmailsCache: cache };
  });
}
