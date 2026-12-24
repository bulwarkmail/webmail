import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { scopedId } from '@/lib/jmap/scoped-ids';
import type { Attachment } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import type { DocumentRef, OpenableDocument } from './types';

/** How a login's client names a node: one of a shared drive with its owner's account. */
export function nodeIdFor(client: IJMAPClient, { owner, id }: Pick<DocumentRef, 'owner' | 'id'>): string {
  return owner === client.getFilesAccountId() ? id : scopedId(owner, id);
}

/**
 * A document that came back by its ids alone, after a reload or in a window of its own:
 * its name, read through its own login. Null when it is gone. Throws when the server
 * doesn't answer, or the login isn't connected: that says nothing about the document.
 */
export async function resolveDocument(ref: DocumentRef): Promise<OpenableDocument | null> {
  const client = useAuthStore.getState().getClientForAccount(ref.login);
  if (!client) throw new Error('its login is not connected');
  if (ref.kind === 'file') {
    const [node] = await client.getFileNodes([nodeIdFor(client, ref)]);
    return node ? { ...ref, name: node.name, type: node.type, size: node.size } : null;
  }
  if (!ref.messageId) return null;
  const own = client.getAccountId();
  // A picture without a disposition is part of the body, and shown with the attachments.
  const [message] = await client.getEmailFields([ref.messageId], ['id', 'attachments', 'htmlBody', 'textBody'], ref.owner !== own ? ref.owner : undefined);
  const parts = [message?.attachments, message?.htmlBody, message?.textBody].flatMap((list) => (list as Attachment[] | undefined) ?? []);
  const attachment = parts.find((candidate) => candidate.blobId === ref.id);
  return attachment?.name ? { ...ref, name: attachment.name, type: attachment.type, size: attachment.size } : null;
}
