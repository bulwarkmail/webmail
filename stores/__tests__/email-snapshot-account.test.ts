import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { bootEmailSnapshot } from '@/stores/email/snapshot';
import { forgetMailSnapshot, useOfflineStore } from '@/lib/offline/state';
import type { EmailStore } from '@/stores/email/types';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';

// The boot snapshot of the mailbox list was not tied to an account: it was
// restored for whichever account the last session had active.

const MAILBOXES = [{ id: 'inbox', name: 'Inbox', role: 'inbox' }];

function persistSession(activeAccountId: string) {
  localStorage.setItem('auth-storage', JSON.stringify({ state: { isAuthenticated: true, activeAccountId } }));
}

/** A store as the page boots it: the email store's start state, then the snapshot. */
function bootStore() {
  const store = createStore<EmailStore>(() => ({ ...useEmailStore.getInitialState() }));
  bootEmailSnapshot(store);
  return store;
}

beforeEach(() => localStorage.clear());

describe('email boot snapshot', () => {
  // The store restores the snapshot when its module loads.
  it('is restored for the account it was taken from', { timeout: 30_000 }, async () => {
    persistSession('alice@mail.example');
    localStorage.setItem('email-snapshot', JSON.stringify({ v: 3, account: 'alice@mail.example', mailboxes: MAILBOXES }));
    vi.resetModules();
    const fresh = await import('@/stores/email-store');
    expect(fresh.useEmailStore.getState().mailboxes).toHaveLength(1);
  });

  it('is ignored for another account', () => {
    persistSession('bob@mail.example');
    localStorage.setItem('email-snapshot', JSON.stringify({ v: 3, account: 'alice@mail.example', mailboxes: MAILBOXES }));
    expect(bootStore().getState().mailboxes).toHaveLength(0);
  });

  it('discards snapshots that name no account', () => {
    persistSession('alice@mail.example');
    localStorage.setItem('email-snapshot', JSON.stringify({ v: 2, mailboxes: MAILBOXES }));
    expect(bootStore().getState().mailboxes).toHaveLength(0);
  });
});

// With the local store on, mail doesn't go to localStorage in plain text too.
describe('email boot snapshot for an account in the local store', () => {
  const STATE = { mailboxes: MAILBOXES, selectedMailbox: 'inbox', emails: [{ id: 'e1', mailboxIds: { inbox: true } }] };

  beforeEach(() => {
    vi.useFakeTimers();
    persistSession('alice@mail.example');
  });

  afterEach(() => {
    vi.useRealTimers();
    useOfflineStore.setState({ enabled: [] });
  });

  it('isn\'t written', async () => {
    const store = bootStore();
    useOfflineStore.setState({ enabled: ['alice@mail.example'] });
    store.setState(STATE as never);
    await vi.advanceTimersByTimeAsync(1500);
    expect(localStorage.getItem('email-snapshot')).toBeNull();
  });

  it('is written for an account outside it', async () => {
    const store = bootStore();
    useOfflineStore.setState({ enabled: ['bob@mail.example'] });
    store.setState(STATE as never);
    await vi.advanceTimersByTimeAsync(1500);
    expect(JSON.parse(localStorage.getItem('email-snapshot') ?? '{}').account).toBe('alice@mail.example');
  });

  it('goes only when that account\'s store can take over', () => {
    localStorage.setItem('email-snapshot', JSON.stringify({ v: 3, account: 'alice@mail.example', mailboxes: MAILBOXES }));
    forgetMailSnapshot('bob@mail.example');
    expect(localStorage.getItem('email-snapshot')).not.toBeNull();
    forgetMailSnapshot('alice@mail.example');
    expect(localStorage.getItem('email-snapshot')).toBeNull();
  });
});

// A client's late answer doesn't land on the client that replaced it.
describe('a list answer from a client that was replaced', () => {
  const auth = useAuthStore.getState();
  afterEach(() => {
    useAuthStore.setState(auth, true);
    useEmailStore.setState(useEmailStore.getInitialState(), true);
  });

  it('is dropped', async () => {
    const rows = [{ id: 'stale', mailboxIds: { inbox: true } }];
    let answer: (value: unknown) => void = () => {};
    const local = {
      getAccountId: () => 'acc',
      getEmails: vi.fn(() => new Promise((resolve) => { answer = resolve; })),
      getThreadEmailCounts: vi.fn(async () => ({})),
    };
    useAuthStore.setState({ client: local as never, activeAccountId: 'alice@mail.example' });
    useEmailStore.setState({ mailboxes: MAILBOXES as never, selectedMailbox: 'inbox', emails: [] });
    const fetching = useEmailStore.getState().fetchEmails(local as never, 'inbox');
    await vi.waitFor(() => expect(local.getEmails).toHaveBeenCalled());
    useAuthStore.setState({ client: { getAccountId: () => 'acc' } as never });
    answer({ emails: rows, hasMore: false, total: 1, state: 's1' });
    await fetching;
    expect(useEmailStore.getState().emails).toEqual([]);
  });
});

