import React, { Suspense, lazy } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { forgetRememberedGroups, resetConfirmedGroups, useConfirmedGroups } from '@/lib/plugin-sandbox/account-kind';
import { useIdentityStore } from '@/stores/identity-store';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { usePolicyStore } from '@/stores/policy-store';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { DEFAULT_ORGANISATION_POLICY } from '@/lib/admin/organisation-policy';
import { LABEL_PRESETS } from '@/lib/classification/presets';
import { clearAllHooks } from '@/lib/plugin-hooks';

// Login B's Inbox is open in the Pro sidebar while login A is active, and one
// of B's messages is in the reader. The quick reply box under it must not
// send the reply through A, from A's address: it goes to the full composer
// with the typed text, or, while B has no connection, sends nothing and
// keeps the text.

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
const reader = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: (props: Record<string, unknown>) => {
    reader.props = props;
    return <div>reader</div>;
  },
}));
const composer = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
vi.mock('@/components/email/email-composer', () => ({
  EmailComposer: (props: Record<string, unknown>) => {
    composer.props = props;
    return <div>composer</div>;
  },
}));
vi.mock('@/components/layout/sidebar', () => ({ Sidebar: () => null }));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/calendar-event-notification-toaster', () => ({ CalendarEventNotificationToaster: () => null }));
vi.mock('@/components/layout/share-notification-toaster', () => ({ ShareNotificationToaster: () => null }));
vi.mock('@/components/layout/mobile-header', () => ({ MobileHeader: () => null }));
vi.mock('@/components/email/message-list-tabs', () => ({ useMessageListPanelProps: (id: string) => ({ id }), MessageListTabs: () => null }));
vi.mock('@/components/search/search-box', () => ({ SearchBox: () => null }));
vi.mock('@/components/tour/tour-provider', () => ({ useTour: () => ({ activeTour: null, registerStep: vi.fn() }) }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }), getCachedConfig: () => ({ rememberMeEnabled: true }) }));
vi.mock('@/hooks/use-identity-sync', () => ({ useIdentitySync: () => {} }));
vi.mock('@/hooks/use-pro-multi-account-identities', () => ({ useProMultiAccountIdentities: () => [] }));
vi.mock('@/hooks/use-pro-multi-account-mailboxes', () => ({ useProMultiAccountMailboxes: () => {} }));
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => null, canWopiOpen: () => false }));
vi.mock('@/hooks/use-browser-navigation', () => ({ useBrowserNavigation: () => {} }));
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
  useIsDesktop: () => true,
}));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));
vi.mock('@/components/email/email-list', () => ({ EmailList: () => <div>message list</div> }));

const { MailApp } = await import('../mail-app');

function mailbox(id: string, role: string, accountId: string): Mailbox {
  return {
    id, originalId: id, name: role, role, accountId, isShared: false,
    sortOrder: 0, totalEmails: 1, unreadEmails: 0, totalThreads: 1, unreadThreads: 0, isSubscribed: true,
  } as Mailbox;
}
const own = [mailbox('a', 'inbox', 'ee')];
const theirs = [mailbox('a', 'inbox', 'ef')];
const message = {
  id: 'eaaaaab', threadId: 't-b', subject: 'B payroll', receivedAt: '2026-11-11T10:00:00Z', keywords: { $seen: true }, mailboxIds: { a: true },
  from: [{ name: 'Sam', email: 'sam@example.org' }], to: [{ email: 'b@example.org' }], messageId: ['m@example.org'],
  bodyValues: { '1': { value: 'B payroll' } }, textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [{ partId: '1', type: 'text/plain' }],
  attachments: [], size: 10,
} as unknown as Email;

function makeClient(account: string) {
  return {
    getAccountId: () => account, getUsername: () => `${account}@example.org`, getServerUrl: () => `https://${account}.example.org`,
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null, getSharedAccounts: () => [],
    getMailboxes: vi.fn().mockResolvedValue(account === 'ee' ? own : theirs),
    getEmails: vi.fn().mockResolvedValue({ emails: [message], hasMore: false, total: 1 }),
    getEmail: vi.fn().mockResolvedValue(null),
    getThreadEmails: vi.fn().mockResolvedValue([]), getThread: vi.fn().mockResolvedValue(null),
  };
}

