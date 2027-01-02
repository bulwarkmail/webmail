import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { folderToEmpty } from '@/lib/__tests__/helpers/folder-to-empty';
import { clients, everything, put, signInBoth, writes } from '@/lib/__tests__/helpers/two-logins';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { EmailList } from '@/components/email/email-list';
import type { MailAsk } from '@/components/email/mail-ask';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useToastStore } from '@/stores/toast-store';
import { useFolderActions } from '../use-folder-actions';

// `me` is the active login, `them` is signed in beside it. Every id is in both, the Trash and `old`
// below it too. The rest of the texts can still be on its way when the Trash is to be emptied.

const texts = vi.hoisted(() => ({ ready: true, arrive: () => {} }));
vi.mock('@/i18n/catalog-ready', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/i18n/catalog-ready')>(),
  isFullCatalogReady: () => texts.ready,
  waitForFullCatalog: () => new Promise<void>((resolve) => { texts.arrive = resolve; }),
}));
const asked = vi.hoisted(() => ({ confirm: null as unknown }));
vi.mock('@/components/email/mail-ask', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/components/email/mail-ask')>();
  return { ...original, useMailAskHere: () => ({ ask: { confirm: asked.confirm, place: (_at: string, row: unknown) => row, askingAt: null }, around: (node: unknown) => node }) };
});
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));

const initialAuth = useAuthStore.getState();
const store = () => useEmailStore.getState();
const toasts = () => useToastStore.getState().toasts.map(({ type, title }) => `${type} ${title}`);
const TREE_CHANGED = 'error mailbox_context_menu.tree_changed';
const openTheirs = () => store().selectAccountMailbox('them', 'trash');
let confirm: ReturnType<typeof vi.fn<MailAsk['confirm']>>;
let all: Record<string, string>;

beforeEach(async () => {
  signInBoth();
  for (const login of ['me', 'them'] as const) { put('t', ['trash'], { login }); put('o', ['old'], { login }); put('w', ['work'], { login }); }
  all = everything();
  texts.ready = true;
  asked.confirm = confirm = vi.fn<MailAsk['confirm']>().mockResolvedValue(true);
  useToastStore.setState({ toasts: [] });
  useEmailStore.setState({ ...useEmailStore.getInitialState(), mailboxes: await clients.me.getAllMailboxes(), accountMailboxes: { them: await clients.them.getMailboxes() }, selectedMailbox: 'trash' }, true);
});
afterEach(() => { clearAllHooks(); vi.unstubAllGlobals(); useAuthStore.setState(initialAuth, true); });

const ways: Array<[string, () => () => Promise<unknown>]> = [
  ['the folder menu', () => {
    const { result } = renderHook(() => useFolderActions({
      client: clients.me, mailboxes: store().mailboxes, selectedMailbox: 'trash', ask: { confirm } as unknown as MailAsk,
      openFolder: async (id) => store().selectAccountMailbox(null, id), showListOnPhone: () => {}, buildPopulatedUnifiedAccounts: async () => [],
    }));
    return () => result.current.handleEmptyFolder('trash', true);
  }],
  ['the line above the list', () => {
    render(<EmailList emails={[]} />);
    const button = screen.getAllByRole('button', { name: 'mail_p2_folders.empty_trash' })[0];
    return async () => { fireEvent.click(button); };
  }],
];

describe.each(ways)('emptying the Trash from %s', (_way, prepare) => {
  const settle = () => act(async () => { for (let i = 0; i < 20; i++) await new Promise((done) => setTimeout(done, 0)); });

  it('empties the one of the login it was clicked in', async () => {
    const empty = prepare();
    await act(async () => { await empty(); });
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(everything()).toEqual({ 'me own w': 'work', 'them own t': 'trash', 'them own o': 'old', 'them own w': 'work' });
  });

  it('asks nothing when the Trash of another login was opened before the question', async () => {
    texts.ready = false;
    const empty = prepare();
    await act(async () => { void empty(); });
    act(openTheirs);
    await act(async () => { texts.arrive(); });
    await settle();
    expect([confirm.mock.calls.length, writes(), everything()]).toEqual([0, [], all]);
  });

  it('empties nothing and says so when it was opened with the yes', async () => {
    confirm.mockImplementation(async () => { openTheirs(); return true; });
    const empty = prepare();
    await act(async () => { await empty(); });
    await settle();
    expect([writes(), everything(), toasts()]).toEqual([[], all, [TREE_CHANGED]]);
  });

  it('empties nothing when another login became the active one with the yes', async () => {
    const theirs = await clients.them.getAllMailboxes();
    confirm.mockImplementation(async () => {
      useAuthStore.setState({ activeAccountId: 'them', client: clients.them as never });
      useEmailStore.setState({ mailboxes: theirs });
      return true;
    });
    const empty = prepare();
    await act(async () => { await empty(); });
    await settle();
    expect([confirm.mock.calls.length, writes(), everything()]).toEqual([1, [], all]);
  });

  it('empties nothing and says so when the id is another folder\'s by the yes', async () => {
    confirm.mockImplementation(async () => {
      useEmailStore.setState(({ mailboxes }) => ({ mailboxes: mailboxes.map((folder) => (folder.id === 'trash' ? { ...folder, name: 'Plans', role: undefined } : folder)) }));
      return true;
    });
    const empty = prepare();
    await act(async () => { await empty(); });
    await settle();
    expect([writes(), everything(), toasts()]).toEqual([[], all, [TREE_CHANGED]]);
  });

  it('empties nothing and says so when it was opened while a plugin was asked', async () => {
    emailHooks.onBeforeMailboxEmpty.register('t', () => { openTheirs(); return true; });
    const empty = prepare();
    await act(async () => { await empty(); });
    await settle();
    expect([writes(), everything(), toasts()]).toEqual([[], all, [TREE_CHANGED]]);
  });
});

it('the store empties no folder that the login on screen does not list', async () => {
  await expect(store().emptyMailbox(clients.me, 'elsewhere', folderToEmpty(store(), 'elsewhere'))).rejects.toThrow();
  expect(writes()).toEqual([]);
});

it('shows Empty Trash above the list for a shared folder of a second login and empties that account', async () => {
  put('st', ['trash'], { login: 'them', account: 'team' });
  const shared = (await clients.them.getAllMailboxes()).filter((mb) => mb.isShared);
  const teamTrash = shared.find((mb) => mb.role === 'trash')!;
  expect(everything()['them team st']).toBe('trash');
  useEmailStore.setState({
    viewingAccountId: 'them',
    accountMailboxes: { them: await clients.them.getMailboxes() },
    accountSharedMailboxes: { them: shared },
    selectedMailbox: teamTrash.id,
  });
  const row = { id: 'st', threadId: 't-st', mailboxIds: { [teamTrash.originalId!]: true }, keywords: {}, subject: 'st', from: [], to: [], receivedAt: '2026-12-01T00:00:00Z', size: 10, hasAttachment: false };
  render(<EmailList emails={[row as never]} />);
  const button = screen.getByRole('button', { name: 'mail_p2_folders.empty_trash' });
  fireEvent.click(button);
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(everything()['them team st']).toBeUndefined();
  expect(everything()['me own t']).toBe('trash');
  expect(everything()['them own t']).toBe('trash');
});
