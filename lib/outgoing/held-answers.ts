import { readStoredList, writeStoredJson } from '@/lib/stored-record';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { ReplyAnswer } from './composer-send-options';

/**
 * The answered flags waiting for a reply's Undo window, kept for this tab
 * (sessionStorage) so a reload of the page still sets them once the reply
 * has gone (#2130). Ids only: which message, which reply, which logins.
 */
export interface HeldAnswer {
  /** The held send's key in the held registry. */
  key: string;
  sendAt: string;
  answer: ReplyAnswer;
  /** The reply's copy, read back to tell a send that went from one undone. */
  sent: { emailId: string; login?: string; accountId?: string };
}

const STORAGE_KEY = 'bulwark.heldAnswers';
/** A reply is looked up this long after its hold, so the server has let it go. */
export const HELD_ANSWER_SETTLE_MS = 3000;

function isHeldAnswer(value: unknown): value is HeldAnswer {
  const entry = value as HeldAnswer | null;
  return !!entry && typeof entry.key === 'string' && !!entry.answer && !!entry.sent;
}

const read = () => readStoredList(STORAGE_KEY, isHeldAnswer, 'session');

/** Without storage a reload loses the flag. */
function write(entries: HeldAnswer[]): void {
  writeStoredJson(STORAGE_KEY, entries.length > 0 ? entries : null, 'session');
}

export function rememberHeldAnswer(entry: HeldAnswer): void {
  write([...read().filter((other) => other.key !== entry.key), entry]);
}

export function forgetHeldAnswer(key: string): void {
  const entries = read();
  if (entries.some((entry) => entry.key === key)) write(entries.filter((entry) => entry.key !== key));
}

/** What waits for a reply of one login goes on as another's (lib/offline/beside-store.ts). */
export function moveHeldAnswers(from: string, to: string): void {
  const entries = read();
  if (entries.some((entry) => entry.sent.login === from)) write(entries.map((entry) => (entry.sent.login === from ? { ...entry, sent: { ...entry.sent, login: to } } : entry)));
}

/** Not for a login that isn't here any more. */
export function forgetHeldAnswersOf(login: string): void {
  const entries = read();
  const kept = entries.filter((entry) => entry.sent.login !== login);
  if (kept.length < entries.length) write(kept);
}

let resumed = false;

/**
 * After a reload: the flags of replies whose Undo window the page left
 * running. Each is set once its reply went, and dropped when the reply came
 * back to Drafts (undone or cancelled) or can't be found. Once per page.
 */
export function resumeHeldAnswers(deps: {
  clientFor: (login: string | undefined) => IJMAPClient | null | undefined;
  mark: (answer: ReplyAnswer) => Promise<void>;
}): () => void {
  if (resumed) return () => {};
  resumed = true;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const settle = async (entry: HeldAnswer) => {
    forgetHeldAnswer(entry.key);
    const client = deps.clientFor(entry.sent.login);
    if (!client) return;
    try {
      const [copy] = await client.getEmailFields([entry.sent.emailId], ['keywords'], entry.sent.accountId);
      const keywords = copy?.keywords as Record<string, boolean> | undefined;
      if (!copy || keywords?.$draft) return;
      await deps.mark(entry.answer);
    } catch {
      // Not known whether it went: no flag rather than a wrong one.
    }
  };
  for (const entry of read()) {
    const wait = Math.max(0, Date.parse(entry.sendAt) + HELD_ANSWER_SETTLE_MS - Date.now());
    const timer = setTimeout(() => {
      timers.delete(timer);
      void settle(entry);
    }, Number.isFinite(wait) ? wait : 0);
    timers.add(timer);
  }
  return () => {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    resumed = false;
  };
}

/** Tests only. */
export function resetHeldAnswers(): void {
  resumed = false;
  write([]);
}
