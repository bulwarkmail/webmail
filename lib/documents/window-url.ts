import { appPath } from '@/lib/deep-links';
import type { DocumentRef } from './types';

/** Whether a window of its own can tell what it shows: by its ids, as a name has no place in an address. */
export function hasWindowAddress(doc: DocumentRef): boolean {
  return doc.kind === 'file' || !!doc.messageId;
}

/** The address of a document's own window. */
export function documentWindowUrl(doc: DocumentRef): string {
  const search = new URLSearchParams({ kind: doc.kind, id: doc.id, account: doc.login, owner: doc.owner });
  if (doc.preview) search.set('view', 'preview');
  if (doc.messageId) search.set('message', doc.messageId);
  return `${appPath('/popout/document')}?${search.toString()}`;
}

/** What that address names. Null when it names no document. */
export function documentOfWindowUrl(search: string): DocumentRef | null {
  const params = new URLSearchParams(search);
  const kind = params.get('kind');
  const id = params.get('id');
  const login = params.get('account');
  const owner = params.get('owner');
  if ((kind !== 'file' && kind !== 'attachment') || !id || !login || !owner) return null;
  return { kind, id, login, owner, messageId: params.get('message') ?? undefined, preview: params.get('view') === 'preview' || undefined };
}
