import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clients, put, servers, signInBoth } from '@/lib/__tests__/helpers/two-logins';
import { bumpStoreEpoch } from '@/lib/store-epoch';
import { useAuthStore } from '@/stores/auth-store';
import { noteWindowClient } from '@/stores/email/routing';
import { useEmailStore } from '@/stores/email-store';

// `me` is the active login, and `them` is signed in beside it with the same ids. What is read
// through a login goes only where that login is on screen.

const initialAuth = useAuthStore.getState();
const store = () => useEmailStore.getState();
const unread = () => store().mailboxes.find(({ id }) => id === 'inbox')?.unreadEmails;
const subjects = () => store().emails.map(({ subject }) => subject);

beforeEach(async () => {
  signInBoth();
  put('m', ['inbox'], { seen: false });
  for (const id of ['m', 'n']) put(id, ['inbox'], { login: 'them', seen: false });
  useEmailStore.setState({ ...useEmailStore.getInitialState(), mailboxes: await clients.me.getAllMailboxes(), accountMailboxes: { them: await clients.them.getMailboxes() }, selectedMailbox: 'inbox' }, true);
  await store().fetchEmails(clients.me, 'inbox');
});
afterEach(() => { vi.unstubAllGlobals(); useAuthStore.setState(initialAuth, true); });

it('a login that was never on screen shows nothing there', async () => {
  await store().fetchEmails(clients.them, 'inbox');
  await store().refreshCurrentMailbox(clients.them);
  await store().fetchMailboxes(clients.them);
  expect([subjects(), unread()]).toEqual([['me own m'], 1]);
});

it('a message window shows the folders of its own login', async () => {
  const leave = noteWindowClient(clients.them);
  await store().fetchMailboxes(clients.them);
  leave();
  expect(unread()).toBe(2);
});

it('the folder list stays the active login\'s while a folder of another one is open', async () => {
  store().selectAccountMailbox('them', 'inbox');
  await store().fetchMailboxes(clients.them);
  expect(await store().applyMailboxDelta(clients.them, { own: { Mailbox: 'later' } })).toBe(false);
  expect(unread()).toBe(1);
});

it('a reading that waited for its turn goes by who is active then', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  servers.me.waits = (methods) => (methods.includes('Mailbox/changes') ? held : undefined);
  useEmailStore.setState({ mailboxSyncStates: { own: 'before' } });
  const first = store().applyMailboxDelta(clients.me, { own: { Mailbox: 'later' } });
  const second = store().fetchMailboxes(clients.me);
  bumpStoreEpoch();
  useAuthStore.setState({ client: clients.them, activeAccountId: 'them' });
  useEmailStore.setState({ mailboxes: await clients.them.getAllMailboxes() });
  store().selectAccountMailbox('me', 'inbox');
  release();
  await Promise.all([first, second]);
  expect(unread()).toBe(2);
});
