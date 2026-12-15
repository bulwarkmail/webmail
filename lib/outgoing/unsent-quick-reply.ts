import { copyWithToast } from '@/lib/clipboard';
import { quickReplyBoxFor } from '@/lib/quick-reply-boxes';
import { useAuthStore } from '@/stores/auth-store';
import { toast } from '@/stores/toast-store';

/** What became of a quick reply that did not go out. */
export type UnsentQuickReplyOutcome = 'box' | 'draft' | 'copy' | 'none';

export interface UnsentQuickReply {
  /** The key of the message it answers (messageKeyOf), fixed when that message opened. */
  key: string;
  text: string;
  /** Why the send failed, for the notice; null after an Undo. */
  reason: string | null;
  /**
   * Saves the text as a draft reply to that message, in its account, through
   * the box's own draft save; resolves to the draft's id, or null when there
   * is nowhere to save it (that login is gone).
   */
  save: () => Promise<string | null>;
  /** Opens the saved draft in the composer, when the view can. */
  openDraft?: (draftId: string) => void;
  labels: {
    /** "Not sent. Saved to Drafts." */
    savedToDrafts: string;
    open: string;
    copy: string;
    copied: string;
    copyFailed: string;
  };
}

/** The start of a text for a notice: a few lines, counted in characters, not code units. Copy takes all of it. */
const NOTICE_LINES = 3;
const NOTICE_CHARS = 200;
export function noticeExcerpt(text: string): string {
  let excerpt = text.split('\n').slice(0, NOTICE_LINES).join('\n');
  const chars = Array.from(excerpt);
  if (chars.length > NOTICE_CHARS) excerpt = chars.slice(0, NOTICE_CHARS).join('');
  return excerpt.length < text.length ? `${excerpt.trimEnd()}…` : excerpt;
}

/**
 * A quick reply that did not go out (its send failed, or was undone) is never
 * left only in memory:
 * - the message is still open in a box that holds this text, or nothing: the
 *   text is (put back) there, and the notice says why the send failed;
 * - otherwise (the reader moved on, the box holds other text, the login
 *   changed, the view is gone) it is saved once as a draft reply, and the
 *   notice says so, with a way to open the draft;
 * - when that save fails or has nowhere to go, the notice offers the text to
 *   copy.
 * Nothing is kept anywhere else. With nobody signed in any more (a full
 * sign-out) nothing is saved and nothing shown: the text belongs to a session
 * that has ended, and the page is going away.
 */
export async function keepUnsentQuickReply(input: UnsentQuickReply): Promise<UnsentQuickReplyOutcome> {
  const { key, text, reason, labels } = input;
  if (!text.trim()) return 'none';
  const box = quickReplyBoxFor(key);
  if (box && (box.text() === text || !box.text().trim())) {
    if (box.text() !== text) box.put(text);
    if (reason) toast.error(reason);
    return 'box';
  }
  if (!useAuthStore.getState().isAuthenticated) return 'none';
  let draftId: string | null = null;
  try {
    draftId = await input.save();
  } catch (error) {
    console.error('Could not save the unsent quick reply as a draft:', error);
  }
  if (draftId) {
    const openDraft = input.openDraft;
    toast.error(labels.savedToDrafts, {
      ...(reason ? { message: reason } : {}),
      ...(openDraft ? { action: { label: labels.open, onClick: () => openDraft(draftId) } } : {}),
    });
    return 'draft';
  }
  toast.error(reason ?? labels.savedToDrafts, {
    message: noticeExcerpt(text),
    action: {
      label: labels.copy,
      onClick: () => void copyWithToast(text, { copied: labels.copied, failed: labels.copyFailed }),
    },
  });
  return 'copy';
}
