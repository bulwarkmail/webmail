/**
 * The send checks may run twice for one send: on the message as the user
 * finished it, and once more on what a plugin made of it. A question a check
 * asks again word for word was answered already, so the answer is used again
 * instead of asking the user twice. A question that reads differently is a
 * new one.
 *
 * A question doesn't say which message it is about. While two messages are
 * checked at once it is asked, so no answer counts for the other one.
 */

/** The parts of a confirm the user saw, and who asked. */
export interface AskedQuestion {
  pluginId: string;
  kind: string;
  title: string;
  message: string;
  items?: string[];
  detail?: string;
  confirmLabel?: string;
  link?: { url: string };
  checkbox?: { label: string };
}

interface Memory {
  answers: Map<string, unknown>;
  replaying: boolean;
}

const memories = new Set<Memory>();

const keyOf = (q: AskedQuestion) => JSON.stringify([
  q.pluginId, q.kind, q.title, q.message, q.items ?? [], q.detail ?? '', q.confirmLabel ?? '', q.link?.url ?? '', q.checkbox?.label ?? '',
]);

export interface ConfirmMemory {
  /** From here on, a question answered with yes is not asked again. Each answer counts once. */
  replay(): void;
  end(): void;
}

/** Notes the answers to the plugins' questions until `end`. */
export function rememberConfirms(): ConfirmMemory {
  const memory: Memory = { answers: new Map(), replaying: false };
  memories.add(memory);
  return {
    replay: () => { memory.replaying = true; },
    end: () => { memories.delete(memory); },
  };
}

/** Runs the check of a send that is checked once: while it runs, no answer counts for or from another send. */
export async function withOwnConfirms<T>(check: () => Promise<T>): Promise<T> {
  const memory = rememberConfirms();
  try {
    return await check();
  } finally {
    memory.end();
  }
}

/** The one send being checked, if it is one. */
const only = (): Memory | null => (memories.size === 1 ? [...memories][0] : null);

/** The answer given to this very question in the first round, when there is one. */
export function takeAnswer(question: AskedQuestion): { answer: unknown } | null {
  const memory = only();
  const key = keyOf(question);
  if (!memory?.replaying || !memory.answers.has(key)) return null;
  const answer = memory.answers.get(key);
  memory.answers.delete(key);
  return { answer };
}

/** For a question that is asked now: notes the yes to it, for the send it was asked in. */
export function answerNoter(question: AskedQuestion): (answer: unknown) => void {
  const memory = only();
  return (answer) => { if (memory && !memory.replaying) memory.answers.set(keyOf(question), answer); };
}
