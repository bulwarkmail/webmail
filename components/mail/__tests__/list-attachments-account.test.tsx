import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Attachment, Email, Mailbox } from '@/lib/jmap/types';
import { EmailList } from '@/components/email/email-list';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { reloadListAttachmentMemory } from '@/lib/list-attachment-memory';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useMailAttachments } from '../use-mail-attachments';

// Stalwart's message and thread ids repeat between accounts, and the list
// keeps its rows across a folder switch. A row that goes on with another
// account's message of the same id has to show that message's attachments.

vi.mock('../use-open-attachment', () => ({ useOpenAttachment: () => ({ openAttachment: vi.fn() }) }));
vi.mock('@/hooks/use-email-drag', () => ({ useEmailDrag: () => ({ dragHandlers: {}, isDragging: false }) }));
vi.mock('@/components/ui/avatar', () => ({ Avatar: () => null }));

const part = (name: string, over: Partial<Attachment> = {}) =>
  ({ partId: '2', blobId: `blob-${name}`, name, type: 'text/plain', size: 10, disposition: 'attachment', ...over }) as Attachment;

/** A login's client that answers for its accounts: file name by account and message id. */
function clientOf(ownAccount: string, files: Record<string, Record<string, Attachment[]>>) {
  const getEmailAttachments = vi.fn(async (ids: string[], accountId?: string) =>
    new Map(ids.map((id) => [id, files[accountId ?? ownAccount]?.[id] ?? []])));
  return {
    getEmailAttachments, hasClientFeature: () => true, getAccountId: () => ownAccount,
    getSieveAccountId: () => null, getCapabilities: () => ({}),
  };
}

const folder = (id: string, over: Partial<Mailbox> = {}) =>
  ({ id, name: id, role: 'inbox', unreadEmails: 0, totalEmails: 1, ...over }) as unknown as Mailbox;
const OWN = folder('inbox');
const SHARED = folder('team:inbox', { isShared: true, accountId: 'team', originalId: 'inbox' });

const mail = (id: string, subject: string, over: Partial<Email> = {}): Email => ({
  id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: { $seen: true }, size: 1, receivedAt: '2026-12-28T10:00:00Z',
  subject, from: [{ name: 'Ann', email: 'ann@example.org' }], hasAttachment: true, ...over,
});

interface View {
  emails: Email[];
  /** The login's folder list. */
  folders?: Mailbox[];
  mailbox?: Mailbox;
  login?: string;
  searchQuery?: string;
}

/** The list with the loader the mail page hands it. */
function Page({ emails, folders = [OWN, SHARED], mailbox = OWN, login = 'carol', searchQuery = '' }: View) {
  const { loadListAttachments } = useMailAttachments({
    client: useAuthStore((state) => state.client), activeAccountId: login, emails, selectedEmail: null, viewingAccountId: null,
    viewMailboxes: folders, selectedMailbox: mailbox.id, searchQuery, searchFilters: DEFAULT_SEARCH_FILTERS, searchMailboxId: '',
  });
  return <EmailList emails={emails} loadAttachments={loadListAttachments} onOpenAttachment={() => {}} />;
}

const signIn = (login: string, client: ReturnType<typeof clientOf>) => useAuthStore.setState({
  activeAccountId: login, client, getClientForAccount: (id: string) => (id === login ? client : undefined),
} as never);
/** The chips' request goes out after a short wait and answers in a later task. */
const answered = () => act(async () => { await vi.advanceTimersByTimeAsync(200); });

const authAtStart = useAuthStore.getState();
const mailAtStart = useEmailStore.getState();
const accountsAtStart = useAccountStore.getState();
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  reloadListAttachmentMemory();
  useSettingsStore.setState({ density: 'regular', showAttachmentChips: true, interfaceLayout: 'default' } as never);
  useEmailStore.setState({ mailboxes: [OWN, SHARED], selectedMailbox: 'inbox' });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const height = this.hasAttribute('data-index') ? 100 : 600;
    return { x: 0, y: 0, width: 600, height, top: 0, left: 0, right: 600, bottom: height, toJSON: () => ({}) } as DOMRect;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  useAuthStore.setState(authAtStart, true);
  useEmailStore.setState(mailAtStart, true);
  useAccountStore.setState(accountsAtStart, true);
});

const carol = () => clientOf('carol-acc', { 'carol-acc': { a: [part('event.ics')] }, team: { a: [part('report.txt')] } });

