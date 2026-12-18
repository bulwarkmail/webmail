import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { call } from '@/lib/jmap/core/batch';
import { answerFor, resultOf } from '@/lib/jmap/core/calls';
import { jmapErrorType } from '@/lib/jmap/core/errors';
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

// The hosts can finish their UI and notify the other window as soon as
// cancellation is confirmed, even if the subsequent recovery hangs.
const confirmations = new WeakMap<object, () => void>();

export function onUndoConfirmed(pending: object, notify: () => void) {
  confirmations.set(pending, notify);
}

export function confirmUndo(pending: object) {
  const notify = confirmations.get(pending);
  confirmations.delete(pending);
  notify?.();
}

export async function cancelHeldSubmission(client: IJMAPClient, submissionId: string, submissionAccountId?: string) {
  const send = { submissionId, submissionAccountId };
  pauseHeldSend(client, send, true);
  try {
    await client.cancelEmailSubmission(submissionId, submissionAccountId);
  } catch (error) {
    const status = jmapErrorType(error) ? 'refused' : await readStatus(client, submissionId, submissionAccountId);
    if (status === 'refused' || status === 'pending' || status === 'final') {
      pauseHeldSend(client, send, false);
      throw error;
    }
    if (status !== 'canceled') {
      takeHeldSend(client, send);
      throw new UnconfirmedCancellation(error instanceof Error ? error.message : undefined, { cause: error });
    }
  }
  takeHeldSend(client, send);
}
