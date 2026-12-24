import { canWopiOpen, type WopiStatus } from '@/hooks/use-wopi-status';
import { isFilePreviewable } from '@/lib/file-preview';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useAuthStore } from '@/stores/auth-store';
import { openDocument, type OpenDocumentOptions } from './open-document';

export interface OfficeAttachment {
  blobId: string;
  name: string;
  type?: string;
  size?: number;
  /** The message it is part of: its name is read from there after a reload. */
  messageId?: string;
}

/**
 * Opens an attachment that the built-in preview cannot show but the document editor can
 * (docx, odt, xlsx, ...), read-only (#1047). False when it isn't one. It belongs to the
 * login and account its message is in, whichever is active.
 */
export function openOfficeAttachment(
  attachment: OfficeAttachment,
  source: { status: WopiStatus | null; client: IJMAPClient; accountId?: string; login?: string },
  options: OpenDocumentOptions,
): boolean {
  if (isFilePreviewable(attachment.name, attachment.type) || !canWopiOpen(source.status, attachment.name)) return false;
  const login = source.login ?? useAuthStore.getState().activeAccountId;
  if (!login) return false;
  const { blobId, ...rest } = attachment;
  openDocument({ kind: 'attachment', id: blobId, login, owner: source.accountId || source.client.getAccountId(), ...rest }, options);
  return true;
}
