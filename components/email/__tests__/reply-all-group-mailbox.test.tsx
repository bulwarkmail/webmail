import { act, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import './helpers/noop-resize-observer';

/**
 * Reply all keeps the address of the user's group (#2514). In the group's own
 * mailbox that address is the one the reply is written from, so a message to
 * the group alone has nobody else to answer.
 */

vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true, isCompact: false }),
  useMediaQuery: () => false,
}));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
const known = vi.hoisted(() => ({ ofB: [{ id: 'b', email: 'b@example.com', name: 'B' }, { id: 'team', email: 'team@example.com', name: 'Team' }] }));
vi.mock('@/hooks/use-pro-multi-account-identities', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/hooks/use-pro-multi-account-identities')>(),
  cachedIdentitiesForAccount: (login: string) => (login === 'login-b' ? known.ofB : undefined),
}));

const { EmailViewer } = await import('../email-viewer');
const { useMessageActionList } = await import('../message-actions');
const { useAuthStore } = await import('@/stores/auth-store');
const { useEmailStore } = await import('@/stores/email-store');
const { useIdentityStore } = await import('@/stores/identity-store');
const { useSettingsStore } = await import('@/stores/settings-store');
const { resetConfirmedGroups, useConfirmedGroups } = await import('@/lib/plugin-sandbox/account-kind');

const TEAM = 'team@example.com';
const mailboxes = [
  { id: 'inbox', name: 'Inbox', role: 'inbox', accountId: 'own', accountName: 'me@example.com' },
  { id: 'team:inbox', name: 'Inbox', role: 'inbox', isShared: true, accountId: 'team', accountName: TEAM },
] as unknown as Mailbox[];
const email = {
  id: 'e1', blobId: 'b1', threadId: 't1', mailboxIds: {}, keywords: { $seen: true },
  from: [{ email: 'bob@other.com' }], to: [{ email: TEAM }], subject: 'Hello team', receivedAt: '2026-01-05T09:30:00Z', preview: '', size: 100,
  textBody: [], htmlBody: [], bodyValues: {},
  attachments: [{ blobId: 'f1', name: 'offer.pdf', type: 'application/pdf', size: 10, disposition: 'attachment' }],
} as unknown as Email;

beforeEach(() => {
  const client = { getAccountId: () => 'own', getUsername: () => 'me@example.com', getSieveAccountId: () => null, getAccountInfo: (id: string) => (id === 'team' ? { name: TEAM, isPersonal: false } : null) };
  useConfirmedGroups.getState().groups.set(client, new Set(['team']));
  const identities = [{ id: 'me', email: 'me@example.com', name: 'Me' }, { id: 'team', email: TEAM, name: 'Team' }] as never;
  useAuthStore.setState({ client: client as never, activeAccountId: 'login', identities, getAllConnectedClients: () => new Map() });
  useIdentityStore.setState({ identities });
  useSettingsStore.setState({ toolbarPosition: 'header' });
  useEmailStore.setState({ mailboxes, viewingAccountId: null, accountMailboxes: {} });
});
afterEach(() => {
  resetConfirmedGroups();
  useAuthStore.setState({ client: null, activeAccountId: null, identities: [] });
  useIdentityStore.setState({ identities: [] });
});

describe.each([['the user\'s own mailbox', 'inbox', true], ['the group\'s mailbox', 'team:inbox', false]])('a message to the group alone in %s', (_name, selectedMailbox, offered) => {
  it(`${offered ? 'has' : 'has no'} Reply all in the reader's header`, async () => {
    useEmailStore.setState({ selectedMailbox });
    const { container } = await act(async () => render(
      <EmailViewer email={email} mailboxes={mailboxes} selectedMailbox={selectedMailbox} currentUserEmail="me@example.com" onReply={vi.fn()} onReplyAll={vi.fn()} />,
    ));
    expect(container.querySelector('[data-reader-action="reply"]')).not.toBeNull();
    expect(!!container.querySelector('[data-reader-action="reply_all"]')).toBe(offered);
  });

  it(`${offered ? 'has' : 'has no'} Reply all with attachments in its row's menu`, () => {
    useEmailStore.setState({ selectedMailbox });
    const { result } = renderHook(() => useMessageActionList({ email, onReplyWithAttachments: vi.fn() }));
    const keys = result.current.map((entry) => ('key' in entry ? entry.key : ''));
    expect(keys).toContain('reply_with_attachments');
    expect(keys.includes('reply_all_with_attachments')).toBe(offered);
  });
});

it("has no Reply all in a merged view for a message to the group alone in another login's group mailbox", async () => {
  const active = useAuthStore.getState().client!;
  useAuthStore.setState({ getClientForAccount: () => active as never });
  useIdentityStore.setState({ identities: [] });
  useAuthStore.setState({ identities: [] });
  useEmailStore.setState({ mailboxes: [mailboxes[0]], selectedMailbox: '', accountMailboxes: { 'login-b|team': [mailboxes[1]] } });
  const ofB = { ...email, mailboxIds: { 'team:inbox': true }, sourceClientAccountId: 'login-b', sourceAccountId: 'team' };
  const { container } = await act(async () => render(
    <EmailViewer email={ofB} mailboxes={[]} currentUserEmail="me@example.com" onReply={vi.fn()} onReplyAll={vi.fn()} />,
  ));
  expect(container.querySelector('[data-reader-action="reply"]')).not.toBeNull();
  expect(container.querySelector('[data-reader-action="reply_all"]')).toBeNull();
  const { result } = renderHook(() => useMessageActionList({ email: ofB, onReplyWithAttachments: vi.fn() }));
  expect(result.current.map((entry) => ('key' in entry ? entry.key : ''))).not.toContain('reply_all_with_attachments');
});

it('keeps Reply all for the group of a login that connects while the message is open', async () => {
  resetConfirmedGroups();
  useAuthStore.setState({ identities: [] });
  useIdentityStore.setState({ identities: [] });
  const groupClient = {
    getAccountId: () => 'b', getUsername: () => 'b@example.com', getSieveAccountId: () => null,
    getSharedAccounts: () => [{ id: 'team', name: TEAM, isPersonal: false }],
    getAccountInfo: (id: string) => (id === 'team' ? { name: TEAM, isPersonal: false } : null),
    getPrincipalTypes: async () => ({ team: 'group' }),
  };
  const toB = { ...email, to: [{ email: 'b@example.com' }], cc: [{ email: TEAM }], mailboxIds: { 'b-inbox': true }, sourceClientAccountId: 'login-b', sourceAccountId: 'b' } as unknown as Email;
  useEmailStore.setState({ selectedMailbox: '', accountMailboxes: { 'login-b': [{ ...mailboxes[0], id: 'b-inbox', accountId: 'b' }] } });
  const { container } = await act(async () => render(
    <EmailViewer email={toB} mailboxes={[]} currentUserEmail="me@example.com" onReply={vi.fn()} onReplyAll={vi.fn()} />,
  ));
  await act(async () => useAuthStore.setState((state) => ({
    getAllConnectedClients: () => new Map([['login-b', groupClient]]) as never,
    connectedAccountsRevision: state.connectedAccountsRevision + 1,
  })));
  expect(container.querySelector('[data-reader-action="reply_all"]')).not.toBeNull();
});
