import type { Email, Mailbox } from '@/lib/jmap/types';

/** The roles of the folders a message is in, as far as `mailboxes` knows them. */
export function folderRoles(
  email: Pick<Email, 'mailboxIds'>, mailboxes: readonly Pick<Mailbox, 'id' | 'originalId' | 'role'>[],
): string[] {
  return Object.keys(email.mailboxIds ?? {})
    .map((id) => mailboxes.find((m) => m.id === id || m.originalId === id)?.role)
    .filter((role): role is string => !!role);
}