// The snapshot keeps the last plain folder that was open; a session that
// ended in a unified view left Trash there, and every visit to "/" opened it.
describe('email boot snapshot folder', () => {
  const FOLDERS = [
    { id: 'm-inbox', name: 'Inbox', role: 'inbox' },
    { id: 'm-trash', name: 'Trash', role: 'trash' },
    { id: 'shared-inbox', name: 'Inbox', role: 'inbox', isShared: true },
  ];
  const TRASH_ROWS = [{ id: 'e1', mailboxIds: { 'm-trash': true } }];

  function boot(path: string, snapshot: Record<string, unknown>) {
    window.history.replaceState(null, '', path);
    persistSession('alice@mail.example');
    localStorage.setItem('email-snapshot', JSON.stringify({ v: 3, account: 'alice@mail.example', ...snapshot }));
    return bootStore().getState();
  }

  afterEach(() => window.history.replaceState(null, '', '/'));

  it('opens the own inbox on a plain visit and drops rows cached for another folder', () => {
    const state = boot('/en', { mailboxes: FOLDERS, selectedMailbox: 'm-trash', emails: TRASH_ROWS, totalEmails: 1 });
    expect(state.mailboxes).toHaveLength(3);
    expect(state.selectedMailbox).toBe('m-inbox');
    expect(state.emails).toHaveLength(0);
  });

  it('keeps the cached rows when the snapshot is the inbox', () => {
    const state = boot('/', { mailboxes: FOLDERS, selectedMailbox: 'm-inbox', emails: [{ id: 'e2' }], totalEmails: 1 });
    expect(state.selectedMailbox).toBe('m-inbox');
    expect(state.emails.map(e => e.id)).toEqual(['e2']);
  });

  it('continues in the snapshot folder when a folder link is reloaded', () => {
    const state = boot('/webmail/en/mail/folder/trash', { mailboxes: FOLDERS, selectedMailbox: 'm-trash', emails: TRASH_ROWS, totalEmails: 1 });
    expect(state.selectedMailbox).toBe('m-trash');
    expect(state.emails).toHaveLength(1);
  });

  // The snapshot is shared by every tab: another tab left Trash in it, and
  // reloading the inbox here showed Trash's mail until the link swapped back.
  it('opens the folder a reloaded link names, not the one another tab left in the snapshot', () => {
    const state = boot('/de/mail/folder/inbox', { mailboxes: FOLDERS, selectedMailbox: 'm-trash', emails: TRASH_ROWS, totalEmails: 1 });
    expect(state.selectedMailbox).toBe('m-inbox');
    expect(state.emails).toHaveLength(0);
  });

  it('opens a linked folder by its id', () => {
    const state = boot('/mail/folder/shared-inbox', { mailboxes: FOLDERS, selectedMailbox: 'm-trash', emails: TRASH_ROWS });
    expect(state.selectedMailbox).toBe('shared-inbox');
    expect(state.emails).toHaveLength(0);
  });

  it('starts in the own inbox when the linked folder is not in the snapshot', () => {
    const state = boot('/mail/folder/gone', { mailboxes: FOLDERS, selectedMailbox: 'm-trash', emails: TRASH_ROWS });
    expect(state.selectedMailbox).toBe('m-inbox');
    expect(state.emails).toHaveLength(0);
  });

  // Without the order the cached "unread first" page was drawn by date and
  // jumped when the live fetch re-sorted it.
  it('restores the order and sync state the cached rows were fetched with', () => {
    const listOrder = [{ criterion: 'unread', direction: 'desc' }];
    const emailListSync = { state: 's1', accountId: 'acc', mailboxId: 'm-inbox' };
    const state = boot('/', { mailboxes: FOLDERS, selectedMailbox: 'm-inbox', emails: [{ id: 'e2' }], listOrder, emailListSync });
    expect(state.listOrder).toEqual(listOrder);
    expect(state.emailListSync).toEqual(emailListSync);
  });

  // A snapshot that says "no more mail" beside rows its total does not cover
  // kept the inbox at one page across reloads: the delta catch-up after boot
  // never re-reads the total (#1364).
  it('re-reads a page whose saved total does not cover its rows', async () => {
    const rows = [{ id: 'e1' }, { id: 'e2' }];
    const emailListSync = { state: 's1', accountId: 'acc', mailboxId: 'm-inbox' };
    const state = boot('/', {
      mailboxes: FOLDERS, selectedMailbox: 'm-inbox', emails: rows, totalEmails: 0, hasMoreEmails: false, emailListSync,
    });
    expect(state.emails).toHaveLength(2);
    // The booted state, actions included, in the store the app uses.
    useEmailStore.setState(state, true);
    const settings = useSettingsStore.getState().emailsPerPage;
    useSettingsStore.setState({ emailsPerPage: 2 });
    const client = makeClientDouble({
      getAccountId: () => 'acc',
      hasClientFeature: (feature: string) => feature === 'emailChanges',
      getEmailChanges: vi.fn(async () => ({ oldState: 's1', newState: 's1', hasMoreChanges: false, created: [], updated: [], destroyed: [], updatedProperties: null })),
      getEmails: vi.fn(async () => ({ emails: rows, hasMore: true, total: 10853, state: 's1' })),
      getThreadEmailCounts: vi.fn(async () => ({})),
    });
    try {
      await useEmailStore.getState().fetchEmails(client as never, 'm-inbox', { background: true });
      expect(client.getEmails).toHaveBeenCalled();
      expect(useEmailStore.getState().totalEmails).toBe(10853);
      expect(useEmailStore.getState().hasMoreEmails).toBe(true);
    } finally {
      useSettingsStore.setState({ emailsPerPage: settings });
      useEmailStore.setState(useEmailStore.getInitialState(), true);
    }
  });

  // An older build may have written the team notes folder of a group account.
  it('never brings back a team notes folder', () => {
    const notes = { id: 'g:notes', name: 'Team notes', isShared: true };
    const state = boot('/', { mailboxes: [...FOLDERS, notes], selectedMailbox: 'm-inbox' });
    expect(state.mailboxes.map((m) => m.id)).toEqual(['m-inbox', 'm-trash', 'shared-inbox']);
  });

  it('keeps the snapshot folder when the account has no inbox of its own', () => {
    const state = boot('/', { mailboxes: FOLDERS.slice(1), selectedMailbox: 'm-trash', emails: TRASH_ROWS });
    expect(state.selectedMailbox).toBe('m-trash');
  });
});
