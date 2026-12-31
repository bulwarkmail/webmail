import type { Email, Mailbox, ScheduledEmail } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { emailHooks } from "@/lib/plugin-hooks";
import { emailKeyFor } from "@/lib/thread-utils";
import { keepOrigins } from "@/lib/mail-origin";
import { jmapIdOf } from "@/lib/unified-mailbox";
import { useAuthStore } from "@/stores/auth-store";
import { resolveEmailBlobContext } from "@/stores/email/routing";
import type { EmailStore, PendingUndoSend, ScheduledSubmissionMetadata, StoreGet } from "@/stores/email/types";
import { emailStoreIfCreated, emailStoreOf } from "@/stores/email/store-handle";
import { captureEmailListRequest } from "@/stores/email/list-requests";

export const VIRTUAL_SCHEDULED_MAILBOX_ID = '__scheduled__';

export function annotateScheduledEmails(
  get: StoreGet, emails: Email[],
  scheduledSubmissionByEmailId: Map<string, ScheduledSubmissionMetadata>
): Email[] {
  if (scheduledSubmissionByEmailId.size === 0) return emails;
  return emails.map(email => annotateScheduledEmail(get, email, scheduledSubmissionByEmailId));
}

/**
 * Key of a scheduled send in `scheduledSubmissionByEmailId`: the login and the
 * JMAP account of the message, and its id. Email ids repeat across accounts,
 * so by the bare id a row of another account got the badge, and its Send now,
 * Reschedule and Cancel acted on this message's submission.
 */
function scheduledEmailKey(clientAccountId: string | undefined, accountId: string | undefined, emailId: string): string {
  return `${clientAccountId ?? ''}|${accountId ?? ''}|${emailId}`;
}

/** The login `client` is of. */
export function loginOf(client: IJMAPClient): string | undefined {
  const auth = useAuthStore.getState();
  return [...auth.getAllConnectedClients()].find(([, c]) => c === client)?.[0] ?? auth.activeAccountId ?? undefined;
}

/** The scheduled sends `client` listed, by scheduledEmailKey. */
export function scheduledSubmissionMap(client: IJMAPClient, emails: ScheduledEmail[]): Map<string, ScheduledSubmissionMetadata> {
  const login = loginOf(client);
  return new Map(emails.map(email => [scheduledEmailKey(login, email.scheduledAccountId ?? client.getAccountId(), email.id), {
    submissionId: email.emailSubmissionId,
    sendAt: email.scheduledSendAt,
    identityId: email.scheduledIdentityId,
    undoStatus: email.scheduledUndoStatus,
    accountId: email.scheduledAccountId,
  }]));
}

export function annotateScheduledEmail(
  get: StoreGet, email: Email,
  scheduledSubmissionByEmailId: Map<string, ScheduledSubmissionMetadata>
): Email {
  // The row's login and account: its stamps, else the folder on screen.
  const { client, clientAccountId, accountId } = resolveEmailBlobContext(get, email, useAuthStore.getState().client);
  const scheduled = scheduledSubmissionByEmailId.get(scheduledEmailKey(clientAccountId, accountId ?? client?.getAccountId(), email.id));
  if (!scheduled) {
    if (email.isScheduled) {
      const copy = { ...email };
      delete copy.isScheduled;
      delete copy.scheduledSendAt;
      delete copy.emailSubmissionId;
      delete copy.scheduledIdentityId;
      delete copy.scheduledUndoStatus;
      delete copy.scheduledAccountId;
      return copy;
    }
    return email;
  }
  return {
    ...email,
    scheduledSendAt: scheduled.sendAt,
    emailSubmissionId: scheduled.submissionId,
    scheduledIdentityId: scheduled.identityId,
    scheduledUndoStatus: scheduled.undoStatus,
    scheduledAccountId: scheduled.accountId,
    isScheduled: true,
  };
}

/** How long a list waits for the plugins' onEmailsFetched before it shows its rows. */
export const LIST_HOOK_BUDGET_MS = 300;

/**
 * Fetched rows as the list shows them: as the plugins' onEmailsFetched hands
 * them back, with the scheduled sends they are.
 *
 * The list waits for the plugins at most LIST_HOOK_BUDGET_MS. Plugins slower
 * than that don't hold it: it shows the rows as the plugins done by then made
 * them (the handlers still run in their order, each on what the one before
 * made), and the rest of the chain's rows replace them when it is done, the
 * rows the list still shows as they were. A plugin that hides or replaces a
 * row then does so a moment after the list appears.
 */
