import { composerIsOpen, flushComposers } from '@/lib/compose-flush-registry';
import { newPopoutId, openPopoutChannel } from '@/lib/popout/channel';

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
    if (message.type !== 'save-drafts' || !composerIsOpen()) return;
    const { requestId, timeoutMs } = message;
    if (asked.has(requestId)) return;
    const windowId = newPopoutId();
    channel?.post({ type: 'drafts-saving', requestId, windowId });
    void flushComposers(timeoutMs).then(({ failed, timedOut }) => {
      channel?.post({ type: 'drafts-saved', requestId, windowId, ok: failed === 0 && !timedOut });
    });
  });
  return () => channel?.close();
}

/** Saves the open messages of this window and of every other one. False when one isn't saved in time. */
export async function saveDraftsEverywhere(timeoutMs: number): Promise<boolean> {
  const requestId = newPopoutId();
  asked.add(requestId);
  const answers = new Map<string, boolean | null>();
  let heard: () => void = () => {};
  const channel = openPopoutChannel((message) => {
    if (message.type !== 'drafts-saving' && message.type !== 'drafts-saved') return;
    if (message.requestId !== requestId) return;
    answers.set(message.windowId, message.type === 'drafts-saved' ? message.ok : null);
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
    return own.failed === 0 && !own.timedOut && ![...answers.values()].some((ok) => !ok);
  } finally {
    asked.delete(requestId);
    channel?.close();
  }
}
