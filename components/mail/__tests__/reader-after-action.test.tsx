import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { mailOrigin, markOrigin } from '@/lib/mail-origin';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useToastStore } from '@/stores/toast-store';
import { useEmailActions } from '../use-email-actions';

// With the next message opening after a delete, a move or the like, the next one is that of
// the message acted on. One opened by a link stands beside a list it isn't in.

vi.mock('@/i18n/catalog-ready', () => ({ isFullCatalogReady: () => true, waitForFullCatalog: async () => {} }));

const folder = (id: string, role?: string) => ({ id, name: id, role, accountId: 'acc', totalEmails: 2, unreadEmails: 2, totalThreads: 2, unreadThreads: 2 }) as unknown as Mailbox;
const folders = () => [folder('inbox', 'inbox'), folder('trash', 'trash'), folder('archive', 'archive'), folder('junk', 'junk'), folder('work')];
const message = (id: string, login: string): Email => markOrigin({
  id, threadId: `t-${id}`, subject: `${login} ${id}`, receivedAt: '2026-12-01T10:00:00Z', keywords: {}, mailboxIds: { inbox: true }, bodyValues: {},
} as unknown as Email, mailOrigin(`https://${login}.example`, 'acc', 'acc'));

const authAtStart = useAuthStore.getState();
const mailAtStart = useEmailStore.getState();
const WRITES = ['moveToTrash', 'moveEmail', 'markAsSpam', 'batchMoveEmails'] as const;
let clients: Record<string, Record<string, ReturnType<typeof vi.fn>>>;
const openEmail = vi.fn(async () => {});
const backToList = vi.fn();

const actions = () => renderHook(() => useEmailActions({
  client: clients.ann as never, selectedEmail: useEmailStore.getState().selectedEmail, emails: useEmailStore.getState().emails, viewMailboxes: folders(),
  selectedMailbox: 'inbox', isUnifiedView: false, disableThreading: false, isMobile: false,
  cursorOnly: false, paneConversationView: true, fullscreenReading: false, mailLayout: 'split', interfaceLayout: 'classic' as never,
  conversationThread: null, closePhoneConversation: () => {}, ask: { confirm: async () => true, place: (_at: string, row: React.ReactNode) => row, askingAt: null } as never,
  moveUnavailableHint: () => undefined, backToList, openEmail, showFolders: () => {},
})).result.current;
const each: Array<[string, (now: ReturnType<typeof actions>, email: Email) => Promise<unknown>]> = [
  ['delete', (now, email) => now.handleDelete(email)],
  ['archive', (now, email) => now.handleArchive(email)],
  ['move', (now, email) => now.handleMoveToMailbox(email.id, 'work', undefined, email)],
  ['spam', (now, email) => now.handleMarkAsSpam(email)],
];

beforeEach(() => {
  openEmail.mockClear();
  backToList.mockReset().mockImplementation(() => useEmailStore.setState({ selectedEmail: null }));
  useToastStore.setState({ toasts: [] });
  clients = Object.fromEntries(['ann', 'bob'].map((login) => [login, {
    getAccountId: vi.fn(() => 'acc'), getServerUrl: vi.fn(() => `https://${login}.example`), getMailboxes: vi.fn(async () => folders()),
    getThread: vi.fn(async (id: string) => ({ id, emailIds: [id.slice(2)] })), getEmailFields: vi.fn(async () => []),
    ...Object.fromEntries(WRITES.map((name) => [name, vi.fn(async () => undefined)])),
  }]));
  useAuthStore.setState({
    activeAccountId: 'ann', client: clients.ann as never, getClientForAccount: ((id: string) => clients[id]) as never,
    getAllConnectedClients: (() => new Map(Object.entries(clients))) as never,
  });
  useSettingsStore.setState({ deleteAction: 'trash', confirmDelete: false, confirmArchive: false, archiveMode: 'single', disableThreading: false } as never);
  useEmailStore.setState({
    ...useEmailStore.getInitialState(), mailboxes: folders(), accountMailboxes: { bob: folders() }, selectedMailbox: 'inbox',
    emails: [message('m1', 'ann'), message('m2', 'ann')], listRows: [{ key: 'm1', members: ['m1'] }, { key: 'm2', members: ['m2'] }],
    fetchMailboxes: vi.fn(), fetchAccountMailboxes: vi.fn(), refreshCurrentMailbox: vi.fn(),
  } as never, true);
});
afterEach(() => {
  vi.restoreAllMocks();
  useAuthStore.setState(authAtStart, true);
  useEmailStore.setState(mailAtStart, true);
});
const wrote = (login: string) => WRITES.filter((name) => clients[login][name].mock.calls.some(([id]) => [id].flat().includes('m1')));

describe.each(each)('after %s', (_name, run) => {
  it('the next message of the list opens', async () => {
    const open = useEmailStore.getState().emails[0];
    useEmailStore.setState({ selectedEmail: open });
    const now = actions();
    await act(async () => { await run(now, open); });
    expect(openEmail).toHaveBeenCalledWith(expect.objectContaining({ subject: 'ann m2' }));
    expect(wrote('ann')).toHaveLength(1);
  });

  it('none does beside a list the message isn\'t in', async () => {
    const open = message('m1', 'bob');
    useEmailStore.setState({ selectedEmail: open });
    const now = actions();
    await act(async () => { await run(now, open); });
    expect([wrote('ann'), wrote('bob').length]).toEqual([[], 1]);
    expect(openEmail).not.toHaveBeenCalled();
    expect(useEmailStore.getState().selectedEmail).toBeNull();
    expect(useEmailStore.getState().emails.map((email) => email.subject)).toEqual(['ann m1', 'ann m2']);
  });
});
