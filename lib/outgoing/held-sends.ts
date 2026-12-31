'use client';

import { useTranslations } from 'next-intl';
import type { SendEmailResult } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { EmailWriteSource, PendingUndoSend } from '@/stores/email/types';
import { holdSend, sendingLogin, type HeldSendExtras } from './held-registry';
import type { ReplyAnswer } from './composer-send-options';
import { runArchiveAfterReply, type ArchiveAfterReply } from '@/lib/archive-after-reply';
import { toastWithUndo, undoLabels, undoMoveAction } from '@/lib/email-action-toast';
import { debug } from '@/lib/debug';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { toast } from '@/stores/toast-store';
import { stripMessageIdBrackets } from '@/lib/email-threading';

/**
 * Which held send a pending Undo is: the same submission id can stand for
 * another send under another login or JMAP owner.
 */
export function heldSendKey({ localAccountId, submissionAccountId, submissionId }: Pick<PendingUndoSend, 'localAccountId' | 'submissionAccountId' | 'submissionId'>) {
  return JSON.stringify([localAccountId ?? null, submissionAccountId ?? null, submissionId]);
}

export function replyKeyword(mode: string) {
  if (mode === 'reply' || mode === 'replyAll') return '$answered';
  if (mode === 'forward') return '$forwarded';
}

/**
 * What a send carries of the message it answers, for the offline outbox to
 * flag once it delivers it: the login and account it is in, fixed now.
 */
export function replyAnswer(emailId: string | undefined, mode: string, source: EmailWriteSource | undefined): ReplyAnswer | undefined {
  const keyword = replyKeyword(mode);
  if (!emailId || !keyword) return undefined;
  const login = source?.clientAccountId ?? useAuthStore.getState().activeAccountId ?? undefined;
  return { emailId, keyword, ...(login ? { login } : {}), ...(source?.accountId ? { accountId: source.accountId } : {}) };
}

// Flags the message a reply or forward answered, in that message's own
// account, so the flag lands on shared and group mail too (#281). Not for a
// send kept in the offline outbox: it flags the message once it delivers
// the reply (`replyAnswer`).
export async function markOriginal(client: IJMAPClient, emailId: string, keyword: '$answered' | '$forwarded', source: EmailWriteSource | undefined, result?: SendEmailResult) {
  if (result?.queued) return;
  try {
    await useEmailStore.getState().markEmailKeyword(client, emailId, keyword, source);
  } catch (e) {
    debug.error(`Failed to set ${keyword} keyword:`, e);
  }
}

/**
 * Flags the message a sent reply draft answers: the one it was opened with
 * (`answers`), else the one its In-Reply-To names.
 */
export async function markAnsweredByDraft(
  client: IJMAPClient,
  sendClient: IJMAPClient,
  result: SendEmailResult,
  { answers, inReplyTo, localAccountId }: { answers?: ReplyAnswer; inReplyTo?: readonly string[]; localAccountId?: string },
): Promise<void> {
  if (!answers) return markAnsweredByInReplyTo(sendClient, result, inReplyTo, localAccountId);
  return markOriginal(client, answers.emailId, answers.keyword, { clientAccountId: answers.login, accountId: answers.accountId }, result);
}

/**
 * Flags the parent message with `$answered` when sending a reply draft that
 * carries `inReplyTo` without a local `originalEmailId` (e.g. a draft created
 * by another JMAP/IMAP client, #985). Looks up the sent message's thread in
 * its own account and requires a unique exact `messageId` match; skips
 * ambiguous or missing matches.
 */