let active: ReturnType<typeof makeClient>;
let other: ReturnType<typeof makeClient> | undefined;
let sendEmail: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  clearAllHooks();
  reader.props = null;
  composer.props = null;
  active = makeClient('ee');
  other = makeClient('ef');
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: active as never, activeAccountId: 'login-a',
    identities: [{ id: 'id-a', email: 'a@example.org', name: 'A' }] as never,
    getClientForAccount: (id: string) => (id === 'login-a' ? active : id === 'login-b' ? other : undefined) as never,
    getAllConnectedClients: () => new Map<string, unknown>([['login-a', active], ...(other ? [['login-b', other] as [string, unknown]] : [])]) as never,
  });
  useSettingsStore.setState({
    enableUnifiedMailbox: false, mailLayout: 'split', markAsReadDelay: -1,
    sendConfirmation: false, placeholderWarningEnabled: false, attachmentReminderEnabled: false, sendDelaySeconds: 0,
  } as never);
  sendEmail = vi.fn().mockResolvedValue({ emailId: 'sent-1' });
  useEmailStore.setState({
    emails: [message], selectedEmail: message, selectedMailbox: 'a', selectedKeyword: null, mailboxes: own,
    viewingAccountId: 'login-b', accountMailboxes: { 'login-b': theirs },
    isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
    selectedEmailKeys: new Set(), processingReadStatus: new Set(), threadEmailsCache: new Map(), expandedThreadIds: new Set(),
    fetchMailboxes: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
    sendEmail,
  } as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function quickReply(text: string) {
  render(<MailApp />);
  await screen.findByText('reader', {}, { timeout: 5000 });
  const send = reader.props?.onQuickReply as (body: string) => Promise<boolean>;
  expect(send).toBeTypeOf('function');
  let outcome: boolean | undefined;
  await act(async () => {
    outcome = await send(text);
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  return outcome;
}

describe('the quick reply under a message of another login', () => {
  it('sends nothing through the active login and opens the full composer with the text', async () => {
    await quickReply('Thanks, see you there');
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await screen.findByText('composer')).toBeTruthy();
    expect(composer.props?.mode).toBe('reply');
  });

  it('keeps the text while that login has no connection', async () => {
    other = undefined;
    const outcome = await quickReply('Thanks, see you there');
    expect(outcome).toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(screen.queryByText('composer')).toBeNull();
  });
});

describe('quick reply from the active login', () => {
  beforeEach(() => {
    useEmailStore.setState({ viewingAccountId: null });
  });

  afterEach(() => {
    usePolicyStore.setState({ policy: DEFAULT_POLICY });
  });

  it('keeps the primary logo linked on a quick reply from another address', async () => {
    const logo = 'https://brand.example/primary.png';
    useSettingsStore.setState({ signatureReplyForwardEnabled: true });
    useIdentityStore.setState({ identities: [
      { id: 'a', email: 'a@example.org', htmlSignature: `<img src="${logo}" class="bulwark-embed">` },
      { id: 'b', email: 'b@example.org' },
    ] } as never);
    await quickReply('Hello');
    expect(sendEmail.mock.calls[0][7]).toBe('b@example.org');
    expect(sendEmail.mock.calls[0][10]).toContain(logo);
    expect(sendEmail.mock.calls[0][10]).not.toContain('bulwark-embed');
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/api/inline-image'))).toBe(false);
  });

  it.each([[true, true], [false, undefined]])('requires secure delivery by default where the server takes it (%s) (#2265)', async (offered, requireTls) => {
    useSettingsStore.setState({ requireTlsDefault: true } as never);
    Object.assign(active, { supportsSubmissionExtension: (name: string) => offered && name === 'REQUIRETLS' });
    await quickReply('See you there');
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect((sendEmail.mock.calls[0].at(-1) as { requireTls?: boolean }).requireTls).toBe(requireTls);
    useSettingsStore.setState({ requireTlsDefault: false } as never);
  });

  it('opens the composer instead of sending when the default label requires encryption', async () => {
    const label = { ...LABEL_PRESETS[0].list[0], requireEncryption: true };
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, organisation: {
      ...DEFAULT_ORGANISATION_POLICY,
      labels: { ...DEFAULT_ORGANISATION_POLICY.labels, list: [label], defaultId: label.id },
    } } });
    // Not sent, and nothing left to do for the box: the text is in the composer.
    expect(await quickReply('See you there')).toBeUndefined();
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await screen.findByText('composer')).toBeTruthy();
    expect(useToastStore.getState().toasts.map(t => t.title)).toContain('classification.encryption_required');
  });

  it('keeps the text when a protection rule blocks the reply', async () => {
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, organisation: {
      ...DEFAULT_ORGANISATION_POLICY,
      dataProtection: { rules: [{ id: 'project', action: 'block', message: 'Remove the project name.',
        detector: 'phrase', phrase: 'Falcon', externalOnly: false, exceptDomains: [] }] },
    } } });
    expect(await quickReply('Meet about Falcon')).toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts.map(t => t.title)).toContain('Remove the project name.');
  });
});

