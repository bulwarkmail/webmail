import type { Email } from '@/lib/jmap/types';

/** One message's flags as a write left them, named with its login and account: ids repeat across both. */
export interface MessageFlags {
  login: string;
  /** The JMAP account it is in. */
  accountId: string;
  emailId: string;
  keywords: NonNullable<Email['keywords']>;
}

const listeners = new Set<(flags: MessageFlags, from: object) => void>();

/**
 * A message can be on screen twice in the Pro shell: in a tab of its own and in a folder's.
 * Each has read its own copy, so the one whose star or read state was changed tells the
 * others. Mail's list is told by the store's own actions. `from` is who says it, to skip itself.
 */
export function announceMessageFlags(flags: MessageFlags, from: object): void {
  for (const listener of [...listeners]) listener(flags, from);
}

export function onMessageFlags(listener: (flags: MessageFlags, from: object) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function sameFlags(a: Email['keywords'], b: Email['keywords']): boolean {
  const set = (keywords: Email['keywords']) => Object.keys(keywords ?? {}).filter((key) => keywords![key]).sort().join('\n');
  return set(a) === set(b);
}
