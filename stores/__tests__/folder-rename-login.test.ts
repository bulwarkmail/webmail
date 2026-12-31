import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clients, servers, signInBoth, writes } from '@/lib/__tests__/helpers/two-logins';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';

// `me` is the active login, and a folder of `them` is renamed. Ids repeat in both.

const initialAuth = useAuthStore.getState();
const store = () => useEmailStore.getState();
/** Runs while the server has the new name and has not answered yet. */
const meanwhile = (run: () => void) => { servers.them.instead = (method) => { if (method === 'Mailbox/set') run(); return undefined; }; };

beforeEach(async () => {
  signInBoth();
  useEmailStore.setState({ ...useEmailStore.getInitialState(), mailboxes: await clients.me.getAllMailboxes(), accountMailboxes: { them: await clients.them.getMailboxes() }, selectedMailbox: 'inbox' }, true);
});
afterEach(() => { vi.unstubAllGlobals(); useAuthStore.setState(initialAuth, true); });

it('has worked, also when that login signs out before the answer', async () => {
  store().selectAccountMailbox('them', 'work');
  meanwhile(() => { useAuthStore.setState({ getClientForAccount: ((login: string) => (login === 'me' ? clients.me : undefined)) as never }); });
  await expect(store().renameMailbox(clients.me, 'work', 'Jobs')).resolves.toBe(true);
});

it('shows when that login is the active one by the time of the answer', async () => {
  const theirs = await clients.them.getAllMailboxes();
  meanwhile(() => {
    useAuthStore.setState({ client: clients.them, activeAccountId: 'them' });
    useEmailStore.setState({ mailboxes: theirs });
  });
  await store().renameMailbox(clients.them, 'work', 'Jobs', { loginId: 'them' });
  expect(store().mailboxes.find(({ id }) => id === 'work')?.name).toBe('Jobs');
});

it('sends nothing for a folder that login does not list', async () => {
  await expect(store().renameMailbox(clients.them, 'elsewhere', 'Jobs', { loginId: 'them' })).rejects.toThrow('Folder not found');
  expect(writes()).toEqual([]);
});
