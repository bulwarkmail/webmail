'use client';

import { useTranslations } from 'next-intl';
import type { ComposerDraftData } from '@/components/email/email-composer';
import type { SendEmailResult } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { EmailWriteSource, PendingUndoSend } from '@/stores/email/types';
import { isUndoWindow } from '@/lib/held-send';
import { runArchiveAfterReply, type ArchiveAfterReply } from '@/lib/archive-after-reply';
import { toastWithUndo, undoLabels, undoMoveAction } from '@/lib/email-action-toast';
import { debug } from '@/lib/debug';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { toast } from '@/stores/toast-store';

/** What waits with a send in its Undo window (mail-p2-8). */
export type HeldSendExtras = {
  /** Marks the answered message; runs once the message really goes. */
  answer?: () => Promise<void>;
  origin?:
    | { kind: 'quick-reply'; emailId: string; text: string }
    | { kind: 'composer'; state: ComposerDraftData; sourceEmailId?: string };
};

// A tab can close before the mail page handles Undo. Submission ids are
// local to a login and JMAP account, including shared identities (#874).
type Submission = Pick<PendingUndoSend, 'submissionId' | 'submissionAccountId'>;
const holds = new WeakMap<IJMAPClient, Map<string, HeldSendExtras>>();

function keyOf(send: Submission) {
  return JSON.stringify([send.submissionAccountId, send.submissionId]);
}

export function takeHeldSend(client: IJMAPClient, send: Submission) {
  const registry = holds.get(client);
  const key = keyOf(send);
  const held = registry?.get(key);
  registry?.delete(key);
  return held;
}

export function releaseHeldSend(client: IJMAPClient, send: Submission) {
  void takeHeldSend(client, send)?.answer?.();
}

export function holdSend(client: IJMAPClient, result: SendEmailResult, extras: HeldSendExtras): boolean {
  if (!result.scheduled || !result.emailSubmissionId || !isUndoWindow(result.sendAt)) return false;
  const send = { submissionId: result.emailSubmissionId, submissionAccountId: result.submissionAccountId };
  const registry = holds.get(client) ?? new Map<string, HeldSendExtras>();
  holds.set(client, registry);
  const key = keyOf(send);
  registry.set(key, extras);
  setTimeout(() => {
    if (registry.get(key) === extras) releaseHeldSend(client, send);
  }, Math.max(Date.parse(result.sendAt!) - Date.now(), 0));
  return true;
}

export function replyKeyword(mode: string) {
  if (mode === 'reply' || mode === 'replyAll') return '$answered';
  if (mode === 'forward') return '$forwarded';
}

// Flags the message a reply or forward answered, in that message's own
// account, so the flag lands on shared and group mail too (#281).
export async function markOriginal(client: IJMAPClient, emailId: string, keyword: '$answered' | '$forwarded', source: EmailWriteSource | undefined) {
  try {
    await useEmailStore.getState().markEmailKeyword(client, emailId, keyword, source);
  } catch (e) {
    debug.error(`Failed to set ${keyword} keyword:`, e);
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
      const restore = await runArchiveAfterReply(plan, useAuthStore.getState().client);
      if (restore) toastWithUndo(t('mail_list_extra.archived'), undoMoveAction(plan.client, restore, undo));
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
  ) {
    // Kept in the offline outbox: the reply hasn't gone, so the original stays.
    if (archivePlan && result.queued) toast.info(t('email_composer.archive_after_reply_queued'));
    const settle = async () => {
      await answer();
      if (archivePlan && !result.queued) await archiveAfterReply(archivePlan);
    };
    if (!holdSend(client, result, { answer: settle, origin })) await settle();
  };
}
