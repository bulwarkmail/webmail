import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useTeamNamesStore } from '@/lib/team-mailboxes/names';
import type { NoteEntry } from '@/lib/team-mailboxes/note-format';
import type { TeamRef } from '@/lib/team-mailboxes/team';
import { useTeamMailboxStore, type TeamState } from '@/stores/team-mailbox-store';

export const ref: TeamRef = { key: 'login|g', loginId: 'login', accountId: 'g', groupAddress: 'tm-team@example.org' };
export const client = {
  getUsername: () => 'tm-alice@example.org',
  getAccountId: () => 'ca',
  supportsPrincipals: () => true,
  supportsBulwarkMetadata: () => false,
} as unknown as IJMAPClient;

export const assignedNote = (id: string, mention: string, at: number): NoteEntry => ({
  id, messageId: null, key: 'k', threadId: null, kind: 'assigned', author: { name: 'Mabel Moss', email: 'mabel@example.org' }, at, mentions: [mention],
});

/** The team open with Josh and Mabel in it, and two conversations assigned to Mabel. */
export function seed() {
  useTeamMailboxStore.setState({
    teams: {
      [ref.key]: {
        ref, status: 'ready', folderIds: ['notes'], canWrite: true, author: { name: 'Alice Archer', email: 'tm-alice@example.org' },
        windowStart: 0, notes: { n1: assignedNote('n1', 'cm', 1), n2: assignedNote('n2', 'cm', 2) }, pending: {}, conversations: {}, version: 1,
      } as TeamState,
    },
  });
  useTeamNamesStore.setState({
    lists: {
      [ref.key]: {
        cj: { name: 'Josh Jones', email: 'josh@example.org' },
        cm: { name: 'Mabel Moss', email: 'mabel@example.org' },
      },
    },
    directory: {},
  });
}
