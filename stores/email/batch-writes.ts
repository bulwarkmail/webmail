import { KEYWORD_SEEN } from "@/lib/jmap/patch-pointer";
import { setForThisLogin } from "@/stores/email/list-requests";
import type { Email, Mailbox } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { emailHooks } from "@/lib/plugin-hooks";
import { jmapErrorFailedIds } from "@/lib/jmap/core/errors";
import { emailKeyFor } from "@/lib/thread-utils";
import { useAuthStore } from "@/stores/auth-store";
import { applyBatchMailboxCounterUpdate, knownMessages, movedCounts } from "@/stores/email/counters";
import { findRoleMailbox } from "@/stores/email/moves";
import { isMergedList, mailboxesInView, resolveEmailActionContext } from "@/stores/email/routing";
import { resolveSelectedEmails } from "@/stores/email/source-batches";
import type { StoreGet, StoreSet } from "@/stores/email/types";
import { messagesMatcher } from "@/stores/email/row-patches";

/**
 * Mark every unread message matching `filter` read. The server-side bulk
 * call doesn't say which messages it touched, so when a plugin listens the
 * ids are listed first, plugins are asked once, and told afterwards.
 * Resolves null when a plugin said no.
 */
export async function markReadAskingPlugins(
  client: IJMAPClient,
  filter: Record<string, unknown>,
  accountId: string | undefined,
  bulk: (client: IJMAPClient) => Promise<number>,
): Promise<number | null> {
  const asks = emailHooks.onBeforeEmailReadStateChange.size > 0;
  const tells = emailHooks.onEmailReadStateChange.size > 0;
  if (!asks && !tells) return bulk(client);
  const unread = await client.queryEmailFields({ ...filter, notKeyword: KEYWORD_SEEN }, [], accountId, Number.MAX_SAFE_INTEGER);
  const emailIds = unread.map(e => String(e.id));
  if (emailIds.length === 0) return 0;
  if (asks && !(await emailHooks.onBeforeEmailReadStateChange.intercept({ emailIds, read: true }))) return null;
  try {
    await client.batchMarkAsRead(emailIds, true, accountId);
  } catch (error) {
    // The pages written before the failure stay read: plugins hear of those.
    const failedIds = jmapErrorFailedIds(error);
    const failed = failedIds ? new Set(failedIds) : null;
    const written = failed ? emailIds.filter(id => !failed.has(id)) : [];
    if (written.length > 0) void emailHooks.onEmailReadStateChange.emit({ emailIds: written, read: true });
    throw error;
  }
  void emailHooks.onEmailReadStateChange.emit({ emailIds, read: true });
  return emailIds.length;
}

/**
 * Batch spam / not-spam. Each message is routed like the single-message
 * action: through its own account's client, to that account's junk or inbox.
 * The batch used to send everything through the active client to the selected
 * folder's account, so in unified, tag and search views it either failed for
 * other accounts or returned early while the caller showed a success toast.
 *
 * Throws when any message could not be moved; the ones that were moved still
 * leave the list.
 */
export async function runBatchSpamAction(
  get: StoreGet,
  set: StoreSet,
  client: IJMAPClient,
  emailIds: string[],
  role: 'junk' | 'inbox',
  run: (actionClient: IJMAPClient, email: Email, accountId: string | undefined, destination: Mailbox | undefined) => Promise<void>,
  arrivesUnread: (email: Email) => boolean,
  keys?: Set<string>,
): Promise<boolean> {
  // The answer is about this login: after an account switch it touches nothing.
  const write = setForThisLogin(set);
  // Act on the named or selected emails themselves: bare ids collide across accounts,
  // so looking them up in the list could pick another account's namesake.
  const state = get();
  const targets = keys
    ? resolveSelectedEmails({ ...state, selectedEmailKeys: keys })
    : (() => {
        const wanted = new Set(emailIds);
        const selected = resolveSelectedEmails(state).filter(e => wanted.has(e.id));
        return selected.length > 0 ? selected : state.emails.filter(e => wanted.has(e.id));
      })();
  if (targets.length === 0) {
    throw new Error('Emails not found');
  }
  // Outside a list that mixes accounts the viewed folder names the account of
  // its unstamped rows. Throw rather than guess when it is gone: the caller
  // reports the mail as moved. (#695)
  if (role === 'junk' && !isMergedList(state) && targets.some(e => !e.sourceAccountId)
    && !mailboxesInView(get()).some(m => m.id === state.selectedMailbox)) {
    throw new Error('Mailbox not found - cannot mark as spam');
  }
  const spam = role === 'junk';
  if (emailHooks.onBeforeEmailSpamToggle.size > 0
    && !(await emailHooks.onBeforeEmailSpamToggle.intercept({ emailIds: [...new Set(targets.map(e => e.id))], spam }))) {
    return false;
  }

  const destinationByKey = new Map<string, string | undefined>();
  const failures: unknown[] = [];
  for (const email of targets) {
    // A message of a login that is gone stays where it is: another login's
    // client would write to a server where its id names another message.
    if (email.sourceAccountId && email.sourceClientAccountId
      && !useAuthStore.getState().getClientForAccount(email.sourceClientAccountId)) {
      failures.push(new Error('Not connected'));
      continue;
    }
    const { client: actionClient, mailboxes, accountId } = resolveEmailActionContext(get, email, client);
    const destination = findRoleMailbox(mailboxes, role, accountId);
    if (!destination && role === 'inbox') {
      failures.push(new Error('Inbox not found'));
      continue;
    }
    try {
      await run(actionClient, email, accountId, destination);
      destinationByKey.set(emailKeyFor(email), destination?.id);
    } catch (error) {
      failures.push(error);
    }
  }

  if (destinationByKey.size > 0) {
    const moved = targets.filter(e => destinationByKey.has(emailKeyFor(e)));
    const movedKeys = new Set(moved.map(emailKeyFor));
    write(s => {
      // Counters change in the email's own account list (#281).
      const patch = applyBatchMailboxCounterUpdate(s, moved, (mb, group) =>
        movedCounts(group, e => destinationByKey.get(emailKeyFor(e)), arrivesUnread, undefined, knownMessages(s))(mb));
      const isMoved = messagesMatcher(moved);
      return {
        emails: s.emails.filter(e => !isMoved(e)),
        selectedEmail: s.selectedEmail && isMoved(s.selectedEmail) ? null : s.selectedEmail,
        selectedEmailKeys: keys ? new Set([...s.selectedEmailKeys].filter(k => !movedKeys.has(k))) : new Set(),
        ...patch,
      };
    });
    void emailHooks.onEmailSpamToggle.emit({ emailIds: [...new Set(moved.map(e => e.id))], spam });
  }

  if (failures.length > 0) {
    console.error(`Batch ${role === 'junk' ? 'mark as spam' : 'not spam'} failed for ${failures.length} of ${targets.length} emails:`, failures);
    throw failures[0] instanceof Error ? failures[0] : new Error('Batch spam action failed');
  }
  return true;
}
