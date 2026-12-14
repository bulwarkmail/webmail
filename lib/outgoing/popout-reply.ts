'use client';

import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { clientForLogin } from '@/lib/login-client';
import { openPopoutChannel, type PopoutMessage, type PopoutSentNotice } from '@/lib/popout/channel';
import { useAuthStore } from '@/stores/auth-store';
import type { EmailWriteSource } from '@/stores/email/types';
import { markOriginal } from './held-sends';
import { holdSend, pauseHeldSend, takeHeldSend } from './held-registry';

export interface HeldReplyNotice extends PopoutSentNotice {
  sourceEmailId?: string;
  sourceEmailSource?: EmailWriteSource;
  sourceLogin?: string | null;
  keyword?: '$answered' | '$forwarded';
  submissionAccountId?: string;
}

// The main window that took the flag on owns it. The pop-out still owns
// the countdown and may disappear without any further notice. False when
// this window has no client for the sending or the reading login: the
// pop-out then writes the flag itself.
export function holdPopoutReply(notice: HeldReplyNotice, active: IJMAPClient): boolean {
  const { sourceEmailId, sourceEmailSource, keyword } = notice;
  if (!sourceEmailId || (keyword !== '$answered' && keyword !== '$forwarded')) return false;
  const sender = clientForLogin(notice.accountId, active);
  const reader = clientForLogin(notice.sourceLogin ?? notice.accountId, active);
  if (!sender || !reader) return false;
  holdSend(sender, {
    scheduled: true, emailSubmissionId: notice.heldSubmissionId,
    submissionAccountId: notice.submissionAccountId, sendAt: notice.releasesAt,
  }, { answer: () => markOriginal(reader, sourceEmailId, keyword, sourceEmailSource) });
  return true;
}

type UndoNotice = Extract<PopoutMessage, { type: 'mail-changed' }> & {
  cancelledSubmissionId?: string;
  checkingSubmissionId?: string;
  paused?: boolean;
  submissionAccountId?: string;
};

// Broadcast to every main window. Only the one that claimed the send
// has work to cancel, but all of them need to refresh the list.
export function announceUndoneHold(accountId: string | null, held: NonNullable<PopoutSentNotice['pendingUndoSend']>, paused?: boolean) {
  const notice: UndoNotice = {
    type: 'mail-changed', accountId,
    ...(paused === undefined ? { cancelledSubmissionId: held.submissionId } : { checkingSubmissionId: held.submissionId, paused }),
    submissionAccountId: held.submissionAccountId,
  };
  const channel = openPopoutChannel(() => {});
  channel?.post(notice);
  channel?.close();
}

export function cancelPopoutReply(notice: UndoNotice) {
  const submissionId = notice.cancelledSubmissionId ?? notice.checkingSubmissionId;
  if (!submissionId) return;
  const sender = clientForLogin(notice.accountId, useAuthStore.getState().client);
  if (!sender) return;
  const send = { submissionId, submissionAccountId: notice.submissionAccountId };
  if (notice.cancelledSubmissionId) takeHeldSend(sender, send);
  else pauseHeldSend(sender, send, !!notice.paused);
}
