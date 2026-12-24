/** A document as the editor opens it: a node of Files, or a mail attachment, which is read-only (#1047). */
export interface DocumentRef {
  kind: 'file' | 'attachment';
  /** The node's id, or the attachment's blob id, in `owner`. Neither says anything in another account. */
  id: string;
  /** The login it was opened from. It stays with that one, whichever is active later. */
  login: string;
  /** The JMAP account holding it: the login's own, or whoever shares it. */
  owner: string;
  /** The message an attachment is part of. Its name is read from there after a reload. */
  messageId?: string;
  /** Shown by the built-in preview, not by the editor: a PDF or an image. */
  preview?: boolean;
}

export interface OpenableDocument extends DocumentRef {
  name: string;
  type?: string;
  size?: number;
}

/** One per document over all windows. The message an attachment was opened from makes no difference. */
export function documentKey({ kind, login, owner, id }: DocumentRef): string {
  return JSON.stringify([kind, login, owner, id]);
}