export async function prepareFetchedRows(emails: Email[], get: () => EmailStore): Promise<Email[]> {
  // A late answer is for this list: once the user went to another folder or
  // search (a newer list request), it is dropped, also when they come back
  // to rows that look the same; their next fetch asks the plugins again.
  const stillThisList = captureEmailListRequest(get);
  const { value, late } = await emailHooks.onEmailsFetched.transformInTime(emails, LIST_HOOK_BUDGET_MS);
  keepOrigins(emails, value);
  const rows = annotateScheduledEmails(get, value, get().scheduledSubmissionByEmailId);
  if (late) {
    void late.then((final) => {
      keepOrigins(emails, final);
      if (stillThisList()) replaceLateRows(get, rows, annotateScheduledEmails(get, final, get().scheduledSubmissionByEmailId));
    });
  }
  return rows;
}

/**
 * The rows the plugins finished late, in place of the ones shown: only rows
 * the list still shows as they were (nothing newer from the server is
 * overwritten); a row the plugins left out goes.
 */
function replaceLateRows(get: StoreGet, shown: Email[], final: Email[]): void {
  const store = emailStoreOf(get);
  if (!store) return;
  const shownByKey = new Map(shown.map((e) => [emailKeyFor(e), e]));
  const finalByKey = new Map(final.map((e) => [emailKeyFor(e), e]));
  store.setState((state) => {
    let changed = false;
    const emails: Email[] = [];
    for (const e of state.emails) {
      const key = emailKeyFor(e);
      if (shownByKey.get(key) !== e) { emails.push(e); continue; }
      const next = finalByKey.get(key);
      if (next !== e) changed = true;
      if (next) emails.push(next);
    }
    return changed ? { emails } : state;
  });
}

/**
 * The Scheduled folder's rows as the list shows them: as the plugins'
 * onEmailsFetched hands them back within LIST_HOOK_BUDGET_MS, like every
 * other folder (prepareFetchedRows). A slower chain's rows replace the shown
 * ones when it is done, the rows the folder still shows as they were.
 */
export async function prepareScheduledRows(emails: ScheduledEmail[]): Promise<ScheduledEmail[]> {
  const { value, late } = await emailHooks.onEmailsFetched.transformInTime(emails, LIST_HOOK_BUDGET_MS);
  keepOrigins(emails, value);
  if (late) void late.then((final) => { keepOrigins(emails, final); replaceLateScheduledRows(value as ScheduledEmail[], final as ScheduledEmail[]); });
  return value as ScheduledEmail[];
}

const scheduledRowKey = (email: ScheduledEmail) => `${email.scheduledAccountId ?? ''}|${email.emailSubmissionId ?? ''}|${email.id}`;

function replaceLateScheduledRows(shown: ScheduledEmail[], final: ScheduledEmail[]): void {
  const store = emailStoreIfCreated();
  if (!store) return;
  const shownByKey = new Map(shown.map((e) => [scheduledRowKey(e), e]));
  const finalByKey = new Map(final.map((e) => [scheduledRowKey(e), e]));
  store.setState((state) => {
    let changed = false;
    const rows: ScheduledEmail[] = [];
    for (const e of state.scheduledEmails) {
      const key = scheduledRowKey(e);
      if (shownByKey.get(key) !== e) { rows.push(e); continue; }
      const next = finalByKey.get(key);
      if (next !== e) changed = true;
      if (next) rows.push(next);
    }
    return changed ? { scheduledEmails: rows } : state;
  });
}

/** One scheduled send: submission and email ids repeat across accounts. */
export function isSameScheduledSend(a: ScheduledEmail, b: ScheduledEmail): boolean {
  return a.emailSubmissionId === b.emailSubmissionId && a.scheduledAccountId === b.scheduledAccountId;
}

/** How long after an Undo send's release Scheduled is asked again, while the server still lists it. */
export const UNDO_HOLD_RECHECK_MS = [3_000, 15_000, 60_000];

/** Key of a send through `client` in `accountId` (undefined: the login's own): submission ids repeat across logins and accounts. */
export const undoHoldKey = (client: IJMAPClient, submissionId: string, accountId?: string): string =>
  JSON.stringify([loginOf(client), accountId ?? client.getAccountId?.(), submissionId]);

