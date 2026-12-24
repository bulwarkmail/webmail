import { KEYWORD_SEEN } from "@/lib/jmap/patch-pointer";
import type { Email } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { emailKeyFor } from "@/lib/thread-utils";
import { resolveEmailActionContext } from "@/stores/email/routing";
import { resolveSelectedEmails } from "@/stores/email/source-batches";
import type { CrossAccountMoveReceipt, EmailRestoreBatch, EmailRestorePoint, StoreGet } from "@/stores/email/types";

/** The restore point a receipt's message had before it left its account. */
export function receiptPoint(receipt: CrossAccountMoveReceipt, batches: EmailRestoreBatch[]): EmailRestorePoint | undefined {
  for (const batch of batches) {
    if ((batch.accountId ?? batch.client.getAccountId()) !== receipt.sourceJmapAccountId) continue;
    const point = batch.points.find((candidate) => candidate.id === receipt.sourceEmailId);
    if (point) return point;
  }
  return undefined;
}

/** All original memberships and read state, with the owning server's folder ids. */
export function emailRestorePoint(email: Email, accountId?: string): EmailRestorePoint {
  const prefix = accountId ? `${accountId}:` : null;
  return {
    id: email.id,
    mailboxIds: Object.fromEntries(Object.entries(email.mailboxIds ?? {}).filter(([, inIt]) => inIt)
      .map(([id]) => [prefix && id.startsWith(prefix) ? id.slice(prefix.length) : id, true])),
    seen: !!email.keywords?.[KEYWORD_SEEN],
  };
}

/**
 * Where `emails` are now, so the toast's Undo can put them back after a
 * delete to Trash, an archive, a move or "remove from folder". Taken before
 * the action, routed the way the action is (resolveEmailActionContext).
 * `source`: the client and JMAP account (undefined: the client's own) of
 * messages read outside the list (EmailActionSource), whatever is listed.
 * `spam`: the action marks the mail as spam or not spam, and Undo takes that back too.
 */
export function restoreBatchesFor(get: StoreGet, emails: Email[], client: IJMAPClient, source?: { client: IJMAPClient; accountId?: string }, { spam = false }: { spam?: boolean } = {}): EmailRestoreBatch[] {
  const batches: EmailRestoreBatch[] = [];
  for (const email of emails) {
    if (!email.mailboxIds) continue;
    let context: Pick<ReturnType<typeof resolveEmailActionContext>, 'client' | 'accountId'>;
    try {
      context = source ? { client: source.client, accountId: source.accountId } : resolveEmailActionContext(get, email, client);
    } catch {
      continue;
    }
    const point = emailRestorePoint(email, context.accountId);
    if (spam) point.spam = { $junk: !!email.keywords?.$junk, $notjunk: !!email.keywords?.$notjunk };
    if (Object.keys(point.mailboxIds).length === 0) continue;
    let batch = batches.find(b => b.client === context.client && b.accountId === context.accountId);
    if (!batch) {
      batch = { client: context.client, accountId: context.accountId, points: [] };
      batches.push(batch);
    }
    if (!batch.points.some(p => p.id === email.id)) batch.points.push(point);
    batch.messages = { ...batch.messages, [email.id]: { key: emailKeyFor(email), subject: email.subject } };
  }
  return batches;
}

/** restoreBatchesFor the selected messages, taken before a batch action. */
export function restoreBatchesForSelection(get: StoreGet, client: IJMAPClient): EmailRestoreBatch[] {
  return restoreBatchesFor(get, resolveSelectedEmails(get()), client);
}
