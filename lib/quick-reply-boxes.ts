import type { UnsentReason } from '@/lib/outgoing/unsent-quick-reply';

/**
 * The quick reply boxes on screen, each with the message it is under. Not a
 * store of texts: a box is here only while its reader shows it, and what it
 * holds is the box's own state. A send that ends after the user moved on, or
 * an Undo, asks here whether the message it answers is still open, to put the
 * text back into that box instead of saving it as a draft.
 */
export interface QuickReplyBox {
  /** The open message's key (messageKeyOf of the identity fixed when it opened). */
  key: () => string;
  /** What the box holds now. */
  text: () => string;
  /**
   * Holds `text`, a reply that did not go out, and focuses the box. Marked
   * unsent: when the box leaves the message with text still in it, it saves
   * that as a draft reply (saveUnsentQuickReply), so it is never lost.
   */
  keep: (text: string, reason: UnsentReason | null) => void;
}

const boxes = new Set<QuickReplyBox>();

export function registerQuickReplyBox(box: QuickReplyBox): () => void {
  boxes.add(box);
  return () => {
    boxes.delete(box);
  };
}

/** A box under the message of `key`, preferring one that is empty. */
export function quickReplyBoxFor(key: string): QuickReplyBox | null {
  let found: QuickReplyBox | null = null;
  for (const box of boxes) {
    if (box.key() !== key) continue;
    if (!box.text().trim()) return box;
    found ??= box;
  }
  return found;
}

/** For tests. */
export function resetQuickReplyBoxes(): void {
  boxes.clear();
}