export async function markAnsweredByInReplyTo(
  sendClient: IJMAPClient,
  result: SendEmailResult,
  inReplyTo: readonly string[] | undefined,
  localAccountId?: string,
): Promise<void> {
  if (result.queued || !result.emailId || !inReplyTo?.length) return;
  const targets = new Set(inReplyTo.map(stripMessageIdBrackets).filter(Boolean));
  if (targets.size === 0) return;

  const ownerAccountId = result.emailAccountId;
  try {
    const [sent] = await sendClient.getEmailFields([result.emailId], ['threadId', 'keywords'], ownerAccountId);
    const sentKeywords = sent?.keywords as Record<string, boolean> | undefined;
    const threadId = typeof sent?.threadId === 'string' && sent.threadId ? sent.threadId : undefined;
    if (!sent || sentKeywords?.$draft || !threadId) return;

    const thread = await sendClient.getThread(threadId, ownerAccountId);
    const candidateIds = (thread?.emailIds ?? []).filter((id) => id !== result.emailId);
    if (candidateIds.length === 0) return;

    const candidates = await sendClient.getEmailFields(candidateIds, ['id', 'messageId', 'keywords'], ownerAccountId);
    const matches = candidates.filter((candidate) => {
      const keywords = candidate.keywords as Record<string, boolean> | undefined;
      if (keywords?.$draft) return false;
      const messageIds = candidate.messageId as string[] | null | undefined;
      return Array.isArray(messageIds) && messageIds.some((mid) => typeof mid === 'string' && targets.has(stripMessageIdBrackets(mid)));
    });
    if (matches.length !== 1 || typeof matches[0].id !== 'string') return;

    const login = localAccountId ?? sendingLogin(sendClient);
    const auth = useAuthStore.getState();
    const resolvedLogin = login && (auth.getClientForAccount(login) || (login === auth.activeAccountId && auth.client))
      ? login
      : undefined;
    const accountId = ownerAccountId && ownerAccountId !== sendClient.getAccountId?.() ? ownerAccountId : undefined;
    const source: EmailWriteSource | undefined = resolvedLogin || accountId
      ? { ...(resolvedLogin ? { clientAccountId: resolvedLogin } : {}), ...(accountId ? { accountId } : {}) }
      : undefined;
    await markOriginal(sendClient, matches[0].id, '$answered', source, result);
  } catch (e) {
    debug.error('Failed to mark original answered by In-Reply-To:', e);
  }
}

export function useReplySettlement() {
  const t = useTranslations();
  const undo = undoLabels(useTranslations('notifications'));
  // "Archive after replying", once the reply has gone, with Undo in its toast.
  // No "Confirm before archiving": the user asked for it with the setting,
  // and after an Undo window the dialog would come up in the middle of
  // whatever they do by then.
  type ArchivePlan = ArchiveAfterReply | (() => Promise<ArchiveAfterReply | null>);
  const archiveAfterReply = async (archive: ArchivePlan) => {
    try {
      const plan = typeof archive === 'function' ? await archive() : archive;
      if (!plan) return;
      const restore = await runArchiveAfterReply(useEmailStore.getState, plan, useAuthStore.getState().client);
      if (restore) toastWithUndo(t('mail_list_extra.archived'), undoMoveAction(useEmailStore.getState, plan.client, restore, undo));
    } catch (error) {
      debug.error('Archive after replying failed:', error);
      toast.error(t('notifications.error_archiving'), error instanceof Error ? error.message : undefined);
    }
  };
  // What waits for a reply to really go (mail-p2-8): `answer` (the flag),
  // then "Archive after replying". Before the scheduled return, so a delayed
  // send is flagged too (#985); in its Undo window it waits with the send.
  return async function settleReply(
    client: IJMAPClient,
    result: SendEmailResult,
    answer: () => Promise<void>,
    archivePlan: ArchivePlan | null,
    origin?: HeldSendExtras['origin'],
    /** What `answer` flags, so a reload during the Undo window still flags it. */
    target?: ReplyAnswer,
  ) {
    // Kept in the offline outbox: the reply hasn't gone, so the original stays.
    if (archivePlan && result.queued) toast.info(t('email_composer.archive_after_reply_queued'));
    const settle = async () => {
      await answer();
      if (archivePlan && !result.queued) await archiveAfterReply(archivePlan);
    };
    const answerFor = target && result.emailId
      ? { answer: target, sent: { emailId: result.emailId, login: sendingLogin(client), ...(result.emailAccountId ? { accountId: result.emailAccountId } : {}) } }
      : undefined;
    if (!holdSend(client, result, { answer: settle, origin, ...(answerFor ? { answerFor } : {}) })) await settle();
  };
}
