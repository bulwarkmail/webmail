import { beforeEach, expect, it, vi } from 'vitest';
import { useContactStore as store } from '../contact-store';
import { useAccountStore } from '../account-store';
import { bumpStoreEpoch } from '@/lib/store-epoch';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { ContactCard } from '@/lib/jmap/types';

// With photos the contacts are hundreds of MB. Sign-in and the page that
// opened after it each loaded all of them.

const card = (id: string) => ({ id, addressBookIds: {} }) as ContactCard;
const ids = () => store.getState().contacts.map((c) => c.id);

function login() {
  const answers: Array<(cards: ContactCard[]) => void> = [];
  const getAllContacts = vi.fn(() => new Promise<ContactCard[]>((resolve) => { answers.push(resolve); }));
  return { client: { getAllContacts } as unknown as IJMAPClient, getAllContacts, answers };
}

beforeEach(() => {
  vi.useRealTimers();
  bumpStoreEpoch();
  store.setState({ contacts: [], contactsLoaded: false, supportsSync: true, error: null, accountClients: null });
});

it('gives the page that opens the load of the sign-in', async () => {
  const { client, getAllContacts, answers } = login();
  const signIn = store.getState().fetchContacts(client, { background: true });
  const page = store.getState().fetchContacts(client, { unlessJustLoaded: true });
  answers[0]([card('a')]);
  await Promise.all([signIn, page]);
  expect(getAllContacts).toHaveBeenCalledTimes(1);
  expect(ids()).toEqual(['a']);
  expect(store.getState().isLoading).toBe(false);
});

it('leaves out the load of a page for contacts that just came, not a minute later', async () => {
  vi.useFakeTimers();
  const { client, getAllContacts, answers } = login();
  const signIn = store.getState().fetchContacts(client);
  answers[0]([card('a')]);
  await signIn;
  await store.getState().fetchContacts(client, { unlessJustLoaded: true });
  expect(getAllContacts).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(61_000);
  void store.getState().fetchContacts(client, { unlessJustLoaded: true });
  expect(getAllContacts).toHaveBeenCalledTimes(2);
});

it('loads once more after the running load for changes it may have missed, however many', async () => {
  const { client, getAllContacts, answers } = login();
  const asked = [undefined, { changed: true }, { changed: true }, undefined].map((options) => store.getState().fetchContacts(client, options));
  answers[0]([card('old')]);
  await vi.waitFor(() => expect(getAllContacts).toHaveBeenCalledTimes(2));
  answers[1]([card('old'), card('new')]);
  await Promise.all(asked);
  expect(ids()).toEqual(['old', 'new']);
  expect(getAllContacts).toHaveBeenCalledTimes(2);
});

it('does not take over a load from before an account switch', async () => {
  const { client, getAllContacts, answers } = login();
  void store.getState().fetchContacts(client);
  bumpStoreEpoch();
  const again = store.getState().fetchContacts(client);
  expect(getAllContacts).toHaveBeenCalledTimes(2);
  answers[1]([card('a')]);
  await again;
  expect(ids()).toEqual(['a']);
});

it('cancels a queued follow-up load if the account switches before the running load settles', async () => {
  const { client, getAllContacts, answers } = login();
  const first = store.getState().fetchContacts(client);
  const queued = store.getState().fetchContacts(client, { changed: true });
  bumpStoreEpoch();
  answers[0]([card('old')]);
  await Promise.all([first, queued]);
  expect(getAllContacts).toHaveBeenCalledTimes(1);
});

it('loads the contacts of an account that is back on screen again', async () => {
  const { client, getAllContacts, answers } = login();
  const first = store.getState().fetchContacts(client);
  answers[0]([card('a')]);
  await first;
  // Away and back within the minute: the list is what the account's snapshot holds.
  bumpStoreEpoch();
  void store.getState().fetchContacts(client, { unlessJustLoaded: true });
  expect(getAllContacts).toHaveBeenCalledTimes(2);
});

it('lists nobody else\'s contacts under an account whose server does not answer', async () => {
  const [a, b] = [login(), login()];
  const alone = store.getState().fetchContacts(b.client);
  b.answers[0]([card('of-b')]);
  await alone;
  // Back to A: its contacts come from the snapshot.
  bumpStoreEpoch();
  useAccountStore.setState({ activeAccountId: 'login-a' });
  store.setState({ contacts: [card('of-a')] });
  const silent = (client: IJMAPClient) => vi.mocked(client.getAllContacts).mockRejectedValue(new TypeError('Failed to fetch'));
  silent(a.client);
  silent(b.client);
  await store.getState().fetchAllAccountsContacts([{ localAccountId: 'login-a', client: a.client }, { localAccountId: 'login-b', client: b.client }]);
  expect(store.getState().contacts.map((c) => c.id)).toEqual(['login-a::of-a']);
});

it('adds the other logins in the Pro interface to the contacts of the sign-in', async () => {
  const [a, b] = [login(), login()];
  const signIn = store.getState().fetchContacts(a.client);
  a.answers[0]([card('one')]);
  await signIn;
  const accounts = [{ localAccountId: 'login-a', client: a.client }, { localAccountId: 'login-b', client: b.client }];
  const all = store.getState().fetchAllAccountsContacts(accounts, { unlessJustLoaded: true });
  // Made here while the other login still loads.
  store.setState((state) => ({ contacts: [...state.contacts, card('made')] }));
  b.answers[0]([card('two')]);
  await all;
  expect(a.getAllContacts).toHaveBeenCalledTimes(1);
  expect(store.getState().contacts.map((c) => [c.localAccountId, c.originalId ?? c.id])).toEqual([['login-a', 'one'], ['login-a', 'made'], ['login-b', 'two']]);

  // A login the list left out in between is loaded, not taken for listed.
  await store.getState().fetchAllAccountsContacts([accounts[0]], { unlessJustLoaded: true });
  void store.getState().fetchAllAccountsContacts(accounts, { unlessJustLoaded: true });
  expect(b.getAllContacts).toHaveBeenCalledTimes(2);
  expect(a.getAllContacts).toHaveBeenCalledTimes(1);
});