// #2525: the open team folder says nothing about a message of the own inbox.
describe('a quick reply to a message of the own inbox while the team folder is open', () => {
  const TEAM = 'team@example.org';
  const team = { ...mailbox('tt:a', 'inbox', 'tt'), originalId: 'a', isShared: true, accountName: TEAM } as Mailbox;
  const toMeCcTeam = { ...message, to: [{ email: 'a@example.org' }], cc: [{ email: TEAM }] } as Email;
  beforeEach(() => {
    useIdentityStore.setState({ identities: [{ id: 'id-a', email: 'a@example.org', name: 'A' }, { id: 'id-team', email: TEAM, name: 'Team' }] as never });
    useEmailStore.setState({ viewingAccountId: null, accountMailboxes: {}, mailboxes: [...own, team], selectedMailbox: 'tt:a' });
  });
  afterEach(() => useIdentityStore.setState({ identities: [] }));

  it('goes out from the own address when a search over all folders found the message', async () => {
    const hit = { ...toMeCcTeam, sourceClientAccountId: 'login-a', sourceAccountId: 'ee' };
    useEmailStore.setState({ emails: [hit], selectedEmail: hit, searchQuery: 'payroll' });
    await quickReply('Thanks');
    expect(sendEmail.mock.calls[0][7]).toBe('a@example.org');
  });

  it('is kept as a draft from the own address when the team folder was opened after it was typed', async () => {
    const createDraft = vi.fn(async (...args: unknown[]) => `draft-${args.length}`);
    Object.assign(active, { createDraft });
    render(<MailApp />);
    await screen.findByText('reader', {}, { timeout: 5000 });
    const save = reader.props?.onSaveQuickReplyDraft as (body: string, extra: object) => Promise<string>;
    await act(async () => { await save('Half a reply', { email: toMeCcTeam, login: 'login-a' }); });
    expect(createDraft.mock.calls[0][6]).toBe('a@example.org');
  });
});

// #2699: the group wrote to the user's personal address, opened in the personal
// Inbox: the quick reply goes to the group and out from the personal identity.
describe('a quick reply to a message a group identity sent to the personal inbox', () => {
  const TEAM = 'team@example.org';

  beforeEach(() => {
    Object.assign(active, {
      getSharedAccounts: () => [{
        id: 'team-acct', name: TEAM, isPrimary: false,
        capabilities: { mail: true, sieve: false, calendars: false, contacts: false, filenode: false },
      }],
      getAccountInfo: (id: string) => (id === 'team-acct'
        ? { name: TEAM, isPersonal: false, isReadOnly: false, accountCapabilities: {} }
        : null),
      getPrincipalTypes: async () => ({ 'team-acct': 'group' }),
    });
    useIdentityStore.setState({ identities: [
      { id: 'id-a', email: 'a@example.org', name: 'A' },
      { id: 'id-team', email: TEAM, name: 'Team' },
    ] as never });
    const fromGroup = { ...message, from: [{ name: 'Team', email: TEAM }], to: [{ email: 'a@example.org' }] } as Email;
    useEmailStore.setState({ viewingAccountId: null, emails: [fromGroup], selectedEmail: fromGroup });
  });

  afterEach(() => {
    resetConfirmedGroups();
    forgetRememberedGroups();
    useIdentityStore.setState({ identities: [] });
  });

  it('addresses the group and sends from the personal identity', async () => {
    render(<MailApp />);
    await screen.findByText('reader', {}, { timeout: 5000 });
    await waitFor(() => expect(useConfirmedGroups.getState().groups.get(active)?.has('team-acct')).toBe(true));
    const send = reader.props?.onQuickReply as (body: string) => Promise<boolean>;
    await act(async () => {
      await send('Thanks');
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][1]).toEqual([TEAM]);
    expect(sendEmail.mock.calls[0][6]).toBe('id-a');
    expect(sendEmail.mock.calls[0][7]).toBe('a@example.org');
  });
});
