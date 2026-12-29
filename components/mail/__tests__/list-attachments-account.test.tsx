import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Attachment, Email, Mailbox } from '@/lib/jmap/types';
import { EmailList } from '@/components/email/email-list';
import { mailOrigin, markOrigin } from '@/lib/mail-origin';
import { reloadListAttachmentMemory } from '@/lib/list-attachment-memory';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useMailAttachments } from '../use-mail-attachments';

// The list keeps its rows across a folder switch: a row shows the attachments
// of the message it stands for now.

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
    getEmailAttachments, hasClientFeature: () => true, getAccountId: () => ownAccount, getServerUrl: () => 'https://mail.example',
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

/** A message as the client reads it from `account`. */
const read = (own: string, account: string, subject: string, over: Partial<Email> = {}) =>
  markOrigin(mail('a', subject, over), mailOrigin('https://mail.example', own, account));

/** The list with the loader the mail page hands it. */
function Page({ emails }: { emails: Email[] }) {
  const { loadListAttachments } = useMailAttachments({ client: useAuthStore((state) => state.client), selectedEmail: null });
  return <EmailList emails={emails} loadAttachments={loadListAttachments} onOpenAttachment={() => {}} />;
}
const open = (mailbox: Mailbox, searchQuery = '') => act(() => { useEmailStore.setState({ selectedMailbox: mailbox.id, searchQuery }); });

const signIn = (login: string, client: ReturnType<typeof clientOf>) => useAuthStore.setState({
  activeAccountId: login, client, getClientForAccount: (id: string) => (id === login ? client : undefined), getAllConnectedClients: () => new Map([[login, client]]),
} as never);
/** The chips' request goes out after a short wait and answers in a later task. */
const answered = () => act(async () => { await vi.advanceTimersByTimeAsync(200); });

const authAtStart = useAuthStore.getState();
const mailAtStart = useEmailStore.getState();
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
});

const carol = () => clientOf('carol-acc', { 'carol-acc': { a: [part('event.ics')] }, team: { a: [part('report.txt')] } });

describe('the attachments of a row the list keeps', () => {
  it('are those of the folder opened, and the ones before on the way back', async () => {
    const client = carol();
    signIn('carol', client);
    const own = [read('carol-acc', 'carol-acc', 'Invitation')];
    const { rerender } = render(<Page emails={own} />);
    await answered();
    expect(screen.getByTitle('event.ics')).toBeInTheDocument();

    // The old rows stay until the new ones are there, also one starred meanwhile.
    open(SHARED);
    rerender(<Page emails={[{ ...own[0], keywords: { $flagged: true } }]} />);
    await answered();
    expect(screen.getByTitle('event.ics')).toBeInTheDocument();

    rerender(<Page emails={[read('carol-acc', 'team', 'Report')]} />);
    // Not for a moment the file of the message before.
    expect(screen.queryByTitle('event.ics')).toBeNull();
    await answered();
    expect(screen.getByTitle('report.txt')).toBeInTheDocument();

    open(OWN);
    rerender(<Page emails={own} />);
    expect(screen.queryByTitle('report.txt')).toBeNull();
    expect(screen.getByTitle('event.ics')).toBeInTheDocument();
    expect(client.getEmailAttachments.mock.calls).toEqual([[['a'], undefined], [['a'], 'team']]);
  });

  it('come once a login connects whose rows were there before', async () => {
    const client = carol();
    signIn('carol', client);
    useAuthStore.setState({ client: null, getClientForAccount: () => undefined, getAllConnectedClients: () => new Map() });
    // As kept from the last visit.
    render(<Page emails={[read('carol-acc', 'carol-acc', 'Invitation')]} />);
    await answered();
    expect(screen.queryByTitle('event.ics')).toBeNull();
    act(() => signIn('carol', client));
    await answered();
    expect(screen.getByTitle('event.ics')).toBeInTheDocument();
    expect(client.getEmailAttachments).toHaveBeenCalledTimes(1);
  });

  it('are asked for once when the list kept from the last visit is read again', async () => {
    const client = carol();
    signIn('carol', client);
    const { rerender } = render(<Page emails={[mail('a', 'Invitation')]} />);
    rerender(<Page emails={[read('carol-acc', 'carol-acc', 'Invitation')]} />);
    await answered();
    expect(screen.getByTitle('event.ics')).toBeInTheDocument();
    expect(client.getEmailAttachments).toHaveBeenCalledTimes(1);
  });

  it('are those of the login switched to', async () => {
    signIn('carol', carol());
    const { rerender } = render(<Page emails={[read('carol-acc', 'carol-acc', 'Invitation')]} />);
    await answered();
    act(() => { signIn('dave', clientOf('dave-acc', { 'dave-acc': { a: [part('plan.pdf')] } })); });
    rerender(<Page emails={[read('dave-acc', 'dave-acc', 'Plan')]} />);
    expect(screen.queryByTitle('event.ics')).toBeNull();
    await answered();
    expect(screen.getByTitle('plan.pdf')).toBeInTheDocument();
  });

  // The rows of the unified inbox and of a search over several accounts name their own account.
  it('are each account\'s own in a list that mixes accounts', async () => {
    signIn('carol', carol());
    const stamped = (account: string, subject: string) => read('carol-acc', account, subject, { sourceClientAccountId: 'carol', sourceAccountId: account });
    open(SHARED);
    const { rerender } = render(<Page emails={[read('carol-acc', 'team', 'Report')]} />);
    await answered();
    expect(screen.getByTitle('report.txt')).toBeInTheDocument();
    open(SHARED, 'a');
    rerender(<Page emails={[stamped('carol-acc', 'Invitation')]} />);
    expect(screen.queryByTitle('report.txt')).toBeNull();
    await answered();
    expect(screen.getByTitle('event.ics')).toBeInTheDocument();
  });
});
