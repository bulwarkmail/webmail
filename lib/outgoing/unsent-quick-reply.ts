import { DraftPreparationError } from '@/lib/plugin-draft-save';
import { copyWithToast } from '@/lib/clipboard';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { quickReplyBoxFor, returnQuickReply } from '@/lib/quick-reply-boxes';
import { useAuthStore } from '@/stores/auth-store';
import { toast } from '@/stores/toast-store';

/** What became of a quick reply that did not go out. */
export type UnsentQuickReplyOutcome = 'box' | 'draft' | 'copy' | 'none';

export interface UnsentQuickReplyLabels {
  /** "Not sent. Saved to Drafts." */
  savedToDrafts: string;
  /** "A copy is in Drafts.": under the reason when the reply may have gone out. */
  copyInDrafts: string;
  open: string;
  copy: string;
  copied: string;
  copyFailed: string;
  pluginSaveFailed?: string;
}

/** Why a quick reply did not go out, for its notice. */
export interface UnsentReason {
  text: string;
  /**
   * The request got no answer (dropped, timed out, a server error): the reply
   * may have gone out. The notice then says that, never "Not sent".
   */
  mayHaveGone: boolean;
}

export interface UnsentQuickReply {
  /** The key of the message it answers (messageKeyOf), fixed when that message opened. */
  key: string;
  client?: IJMAPClient;
  text: string;
  /** Why the send failed, for the notice; null after an Undo. */
  reason: UnsentReason | null;
  /**
   * Saves the text as a draft reply to that message, in its account, through
   * the box's own draft save; resolves to the draft's id, or null when there
   * is nowhere to save it (that login is gone).
   */
  save: () => Promise<string | null>;
  /**
   * The text was never sent, its box was only left: the notice says "Draft
   * saved" (`saved`), or that saving failed (`failed`).
   */
  left?: { saved: string; failed: string };
  /** Opens the saved draft in the composer, when the view can. */
  openDraft?: (draftId: string) => void;
  labels: UnsentQuickReplyLabels;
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
 *   text is (put back) there, marked unsent, and the notice says why the send
 *   failed. Should the box then leave that message with the text still in
 *   it, the box saves it as below (useQuickReply);
 * - otherwise (the reader moved on, the box holds other text, the login
 *   changed, the view is gone) it is saved once as a draft reply, and the
 *   notice says so, with a way to open the draft;
 * - when that save fails or has nowhere to go, the notice offers the text to
 *   copy and the box takes it back on return.
 * After a full sign-out nothing is saved or shown. The text belongs to a
 * session that has ended, and the page is going away.
 */
export async function keepUnsentQuickReply(input: UnsentQuickReply): Promise<UnsentQuickReplyOutcome> {
  const { key, text, reason } = input;
  if (!text.trim()) return 'none';
  const box = quickReplyBoxFor(key);
  if (box && (box.text() === text || !box.text().trim())) {
    box.keep(text, reason);
    if (reason) toast.error(reason.text);
    return 'box';
  }
  return saveUnsentQuickReply(input);
}

/**
 * The draft step of keepUnsentQuickReply, also for a box that leaves its
 * message while it still holds a reply that did not go out: saved once as a
 * draft reply with a notice and Open, or, when that fails, offered to copy.
 * "Not sent. Saved to Drafts." only when it surely was not sent; when it may
 * have gone out, the reason with "A copy is in Drafts.". A text that was only
 * typed (`left`) says "Draft saved".
 */
export async function saveUnsentQuickReply(input: Omit<UnsentQuickReply, 'key'> & { key?: string }): Promise<UnsentQuickReplyOutcome> {
  const { text, reason, labels, left } = input;
  if (!text.trim()) return 'none';
  if (!useAuthStore.getState().isAuthenticated) return 'none';
  let draftId: string | null = null;
  let pluginFailure: string | undefined;
  try {
    draftId = await input.save();
  } catch (error) {
    if (error instanceof DraftPreparationError) pluginFailure = labels.pluginSaveFailed;
    else console.error('Could not save the unsent quick reply as a draft:', error);
  }
  if (draftId) {
    const openDraft = input.openDraft;
    const action = openDraft ? { action: { label: labels.open, onClick: () => openDraft(draftId) } } : {};
    if (left) {
      toast.success(left.saved, action);
    } else if (reason?.mayHaveGone) {
      toast.error(reason.text, { message: labels.copyInDrafts, ...action });
    } else {
      toast.error(labels.savedToDrafts, { ...(reason ? { message: reason.text } : {}), ...action });
    }
    return 'draft';
  }
  if (!useAuthStore.getState().isAuthenticated) return 'none';
  if (input.client && input.key) returnQuickReply(input.client, input.key, text, reason);
  toast.error(pluginFailure ?? left?.failed ?? reason?.text ?? labels.savedToDrafts, {
    message: noticeExcerpt(text),
    action: {
      label: labels.copy,
      onClick: () => void copyWithToast(text, { copied: labels.copied, failed: labels.copyFailed }),
    },
  });
  return 'copy';
}
