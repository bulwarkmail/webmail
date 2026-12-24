import { appPath } from '@/lib/deep-links';
import type { DocumentRef, OpenableDocument } from './types';

/** The address of a document's own window. Its name only where nothing else can give it (see resolveDocument). */
export function documentWindowUrl(doc: OpenableDocument): string {
  const search = new URLSearchParams({ kind: doc.kind, id: doc.id, account: doc.login, owner: doc.owner });
  if (doc.preview) search.set('view', 'preview');
  if (doc.messageId) search.set('message', doc.messageId);
  else if (doc.kind === 'attachment') search.set('name', doc.name);
  return `${appPath('/popout/document')}?${search.toString()}`;
}

/** What that address names. Null when it names no document. */
export function documentOfWindowUrl(search: string): { ref: DocumentRef; name?: string } | null {
  const params = new URLSearchParams(search);
  const kind = params.get('kind');
  const id = params.get('id');
  const login = params.get('account');
  const owner = params.get('owner');
  if ((kind !== 'file' && kind !== 'attachment') || !id || !login || !owner) return null;
  return { ref: { kind, id, login, owner, messageId: params.get('message') ?? undefined, preview: params.get('view') === 'preview' || undefined }, name: params.get('name') ?? undefined };
}
