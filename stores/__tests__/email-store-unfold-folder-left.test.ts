import { beforeEach, expect, it, vi } from 'vitest';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';

const box = (id: string, shared = false) => ({ id: shared ? `team:${id}` : id, originalId: id, name: id, role: 'inbox', isShared: shared, accountId: shared ? 'team' : 'own', myRights: {} });

// A conversation unfolds while its messages are on their way, and its folder goes meanwhile.

let settle: { answer: () => void; fail: () => void }; let unfolding: Promise<unknown>;
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const arrived = new Promise<void>((resolve, reject) => { settle = { answer: resolve, fail: () => reject(new Error('timeout')) }; });
  const client = { getAccountId: () => 'own', getServerUrl: () => 'https://x.example', getThreadEmails: async () => { await arrived; return []; } } as never;
  useAuthStore.setState({ client, activeAccountId: 'me', getClientForAccount: (() => client) as never, getAllConnectedClients: (() => new Map([['me', client]])) as never } as never);
  useEmailStore.setState({ ...useEmailStore.getInitialState(), mailboxes: [box('a'), box('a', true)], selectedMailbox: 'a', emails: [{ id: 'm1', threadId: 't1', mailboxIds: { a: true }, keywords: {} }] } as never, true);
  unfolding = useEmailStore.getState().fetchThreadEmails(client, 't1');
});
it('stays out of the next folder\'s list', async () => {
  useEmailStore.getState().selectMailbox('team:a'); settle.answer(); await unfolding;
  expect(useEmailStore.getState().threadEmailsCache.size).toBe(0);
});
it('leaves one unfolding there loading when it fails', async () => {
  useEmailStore.getState().selectMailbox('team:a'); useEmailStore.setState({ isLoadingThread: 'next' });
  settle.fail(); await unfolding; expect(useEmailStore.getState().isLoadingThread).toBe('next');
});
it('ends its loading when the folder is gone', async () => {
  useEmailStore.setState({ selectedMailbox: 'team:a' }); settle.answer(); await unfolding; expect(useEmailStore.getState().isLoadingThread).toBeNull();
});
