import type { Email } from '@/lib/jmap/types';
import { createListeners } from '@/lib/listeners';

/** One message's flags as a write left them, named with its login and account: ids repeat across both. */
export interface MessageFlags {
  login: string;
  /** The JMAP account it is in. */
  accountId: string;
  emailId: string;
  keywords: NonNullable<Email['keywords']>;
}

const listeners = createListeners<[flags: MessageFlags, from: object]>();

/**
 * A message can be on screen twice in the Pro shell: in a tab of its own and in a folder's.
 * Each has read its own copy, so the one whose star or read state was changed tells the
 * others. Mail's list is told by the store's own actions. `from` is who says it, to skip itself.
 */
export const announceMessageFlags = listeners.notify;

export const onMessageFlags = listeners.subscribe;

export function sameFlags(a: Email['keywords'], b: Email['keywords']): boolean {
  const set = (keywords: Email['keywords']) => Object.keys(keywords ?? {}).filter((key) => keywords![key]).sort().join('\n');
  return set(a) === set(b);
}
