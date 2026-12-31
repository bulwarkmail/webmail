import { onAccountRemoved } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import type { ComposerDraftData } from '@/components/email/email-composer';
import type { Email, SendEmailResult } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { EmailWriteSource, PendingUndoSend } from '@/stores/email/types';
import { isUndoWindow } from '@/lib/held-send';
import type { ReplyAnswer } from './composer-send-options';
import { forgetHeldAnswer, rememberHeldAnswer, type HeldAnswer } from './held-answers';

/** The message a composer answers and where it is; `email` is that message as it was open. */
export type AnsweredMessage = { emailId: string; source?: EmailWriteSource; email?: Email };

/** What waits with a send in its Undo window (mail-p2-8). */
export type HeldSendExtras = {
  /** Marks the answered message; runs once the message really goes. */
  answer?: () => Promise<void>;
  /** What `answer` flags, kept for this tab so a reload still flags it (held-answers.ts). */
  answerFor?: Pick<HeldAnswer, 'answer' | 'sent'>;
  /** Tells plugins the send went; `scheduledFor` when it goes later instead. */
  announce?: (submissionId: string, scheduledFor?: string) => void;
  origin?:
    // `key`: the open message's key in its quick reply box (messageKeyOf), for Undo to find that box.
    | { kind: 'quick-reply'; emailId: string; text: string; key?: string; answers?: ReplyAnswer }
    | { kind: 'composer'; state: ComposerDraftData; answers?: AnsweredMessage };
};

// A tab can close and the client can reconnect before the mail page
// handles Undo. Only the login and owner are stable across that interval.
type Submission = Pick<PendingUndoSend, 'submissionId' | 'submissionAccountId' | 'localAccountId'>;
type Entry = { extras: HeldSendExtras; stop: () => void; paused?: boolean; expired?: boolean };
const holds = new Map<string, Entry>();
const logins = new WeakMap<IJMAPClient, string>();

export function sendingLogin(client: IJMAPClient) {
  const auth = useAuthStore.getState();
  const login = auth.client === client ? auth.activeAccountId
    : [...auth.getAllConnectedClients()].find(([, candidate]) => candidate === client)?.[0];
  if (login) logins.set(client, login);
  return login ?? logins.get(client);
}

function keyOf(client: IJMAPClient | undefined, send: Submission) {
  const login = send.localAccountId ?? (client && sendingLogin(client));
  return JSON.stringify([login, send.submissionAccountId, send.submissionId]);
}

export function heldSend(client: IJMAPClient | undefined, send: Submission) {
  return holds.get(keyOf(client, send))?.extras;
}

export function pauseHeldSend(client: IJMAPClient | undefined, send: Submission, pause: boolean) {
  const held = holds.get(keyOf(client, send));
  if (!held) return;
  held.paused = pause;
  if (!pause && held.expired) releaseHeldSend(client, send);
}

export function takeHeldSend(client: IJMAPClient | undefined, send: Submission) {
  const key = keyOf(client, send);
  const entry = holds.get(key);
  entry?.stop();
  return entry?.extras;
}

export function releaseHeldSend(client: IJMAPClient | undefined, send: Submission) {
  const held = takeHeldSend(client, send);
  void held?.answer?.();
  held?.announce?.(send.submissionId);
}

function schedule(send: Submission, sendAt: string, extras: HeldSendExtras) {
  const key = keyOf(undefined, send);
  const existing = holds.get(key);
  const answerFor = extras.answerFor;
  if (answerFor) rememberHeldAnswer({ key, sendAt, ...answerFor });
  if (existing) {
    Object.assign(existing.extras, extras);
    return;
  }
  const timer = setTimeout(() => {
    if (holds.get(key) !== entry) return;
    if (entry.paused) entry.expired = true;
    else releaseHeldSend(undefined, send);
  }, Math.max(Date.parse(sendAt) - Date.now(), 0));
  const unsubscribe = send.localAccountId ? onAccountRemoved(login => {
    if (login === send.localAccountId) entry.stop();
  }) : undefined;
  const entry: Entry = { extras, stop() {
    clearTimeout(timer);
    unsubscribe?.();
    holds.delete(key);
    forgetHeldAnswer(key);
  } };
  holds.set(key, entry);
}

export function replaceHeldSend(client: IJMAPClient, send: Submission, submissionId: string, sendAt: string, scheduledByUser = false) {
  const extras = takeHeldSend(client, send);
  if (!extras) return;
  // A picked time ends Undo. Restoring a failed reschedule can still
  // put the original hold back under a different submission id.
  if (scheduledByUser || !isUndoWindow(sendAt)) {
    void extras.answer?.();
    extras.announce?.(submissionId, sendAt);
    return;
  }
  schedule({ ...send, localAccountId: send.localAccountId ?? sendingLogin(client), submissionId }, sendAt, extras);
}

export function holdSend(client: IJMAPClient | undefined, result: SendEmailResult, extras: HeldSendExtras): boolean {
  if (!result.scheduled || result.scheduledByUser || !result.emailSubmissionId || !result.sendAt || !isUndoWindow(result.sendAt)) return false;
  schedule({ submissionId: result.emailSubmissionId, submissionAccountId: result.submissionAccountId,
    localAccountId: client && sendingLogin(client) }, result.sendAt, extras);
  return true;
}

export function resetHeldSends() {
  for (const entry of holds.values()) entry.stop();
}
