import type { Email } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { resolveThreadRoute } from "@/lib/thread-routing";
import { threadIdFromKey, threadKeyFor } from "@/lib/thread-utils";
import { isAggregateListView, loginClient, mailboxesInView, resolveActionClient, withOwnSource } from "@/stores/email/routing";
import type { StoreGet } from "@/stores/email/types";
import { sourceStamps } from "@/lib/source-stamps";

/**
 * All messages of a listed conversation, read from its own account.
 *
 * In aggregate views `selectedMailbox` is virtual, so the client and account
 * come from a list email of this thread (handles shared/group accounts);
 * otherwise from the selected folder, which may be a shared one (#281). The
 * key is account-scoped, so this can't pick up another account's thread with
 * the same id.
 */
export async function loadThreadEmails(get: StoreGet, client: IJMAPClient, threadKey: string): Promise<Email[]> {
  const aggregate = isAggregateListView(get);
  const threadEmail = get().emails.find(e => threadKeyFor(e) === threadKey);
  const threadId = threadEmail?.threadId ?? threadIdFromKey(threadKey);
  // A row that isn't of the open folder says its own login and account.
  const ref = threadEmail && withOwnSource(get(), threadEmail);
  const route = resolveThreadRoute({
    isUnifiedView: aggregate || ref !== threadEmail,
    ref,
    mailboxes: mailboxesInView(get()),
    selectedMailbox: get().selectedMailbox,
  });
  // The thread's own login, never another one's: thread ids repeat.
  const routed = route.clientAccountId ? loginClient(route.clientAccountId) : resolveActionClient(get, client);
  if (!routed) throw new Error('Not connected');

  const emails = await routed.getThreadEmails(threadId, route.accountId);

  // Re-stamp the source reference so actions on thread emails resolve to the
  // right account (the fetched objects don't carry it).
  if (aggregate && threadEmail) {
    for (const e of emails) Object.assign(e, sourceStamps(threadEmail));
  }
  return emails;
}
