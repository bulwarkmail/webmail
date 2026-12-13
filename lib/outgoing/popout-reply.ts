'use client';

import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { clientForLogin } from '@/lib/login-client';
import { openPopoutChannel, type PopoutMessage, type PopoutSentNotice } from '@/lib/popout/channel';
import { useAuthStore } from '@/stores/auth-store';
import type { EmailWriteSource } from '@/stores/email/types';
import { holdSend, markOriginal, takeHeldSend } from './held-sends';

export interface HeldReplyNotice extends PopoutSentNotice {
  sourceEmailId?: string;
  sourceEmailSource?: EmailWriteSource;
  sourceLogin?: string | null;
  keyword?: '$answered' | '$forwarded';
  submissionAccountId?: string;
}

// The main window that acknowledged this send owns the flag. The pop-out
// still owns the countdown and may disappear without any further notice.
export function holdPopoutReply(notice: HeldReplyNotice, active: IJMAPClient) {
  const { sourceEmailId, sourceEmailSource, keyword } = notice;
  if (!sourceEmailId || (keyword !== '$answered' && keyword !== '$forwarded')) return;
  const sender = clientForLogin(notice.accountId, active);
  const reader = clientForLogin(notice.sourceLogin ?? notice.accountId, active);
  if (!sender || !reader) return;
  holdSend(sender, {
    scheduled: true, emailSubmissionId: notice.heldSubmissionId,
    submissionAccountId: notice.submissionAccountId, sendAt: notice.releasesAt,
  }, { answer: () => markOriginal(reader, sourceEmailId, keyword, sourceEmailSource) });
}

type UndoNotice = Extract<PopoutMessage, { type: 'mail-changed' }> & {
  cancelledSubmissionId?: string;
  submissionAccountId?: string;
};

// Broadcast to every main window. Only the one that claimed the send
// has work to cancel, but all of them need to refresh the list.
export function announceUndoneHold(accountId: string | null, held: NonNullable<PopoutSentNotice['pendingUndoSend']>) {
  const notice: UndoNotice = {
    type: 'mail-changed', accountId, cancelledSubmissionId: held.submissionId,
    submissionAccountId: held.submissionAccountId,
  };
  const channel = openPopoutChannel(() => {});
  channel?.post(notice);
  channel?.close();
}

export function cancelPopoutReply(notice: UndoNotice) {
  if (!notice.cancelledSubmissionId) return;
  const sender = clientForLogin(notice.accountId, useAuthStore.getState().client);
  if (sender) takeHeldSend(sender, {
    submissionId: notice.cancelledSubmissionId, submissionAccountId: notice.submissionAccountId,
  });
}
