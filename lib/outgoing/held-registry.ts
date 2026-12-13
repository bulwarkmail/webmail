import type { ComposerDraftData } from '@/components/email/email-composer';
import type { SendEmailResult } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { PendingUndoSend } from '@/stores/email/types';
import { isUndoWindow } from '@/lib/held-send';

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


const paused = new WeakSet<HeldSendExtras>();
const expired = new WeakSet<HeldSendExtras>();

export function heldSend(client: IJMAPClient, send: Submission) {
  return holds.get(client)?.get(keyOf(send));
}

// The server can answer Undo after the timer has run. Only a definite
// refusal lets the elapsed timer finish the send.
export function pauseHeldSend(client: IJMAPClient, send: Submission, pause: boolean) {
  const held = heldSend(client, send);
  if (!held) return;
  if (pause) paused.add(held);
  else {
    paused.delete(held);
    if (expired.has(held)) releaseHeldSend(client, send);
  }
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
    if (registry.get(key) !== extras) return;
    if (paused.has(extras)) expired.add(extras);
    else releaseHeldSend(client, send);
  }, Math.max(Date.parse(result.sendAt!) - Date.now(), 0));
  return true;
}
