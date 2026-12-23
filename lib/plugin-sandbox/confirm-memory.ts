/**
 * The send checks may run twice for one send: on the message as the user
 * finished it, and once more on what a plugin made of it. A question a check
 * asks again word for word was answered already, so the answer is used again
 * instead of asking the user twice. A question that reads differently is a
 * new one.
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

/** The answer given to this very question in the first round, when there is one. */
export function takeAnswer(question: AskedQuestion): { answer: unknown } | null {
  const key = keyOf(question);
  for (const memory of memories) {
    if (!memory.replaying || !memory.answers.has(key)) continue;
    const answer = memory.answers.get(key);
    memory.answers.delete(key);
    return { answer };
  }
  return null;
}

/** `answer` was a yes to `question`. */
export function noteAnswer(question: AskedQuestion, answer: unknown): void {
  for (const memory of memories) if (!memory.replaying) memory.answers.set(keyOf(question), answer);
}