/**
 * The scheduled list and counts without the sends in their Undo time
 * (EmailStore.undoHolds). The count went up by one as "Sent" showed and
 * down a few seconds later; in the desktop app a pop-out's send stayed in
 * it for minutes (compose-p3-9).
 */
export function withoutUndoHolds(
  holds: ReadonlyMap<string, number>,
  emails: ScheduledEmail[],
  total: number,
  totalByAccount: Record<string, number>,
  client: IJMAPClient,
): { emails: ScheduledEmail[]; total: number; totalByAccount: Record<string, number> } {
  if (holds.size === 0) return { emails, total, totalByAccount };
  const isHeld = (email: ScheduledEmail) => holds.has(undoHoldKey(client, email.emailSubmissionId, email.scheduledAccountId));
  const held = emails.filter(isHeld);
  if (held.length === 0) return { emails, total, totalByAccount };
  const byAccount = { ...totalByAccount };
  for (const email of held) {
    const account = email.scheduledAccountId ?? client.getAccountId();
    if (byAccount[account]) byAccount[account] = Math.max(0, byAccount[account] - 1);
  }
  return {
    emails: emails.filter((email) => !isHeld(email)),
    total: Math.max(0, total - held.length),
    totalByAccount: byAccount,
  };
}

/** Whether `pending` is submission `submissionId` in `accountId` (undefined: the login's own) of the login `client` is of. */
export function isPendingSend(pending: PendingUndoSend | null, client: IJMAPClient, submissionId: string, accountId?: string): pending is PendingUndoSend {
  if (pending?.submissionId !== submissionId) return false;
  const own = client.getAccountId?.();
  return (pending.localAccountId ?? useAuthStore.getState().activeAccountId ?? undefined) === loginOf(client)
    && (pending.submissionAccountId ?? own) === (accountId ?? own);
}

/** `scheduledEmails`: what `client` listed. */
export function shouldClearPendingUndoSend(pending: PendingUndoSend | null, scheduledEmails: ScheduledEmail[], client: IJMAPClient): boolean {
  if (!pending) return false;
  const pendingSendTime = new Date(pending.sendAt).getTime();
  if (Number.isFinite(pendingSendTime) && pendingSendTime <= Date.now()) return true;
  const scheduledEmail = scheduledEmails.find(email => isPendingSend(pending, client, email.emailSubmissionId, email.scheduledAccountId));
  return scheduledEmail?.scheduledUndoStatus !== undefined && scheduledEmail.scheduledUndoStatus !== 'pending';
}

/**
 * Drafts and Sent of the account a submission belongs to. A message sent or
 * scheduled from a shared or group identity lives in that account, so
 * restoring it to Drafts must use that account's Drafts - the store's own
 * list is the login account's (plus shared mailboxes under namespaced ids).
 */
async function submissionMailboxes(
  client: IJMAPClient,
  storeMailboxes: Mailbox[],
  accountId: string | undefined,
): Promise<{ draftsMailbox?: Mailbox; sentMailbox?: Mailbox }> {
  const ownAccount = !accountId || accountId === client.getAccountId();
  const mailboxes = ownAccount
    ? (storeMailboxes.length > 0 ? storeMailboxes : await client.getMailboxes()).filter(mb => !mb.isShared)
    : await client.getMailboxes(accountId);
  return {
    draftsMailbox: mailboxes.find(mb => mb.role === 'drafts'),
    sentMailbox: mailboxes.find(mb => mb.role === 'sent'),
  };
}

/**
 * Puts a message whose send was cancelled back in Drafts, out of Sent, where
 * the send filed it as soon as the submission was created.
 *
 * `accountId` is the account the message was sent from. Mail sent from a
 * group or shared identity lives in that account, beside its submission, and
 * goes back to that account's Drafts. Email ids repeat across accounts, so the
 * user's own account may hold an unrelated message under the same id.
 */
export async function restoreSentToDraft(client: IJMAPClient, known: Mailbox[], emailId: string, accountId?: string): Promise<void> {
  const { draftsMailbox, sentMailbox } = await submissionMailboxes(client, known, accountId);
  if (!draftsMailbox) return;
  const draftsId = jmapIdOf(draftsMailbox);
  const sentId = sentMailbox?.originalId || sentMailbox?.id;
  if (accountId) {
    await client.restoreEmailToDraft(emailId, draftsId, sentId, accountId);
  } else {
    await client.restoreEmailToDraft(emailId, draftsId, sentId);
  }
}
