import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clients, servers, signInBoth, type Login } from '@/lib/__tests__/helpers/two-logins';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';

// A folder of one login changes, and a folder of the other one is opened before the server answers.
// Ids repeat in both, and each has a shared account.

const initialAuth = useAuthStore.getState();
const store = () => useEmailStore.getState();
const shared = () => store().mailboxes.filter(({ isShared }) => isShared).length;

beforeEach(async () => {
  signInBoth();
  useEmailStore.setState({ ...useEmailStore.getInitialState(), mailboxes: await clients.me.getAllMailboxes(), accountMailboxes: { them: await clients.them.getMailboxes() }, selectedMailbox: 'inbox' }, true);
});
afterEach(() => { vi.unstubAllGlobals(); useAuthStore.setState(initialAuth, true); });

it.each<[string, () => Promise<unknown>, (folders: ReturnType<typeof store>['mailboxes']) => unknown, unknown]>([
  ['a new folder', () => store().createMailbox(clients.me, 'Jobs', 'work'), (all) => all.some(({ name }) => name === 'Jobs'), true],
  ['a role', () => store().setMailboxRole(clients.me, 'work', 'archive'), (all) => all.find(({ id }) => id === 'work')?.role, 'archive'],
  ['a move', () => store().moveMailbox(clients.me, 'work', 'old'), (all) => all.find(({ id }) => id === 'work')?.parentId, 'old'],
  ['several moves', () => store().moveMailboxes(clients.me, ['work'], 'old'), (all) => all.find(({ id }) => id === 'work')?.parentId, 'old'],
])('%s shows in the login it was made in, and the other one keeps its folders', async (_what, change, read, expected) => {
  for (const [from, to] of [['them', null], [null, 'them']] as const) {
    const login: Login = from ?? 'me';
    store().selectAccountMailbox(from, 'work');
    servers[login].instead = (method) => { if (method === 'Mailbox/set') store().selectAccountMailbox(to, 'inbox'); return undefined; };
    const before = [store().mailboxes, store().accountMailboxes.them];
    await change();
    servers[login].instead = () => undefined;
    const now = [store().mailboxes.filter(({ isShared }) => !isShared), store().accountMailboxes.them];
    expect(read(now[from ? 1 : 0])).toEqual(expected);
    if (from) expect(store().mailboxes).toBe(before[0]); else expect(store().accountMailboxes.them).toBe(before[1]);
    expect(shared()).toBeGreaterThan(0);
  }
});

it('shows a change of a login that is the active one by the time of the answer', async () => {
  const theirs = await clients.them.getAllMailboxes();
  store().selectAccountMailbox('them', 'work');
  servers.them.instead = (method) => {
    if (method === 'Mailbox/set') {
      useAuthStore.setState({ client: clients.them, activeAccountId: 'them' });
      useEmailStore.setState({ mailboxes: theirs, viewingAccountId: null });
    }
    return undefined;
  };
  await store().createMailbox(clients.me, 'Jobs', 'work');
  expect(store().mailboxes.some(({ name }) => name === 'Jobs')).toBe(true);
  expect(shared()).toBeGreaterThan(0);
});