describe('the attachments of a row kept for another account\'s message with the same id', () => {
  it('are the shared mailbox\'s after its folder is opened, and the own ones on the way back', async () => {
    const client = carol();
    signIn('carol', client);
    const own = [mail('a', 'Invitation')];
    const { rerender } = render(<Page emails={own} />);
    await answered();
    expect(screen.getByTitle('event.ics')).toBeInTheDocument();

    rerender(<Page emails={[mail('a', 'Report')]} mailbox={SHARED} />);
    // Not for a moment the other account's file.
    expect(screen.queryByTitle('event.ics')).toBeNull();
    await answered();
    expect(screen.getByTitle('report.txt')).toBeInTheDocument();

    rerender(<Page emails={[...own]} />);
    expect(screen.queryByTitle('report.txt')).toBeNull();
    expect(screen.getByTitle('event.ics')).toBeInTheDocument();
    expect(client.getEmailAttachments.mock.calls).toEqual([[['a'], undefined], [['a'], 'team']]);
  });

  it('stay the old folder\'s until the new folder\'s rows are there', async () => {
    const client = carol();
    signIn('carol', client);
    const own = [mail('a', 'Invitation')];
    const { rerender } = render(<Page emails={own} />);
    await answered();
    rerender(<Page emails={own} mailbox={SHARED} />);
    await answered();
    expect(screen.getByTitle('event.ics')).toBeInTheDocument();
    expect(client.getEmailAttachments).toHaveBeenCalledTimes(1);
  });

  it('stay the old folder\'s when a row is starred before the new rows are there', async () => {
    const client = carol();
    signIn('carol', client);
    const own = mail('a', 'Invitation');
    const { rerender } = render(<Page emails={[own]} />);
    await answered();
    rerender(<Page emails={[{ ...own, keywords: { $flagged: true } }]} mailbox={SHARED} />);
    await answered();
    expect(screen.getByTitle('event.ics')).toBeInTheDocument();
    expect(client.getEmailAttachments).toHaveBeenCalledTimes(1);
  });

  it('are the shared mailbox\'s when its rows are there before the folder list', async () => {
    const client = carol();
    signIn('carol', client);
    const rows = [mail('a', 'Report')];
    const { rerender } = render(<Page emails={rows} mailbox={SHARED} folders={[]} />);
    await answered();
    rerender(<Page emails={rows} mailbox={SHARED} />);
    await answered();
    expect(screen.getByTitle('report.txt')).toBeInTheDocument();
    expect(client.getEmailAttachments.mock.calls).toEqual([[['a'], 'team']]);
  });

  it('come once a login connects whose rows were there before', async () => {
    const client = carol();
    signIn('carol', client);
    useAuthStore.setState({ client: null, getClientForAccount: () => undefined });
    render(<Page emails={[mail('a', 'Invitation')]} />);
    await answered();
    expect(screen.queryByTitle('event.ics')).toBeNull();
    act(() => signIn('carol', client));
    await answered();
    expect(screen.getByTitle('event.ics')).toBeInTheDocument();
    expect(client.getEmailAttachments).toHaveBeenCalledTimes(1);
  });

  it('come once another login of a merged list connects', async () => {
    const [mine, dave] = [carol(), clientOf('dave-acc', { 'dave-acc': { a: [part('plan.pdf')] } })];
    signIn('carol', mine);
    render(<Page emails={[mail('a', 'Plan', { sourceClientAccountId: 'dave', sourceAccountId: 'dave-acc' })]} />);
    await answered();
    expect(screen.queryByTitle('plan.pdf')).toBeNull();
    act(() => {
      useAuthStore.setState({ getClientForAccount: (id: string) => ({ carol: mine, dave }[id]) } as never);
      useAccountStore.setState({ accounts: [{ id: 'dave', isConnected: true }] } as never);
    });
    await answered();
    expect(screen.getByTitle('plan.pdf')).toBeInTheDocument();
  });

  it('are the other login\'s after a switch between two logins', async () => {
    signIn('carol', carol());
    const { rerender } = render(<Page emails={[mail('a', 'Invitation')]} />);
    await answered();
    act(() => { signIn('dave', clientOf('dave-acc', { 'dave-acc': { a: [part('plan.pdf')] } })); });
    rerender(<Page emails={[mail('a', 'Plan')]} login="dave" />);
    expect(screen.queryByTitle('event.ics')).toBeNull();
    await answered();
    expect(screen.getByTitle('plan.pdf')).toBeInTheDocument();
  });

  // The rows of the unified inbox and of a search over several accounts name their own account.
  it('are each account\'s own in a list that mixes accounts', async () => {
    signIn('carol', carol());
    const stamped = (account: string, subject: string) => mail('a', subject, { sourceClientAccountId: 'carol', sourceAccountId: account });
    const { rerender } = render(<Page emails={[mail('a', 'Report')]} mailbox={SHARED} />);
    await answered();
    expect(screen.getByTitle('report.txt')).toBeInTheDocument();
    rerender(<Page emails={[stamped('carol-acc', 'Invitation')]} mailbox={SHARED} searchQuery="a" />);
    expect(screen.queryByTitle('report.txt')).toBeNull();
    await answered();
    expect(screen.getByTitle('event.ics')).toBeInTheDocument();
    rerender(<Page emails={[stamped('team', 'Report')]} mailbox={SHARED} searchQuery="b" />);
    expect(screen.queryByTitle('event.ics')).toBeNull();
    await answered();
    expect(screen.getByTitle('report.txt')).toBeInTheDocument();
  });

  it('are neither asked for again nor hidden when a message is read or starred', async () => {
    const client = carol();
    signIn('carol', client);
    const { rerender } = render(<Page emails={[mail('a', 'Report')]} mailbox={SHARED} />);
    await answered();
    rerender(<Page emails={[mail('a', 'Report', { keywords: { $flagged: true } })]} mailbox={SHARED} />);
    expect(screen.getByTitle('report.txt')).toBeInTheDocument();
    await answered();
    expect(client.getEmailAttachments).toHaveBeenCalledTimes(1);
  });
});
