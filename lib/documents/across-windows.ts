import { canClaim, claimByAsking, claimForWindow } from '@/lib/tab-claim';
import { openPopoutChannel } from '@/lib/popout/channel';

/**
 * One editor per document, over all windows of this browser: the server has no locks, so
 * two would write over each other. A Web Lock says who has it, or on a plain http address
 * the other windows themselves. A window that is asked for a document another one has asks
 * that one to come to the front.
 */
const lockName = (key: string) => `bulwark-document:${key}`;

/** Asks for the document for as long as it is open here. False: another window has it, and was told. */
export function claimDocument(key: string): ReturnType<typeof claimForWindow> {
  const claim = canClaim() ? claimForWindow(lockName(key)) : claimByAsking(lockName(key));
  void claim.claimed.then((ok) => {
    if (ok) return;
    const channel = openPopoutChannel(() => {});
    channel?.post({ type: 'document-show', key });
    channel?.close();
  });
  return claim;
}

/** Runs `show` when another window was asked for this document. Returns the unsubscribe. */
export function onShowDocument(key: string, show: () => void): () => void {
  const channel = openPopoutChannel((message) => {
    if (message.type === 'document-show' && message.key === key) show();
  });
  return () => channel?.close();
}

const closed = new Set<(key: string) => void>();

/** A document was closed here or in another window: its size and date may be new. */
export function announceDocumentClosed(key: string): void {
  for (const listener of [...closed]) listener(key);
  const channel = openPopoutChannel(() => {});
  channel?.post({ type: 'document-closed', key });
  channel?.close();
}

export function onDocumentClosed(listener: (key: string) => void): () => void {
  closed.add(listener);
  const channel = openPopoutChannel((message) => {
    if (message.type === 'document-closed') listener(message.key);
  });
  return () => {
    closed.delete(listener);
    channel?.close();
  };
}
