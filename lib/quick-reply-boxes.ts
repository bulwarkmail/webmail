import type { IJMAPClient } from '@/lib/jmap/client-interface';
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
  client?: () => IJMAPClient | undefined;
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
export function quickReplyBoxFor(key: string, client?: IJMAPClient): QuickReplyBox | null {
  let found: QuickReplyBox | null = null;
  for (const box of boxes) {
    if (box.key() !== key || (client && box.client?.() !== client)) continue;
    if (!box.text().trim()) return box;
    found ??= box;
  }
  return found;
}

// A refused save can finish after the reader has gone. Keep the text only
// for the client that tried to save it, until that message is opened again.
const refused = new WeakMap<IJMAPClient, Map<string, string>>();

export function returnQuickReply(client: IJMAPClient, key: string, text: string, reason: UnsentReason | null) {
  const box = quickReplyBoxFor(key, client);
  if (box) {
    if (!box.text().trim()) box.keep(text, reason);
    return;
  }
  const pending = refused.get(client) ?? new Map<string, string>();
  pending.set(key, text);
  refused.set(client, pending);
}

export function takeQuickReply(client: IJMAPClient | undefined, key: string): string {
  const pending = client && refused.get(client);
  const text = pending?.get(key);
  pending?.delete(key);
  return text ?? '';
}
