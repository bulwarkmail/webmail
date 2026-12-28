import { flushComposers, hasOpenWork } from '@/lib/compose-flush-registry';
import { openPopoutChannel } from '@/lib/popout/channel';
import { generateUUID } from '@/lib/uuid';

/**
 * A sign-out ends every window of this browser at once: by the time the others hear of
 * it, the login they would save a draft with is gone. So the window that signs out asks
 * them first, and waits for the ones that say they have a message open.
 */

/** How long a window has to say that it has a message open. */
const ANSWER_MS = 250;

/** This window's own requests: its other channel hears them too. */
const asked = new Set<string>();

/** Answers other windows for as long as this one is open. Returns the unsubscribe. */
export function answerSaveRequests(): () => void {
  const channel = openPopoutChannel((message) => {
    if (message.type !== 'save-drafts' || !hasOpenWork()) return;
    const { requestId, timeoutMs } = message;
    if (asked.has(requestId)) return;
    const windowId = generateUUID();
    channel?.post({ type: 'drafts-saving', requestId, windowId });
    void flushComposers(timeoutMs).then(({ failed, timedOut, documents }) => {
      channel?.post({ type: 'drafts-saved', requestId, windowId, ok: failed === 0 && !timedOut, documents });
    });
  });
  return () => channel?.close();
}

export interface SavedEverywhere {
  /** Every message and document is saved. */
  ok: boolean;
  /** The documents that aren't, or whose editor doesn't say, by name. */
  documents: string[];
}

/** Saves the open messages and documents of this window and of every other one. */
export async function saveDraftsEverywhere(timeoutMs: number): Promise<SavedEverywhere> {
  const requestId = generateUUID();
  asked.add(requestId);
  const answers = new Map<string, boolean | null>();
  const documents = new Set<string>();
  let heard: () => void = () => {};
  const channel = openPopoutChannel((message) => {
    if (message.type !== 'drafts-saving' && message.type !== 'drafts-saved') return;
    if (message.requestId !== requestId) return;
    answers.set(message.windowId, message.type === 'drafts-saved' ? message.ok : null);
    if (message.type === 'drafts-saved') for (const name of message.documents ?? []) documents.add(name);
    heard();
  });
  channel?.post({ type: 'save-drafts', requestId, timeoutMs });
  const deadline = Date.now() + timeoutMs;
  try {
    const own = await Promise.all([
      flushComposers(timeoutMs),
      channel ? new Promise((resolve) => setTimeout(resolve, ANSWER_MS)) : undefined,
    ]).then(([result]) => result);
    while ([...answers.values()].includes(null) && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, deadline - Date.now());
        heard = () => { clearTimeout(timer); resolve(); };
      });
    }
    for (const name of own.documents ?? []) documents.add(name);
    return { ok: own.failed === 0 && !own.timedOut && ![...answers.values()].some((ok) => !ok), documents: [...documents] };
  } finally {
    asked.delete(requestId);
    channel?.close();
  }
}
