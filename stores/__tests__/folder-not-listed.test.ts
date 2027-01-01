import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clients, put, signInBoth, writes } from '@/lib/__tests__/helpers/two-logins';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';

// A folder that the list of the login on screen doesn't have (any more), while another login has one
// with its id.

const initialAuth = useAuthStore.getState();
const store = () => useEmailStore.getState();

beforeEach(async () => {
  signInBoth();
  put('m', ['work']); put('m', ['work'], { login: 'them' });
  const [mine, theirs] = [await clients.me.getAllMailboxes(), await clients.them.getMailboxes()];
  useEmailStore.setState({ ...useEmailStore.getInitialState(), mailboxes: mine.filter(({ id }) => id !== 'work'), accountMailboxes: { them: theirs }, selectedMailbox: 'inbox' }, true);
});
afterEach(() => { vi.unstubAllGlobals(); useAuthStore.setState(initialAuth, true); });

it.each<[string, () => Promise<unknown>]>([
  ['deletes', () => store().deleteMailbox(clients.me, 'work', { removeEmails: true })],
  ['renames', () => store().renameMailbox(clients.me, 'work', 'Jobs')],
  ['adds a folder in', () => store().createMailbox(clients.me, 'Jobs', 'work')],
  ['moves', () => store().moveMailbox(clients.me, 'work', 'old')],
  ['moves several with', () => store().moveMailboxes(clients.me, ['old', 'work'], null)],
  ['moves a folder into', () => store().moveMailbox(clients.me, 'old', 'work')],
  ['sorts', () => store().reorderMailboxes(clients.me, ['work'])],
  ['gives a role to', () => store().setMailboxRole(clients.me, 'work', 'archive')],
  ['hides', () => store().setMailboxSubscribed(clients.me, 'work', false)],
])('nobody %s it', async (_what, change) => {
  await expect(change()).rejects.toThrow('Folder not found');
  expect(writes()).toEqual([]);
});

it('a login that is browsed doesn\'t take the active login\'s folder with the id', async () => {
  const listed = store();
  const work = (await clients.me.getAllMailboxes()).find(({ id }) => id === 'work')!;
  useEmailStore.setState({ mailboxes: [...listed.mailboxes, work], accountMailboxes: { them: listed.accountMailboxes.them.filter(({ id }) => id !== 'work') }, viewingAccountId: 'them' });
  await expect(store().renameMailbox(clients.me, 'work', 'Jobs')).rejects.toThrow('Folder not found');
  expect(writes()).toEqual([]);
});

it('finds a shared folder by its id alone', async () => {
  useEmailStore.setState({ mailboxes: [] });
  await store().renameMailbox(clients.me, 'team:work', 'Jobs');
  expect(writes()).toEqual(['me team Mailbox/set {"update":{"work":{"name":"Jobs"}}}']);
});
