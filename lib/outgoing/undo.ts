import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { answerFor, call, jmapErrorType, resultOf } from '@/lib/jmap/core';
import { cancelAnnouncedSend, pauseAnnouncedSend } from '@/lib/plugin-after-send';
import { SendCancelledCleanupError, cancelFailureToast } from '@/lib/send-failure-message';
import { pauseHeldSend, takeHeldSend } from './held-registry';

export class UnconfirmedCancellation extends Error {}

export class CancelledCopyError extends SendCancelledCleanupError {
  constructor(step: 'restore' | 'remove', reason: unknown, readonly folders: string[]) {
    super(step, reason);
  }
}

export function undoFailureToast(...args: Parameters<typeof cancelFailureToast>) {
  const [error, t] = args;
  if (error instanceof CancelledCopyError) {
    return { title: t('send_cancelled'), message: error.folders.join(', ') || undefined };
  }
  return cancelFailureToast(...args);
}

async function readStatus(client: IJMAPClient, id: string, accountId?: string) {
  try {
    const response = await client.requestNetworkOnly([call('EmailSubmission/get', {
      accountId: accountId ?? client.getAccountId(), ids: [id], properties: ['id', 'undoStatus'],
    })]);
    const list = resultOf(answerFor(response, '0'), 'EmailSubmission/get')?.list;
    if (Array.isArray(list)) return list.find(item => item.id === id)?.undoStatus;
  } catch {
    // The failed read cannot settle the original write.
  }
}

export async function cancelHeldSubmission(client: IJMAPClient, submissionId: string, submissionAccountId?: string) {
  const send = { submissionId, submissionAccountId };
  pauseHeldSend(client, send, true);
  pauseAnnouncedSend(submissionId, true, submissionAccountId);
  try {
    await client.cancelEmailSubmission(submissionId, submissionAccountId);
  } catch (error) {
    const status = jmapErrorType(error) ? 'refused' : await readStatus(client, submissionId, submissionAccountId);
    if (status === 'refused' || status === 'pending' || status === 'final') {
      pauseHeldSend(client, send, false);
      pauseAnnouncedSend(submissionId, false, submissionAccountId);
      throw error;
    }
    if (status !== 'canceled') {
      takeHeldSend(client, send);
      cancelAnnouncedSend(submissionId, submissionAccountId);
      throw new UnconfirmedCancellation(error instanceof Error ? error.message : undefined, { cause: error });
    }
  }
  takeHeldSend(client, send);
  cancelAnnouncedSend(submissionId, submissionAccountId);
}
