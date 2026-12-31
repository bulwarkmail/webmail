import { draftMethods } from '@/lib/__tests__/helpers/draft-methods';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { JMAPClient } from '@/lib/jmap/client';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { ComposerDraftData } from '@/components/email/email-composer';
import type { ComposePopoutPayload } from '@/lib/popout/compose-payload';
import { flushComposers } from '@/lib/compose-flush-registry';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';
import { useIdentityStore } from '@/stores/identity-store';
import { useUIStore } from '@/stores/ui-store';
import { ProComposeTabBody } from '@/components/pro/pro-compose-tab-body';
import { useProTabLogins } from '@/hooks/use-pro-tab-logins';
import { handOffComposeTab, takeHandedOffComposeDraft, useProTabStore } from '@/stores/pro-tab-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { resetComposerSessions } from '@/lib/plugin-composer-hooks';
import { clearRescuedDrafts, keepRescuedDraft, takeRescuedDraft } from '@/lib/popout/rescued-drafts';
import { commitReturnedComposer, offerReturnedComposer, takeReturnedComposer } from '@/lib/popout/return-to-main';

// Real MailApp, EmailComposer, stores, responsive hooks and composer hosts.
// Only surrounding UI and external services are replaced. In particular, no
// recovery callback or composer lifecycle is implemented by this test.
vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
vi.mock('@/components/layout/sidebar', () => ({
  Sidebar: ({ onCompose }: { onCompose: () => void }) => <button onClick={onCompose}>stub compose</button>,
}));
vi.mock('@/components/email/rich-text-editor', () => ({ RichTextEditor: () => null }));
vi.mock('@/components/identity/sub-address-helper', () => ({ SubAddressHelper: () => null }));
vi.mock('@/components/templates/template-picker', () => ({ TemplatePicker: () => null }));
vi.mock('@/components/templates/template-form', () => ({ TemplateForm: () => null }));
vi.mock('@/components/files/file-preview-modal', () => ({ FilePreviewModal: () => null }));
vi.mock('@/lib/plugin-storage', async original => ({ ...await original<typeof import('@/lib/plugin-storage')>(), fileStorage: {
  saveFile: vi.fn().mockResolvedValue(undefined), getFile: vi.fn().mockResolvedValue(null), deleteFile: vi.fn().mockResolvedValue(undefined),
} }));
vi.mock('@/components/search/mv-search-form', () => ({ MvSearchForm: () => null }));
vi.mock('@/components/email/email-viewer', () => ({ EmailViewer: () => <div>message viewer</div> }));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/calendar-event-notification-toaster', () => ({ CalendarEventNotificationToaster: () => null }));
vi.mock('@/components/layout/share-notification-toaster', () => ({ ShareNotificationToaster: () => null }));
vi.mock('@/components/layout/mobile-header', () => ({ MobileHeader: () => null }));
vi.mock('@/components/layout/mv-side-panel', () => ({ MvSidePanel: () => null }));
vi.mock('@/components/email/message-list-tabs', () => ({ useMessageListPanelProps: (id: string) => ({ id }), MessageListTabs: () => null }));
vi.mock('@/components/search/search-box', () => ({ SearchBox: () => null }));
vi.mock('@/components/tour/tour-provider', () => ({ useTour: () => ({ activeTour: null, registerStep: vi.fn() }) }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
// Drawing the bar can wait for something, as for the texts of the language while the app starts.
const barWaits = vi.hoisted(() => ({ for: null as Promise<void> | null }));
vi.mock('@/components/mail/mail-continue-draft-banner', async original => {
  const banner = await original<typeof import('@/components/mail/mail-continue-draft-banner')>();
  const { use: waitUntil } = React;
  return { ...banner, renderContinueDraftBanner: (props: Parameters<typeof banner.renderContinueDraftBanner>[0]) => {
    if (props.pendingDraft && barWaits.for) waitUntil(barWaits.for);
    return banner.renderContinueDraftBanner(props);
  } };
});
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }), getCachedConfig: () => ({ appName: 'Mail' }) }));
vi.mock('@/hooks/use-identity-sync', () => ({ useIdentitySync: () => {} }));
vi.mock('@/hooks/use-pro-multi-account-identities', () => ({ useProMultiAccountIdentities: () => ({ enabled: false, groups: [], allIdentities: [] }), stripCrossAccountIdentityPrefix: (id: string) => ({ localAccountId: null, rawId: id }) }));
vi.mock('@/hooks/use-pro-multi-account-mailboxes', () => ({ useProMultiAccountMailboxes: () => {} }));
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => null, canWopiOpen: () => false }));
vi.mock('@/hooks/use-browser-navigation', () => ({ useBrowserNavigation: () => {} }));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));
const synthetic = vi.hoisted(() => ({ draft: null as Email | null }));
vi.mock('@/components/email/email-list', () => ({
  EmailList: ({ onEditDraft }: { onEditDraft: (email: Email) => void }) => (
    <button onClick={() => onEditDraft(synthetic.draft!)}>open saved B</button>
  ),
}));
const popout = vi.hoisted(() => ({
  handOver: vi.fn(async (_payload: ComposePopoutPayload) => true),
  cancel: vi.fn(),
}));
vi.mock('@/hooks/use-popouts-available', () => ({
  usePopoutsAvailable: () => true,
  useOpenEmailInWindow: () => null,
}));
vi.mock('@/lib/popout/open', () => ({ openComposerWindow: () => popout }));
// "Always write messages in a new window" (the desktop app), off unless a test turns it on.
const inWindow = vi.hoisted(() => ({ on: false, opened: 0 }));
vi.mock('@/lib/popout/compose-in-window', () => ({
  composeInWindowHere: () => inWindow.on,
  openComposerInWindow: () => {
    if (!inWindow.on) return false;
    inWindow.opened += 1;
    return true;
  },
}));

const { MailApp } = await import('../mail-app');
const inbox = { id: 'inbox', name: 'Inbox', role: 'inbox', totalEmails: 0, unreadEmails: 0 } as Mailbox;
const original = {
  auth: useAuthStore.getState(), email: useEmailStore.getState(), settings: useSettingsStore.getState(),
  identity: useIdentityStore.getState(), ui: useUIStore.getState(), pro: useProTabStore.getState(),
  plugins: usePluginStore.getState(), theme: useThemeStore.getState(),
};
const submit = vi.fn(() => { throw new Error('Mail submission is forbidden'); });
let client: ReturnType<typeof makeClient>;
function makeClient() {
  const deleteEmail = vi.fn().mockResolvedValue(undefined);
  return {
    ...draftMethods(deleteEmail),
    getAccountId: () => 'acc', getUsername: () => 'a@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    getMaxDelayedSend: () => 0,
    deleteEmail,
    createDraft: vi.fn(async (...args: Parameters<IJMAPClient['createDraft']>) => `saved-${args[1]}`),
    getEmail: vi.fn(async (id: string) => (id === synthetic.draft?.id ? synthetic.draft : null)),
    uploadBlob: vi.fn().mockResolvedValue({ blobId: 'completed-B-blob', size: 12, type: 'text/plain', accountId: 'acc' }),
    sendEmail: submit, sendRawEmail: submit,
  };
}

// Feed synthetic viewport changes to the real useSyncExternalStore media hooks.
let viewportWidth = 1200;
type MediaQuery = MediaQueryList & { listeners: Set<(event: { matches: boolean; media: string }) => void> };
const mediaQueries = new Map<string, MediaQuery>();
function matchesWidth(query: string) {
  const conditions = [...query.matchAll(/\(width\s*(>=|<)\s*([\d.]+)rem\)/g)];
  return conditions.length > 0 && conditions.every(([, op, value]) =>
    op === '<' ? viewportWidth < Number(value) * 16 : viewportWidth >= Number(value) * 16);
}
function resize(width: number, afterResize?: () => void) {
  act(() => {
    viewportWidth = width;
    for (const [query, mq] of mediaQueries) {
      const previous = mq.matches;
      Object.assign(mq, { matches: matchesWidth(query) });
      if (previous !== mq.matches) for (const listener of mq.listeners) listener({ matches: mq.matches, media: query });
    }
    window.dispatchEvent(new Event('resize'));
    afterResize?.();
  });
}
function recoveryData(subject = 'Recovered'): ComposerDraftData {
  return { subject, body: `${subject} body`, to: '', cc: '', bcc: '', mode: 'compose',
    showCc: false, showBcc: false, selectedIdentityId: 'me', subAddressTag: '', draftId: null, plainTextMode: true };
}
beforeEach(() => {
  viewportWidth = 1200;
  mediaQueries.clear();
  vi.stubGlobal('matchMedia', (query: string) => {
    if (!mediaQueries.has(query)) {
      const listeners: MediaQuery['listeners'] = new Set();
      mediaQueries.set(query, {
        matches: matchesWidth(query), media: query, onchange: null, listeners,
        addEventListener: (_: string, fn: Parameters<MediaQuery['listeners']['add']>[0]) => { listeners.add(fn); },
        removeEventListener: (_: string, fn: Parameters<MediaQuery['listeners']['add']>[0]) => { listeners.delete(fn); },
        addListener: (fn: Parameters<MediaQuery['listeners']['add']>[0]) => { listeners.add(fn); },
        removeListener: (fn: Parameters<MediaQuery['listeners']['add']>[0]) => { listeners.delete(fn); },
        dispatchEvent: () => false,
      } as unknown as MediaQuery);
    }
    return mediaQueries.get(query)!;
  });
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('XMLHttpRequest', class { constructor() { throw new Error('Unexpected XHR'); } });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  submit.mockClear(); popout.handOver.mockClear(); popout.cancel.mockClear();
  inWindow.on = false; inWindow.opened = 0;
  resetComposerSessions(); clearRescuedDrafts(); takeReturnedComposer(); takeHandedOffComposeDraft();
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  client = makeClient();
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as unknown as JMAPClient, activeAccountId: 'login-a', identities: [],
    getClientForAccount: () => client as unknown as JMAPClient,
    getAllConnectedClients: () => new Map([['login-a', client as unknown as JMAPClient]]),
  });
  useSettingsStore.setState({ enableUnifiedMailbox: false, interfaceLayout: 'mountain-view', mailLayout: 'split',
    proInterface: false, plainTextMode: true, sendDelaySeconds: 0 });
  useEmailStore.setState({
    emails: [], selectedEmail: null, selectedMailbox: 'inbox', selectedKeyword: null, mailboxes: [inbox],
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '', isAdvancedSearchOpen: false,
    selectedEmailKeys: new Set(), unreadSection: null,
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined), sendEmail: submit, sendRawEmail: submit,
  });
  useIdentityStore.setState({ identities: [{ id: 'me', email: 'a@example.org', name: 'A', mayDelete: false }] });
  useUIStore.getState().setDeviceType(false, false, true);
  useProTabStore.setState({ tabs: [], activeTabId: '' });
  synthetic.draft = { id: 'draft-B', blobId: 'blob-B', sourceAccountId: 'acc', sourceClientAccountId: 'login-a', subject: 'B subject',
    from: [{ email: 'a@example.org' }], to: [{ email: 'b@example.test' }], cc: [], bcc: [],
    keywords: { $draft: true }, mailboxIds: { drafts: true }, textBody: [{ partId: 'body', type: 'text/plain' }],
    bodyValues: { body: { value: 'B body' } }, attachments: [] } as unknown as Email;
  useToastStore.getState().clearToasts();
});
afterEach(() => {
  cleanup();
  if (vi.isFakeTimers()) vi.clearAllTimers();
  vi.useRealTimers();
  expect(submit).not.toHaveBeenCalled();
  resetComposerSessions(); clearRescuedDrafts(); takeReturnedComposer(); takeHandedOffComposeDraft();
  useAuthStore.setState(original.auth); useEmailStore.setState(original.email); useSettingsStore.setState(original.settings);
  useIdentityStore.setState(original.identity); useUIStore.setState(original.ui); useProTabStore.setState(original.pro);
  usePluginStore.setState(original.plugins); useThemeStore.setState(original.theme);
  useToastStore.getState().clearToasts();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

const subject = () => screen.getByTestId('composer-subject');
const body = () => screen.getByRole('textbox', { name: 'body_label' });
function edit(subjectText: string, bodyText: string) {
  fireEvent.change(subject(), { target: { value: subjectText } });
  fireEvent.change(body(), { target: { value: bodyText } });
}
async function openFresh(strict: boolean) {
  const view = render(strict ? <React.StrictMode><MailApp /></React.StrictMode> : <MailApp />);
  fireEvent.click(screen.getByText('stub compose'));
  await screen.findByTestId('composer-subject', {}, { timeout: 5000 });
  return view;
}
async function replaceWithB(strict: boolean, existingAttachment = false) {
  if (existingAttachment) synthetic.draft!.attachments = [{ partId: 'B-part', blobId: 'B-existing-blob', name: 'B-existing.txt', type: 'text/plain', size: 12 }];
  const view = await openFresh(strict);
  edit('A edited', 'A body edited');
  fireEvent.click(screen.getByText('open saved B'));
  await waitFor(() => expect(subject()).toHaveValue('B subject'));
  expect(body()).toHaveValue('B body');
  // Upstream explicitly saves A before opening B. Keep that behavior, then
  // count only B's persistence in the assertions below.
  expect(client.createDraft).toHaveBeenCalledTimes(1);
  expect(client.createDraft.mock.calls[0].slice(1, 3)).toEqual(['A edited', 'A body edited']);
  client.createDraft.mockClear();
  return view;
}
function expectB() {
  expect(subject()).toHaveValue('B subject'); expect(body()).toHaveValue('B body');
}

describe.each([false, true])('composer recovery ownership (Strict Mode: %s)', strict => {
  it.each([false, true])('keeps saved B after replacing edited A and resizing (existing attachment: %s)', async attachment => {
    await replaceWithB(strict, attachment);
    resize(500);
    await waitFor(expectB);
    expect(document.querySelector('[data-mv-compose-window]')).toBeNull();
    if (attachment) expect(screen.getByText('B-existing.txt')).toBeInTheDocument();
    resize(1200);
    await waitFor(expectB);
    expect(document.querySelector('[data-mv-compose-window]')).toBeInTheDocument();
    if (attachment) expect(screen.getByText('B-existing.txt')).toBeInTheDocument();
    expect(client.createDraft).not.toHaveBeenCalled(); expect(client.deleteEmail).not.toHaveBeenCalled();
  });
  it('keeps fresh edited text through repeated desktop/phone round trips', async () => {
    await openFresh(strict); edit('A edited', 'A body edited');
    for (const width of [500, 1200, 500, 1200]) {
      resize(width);
      await waitFor(() => expect(subject()).toHaveValue('A edited'));
      expect(body()).toHaveValue('A body edited');
    }
  });
  it('accepts intentionally empty edits after recovering nonempty text', async () => {
    await openFresh(strict); edit('A edited', 'A body edited');
    resize(500);
    await waitFor(() => expect(subject()).toHaveValue('A edited'));
    edit('', '');
    for (const width of [1200, 500, 1200]) {
      resize(width);
      await waitFor(() => expect(subject()).toHaveValue(''));
      expect(body()).toHaveValue('');
    }
    expect(client.createDraft).not.toHaveBeenCalled();
  });
  it('keeps B edits and a newly completed upload during responsive recovery', async () => {
    await replaceWithB(strict, true);
    edit('B edited', 'B body edited');
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['B attachment'], 'B-upload.txt', { type: 'text/plain' })] },
    });
    await waitFor(() => expect(client.uploadBlob).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('progressbar')).toBeNull());
    for (const width of [500, 1200]) {
      resize(width);
      await waitFor(() => expect(subject()).toHaveValue('B edited'));
      expect(body()).toHaveValue('B body edited');
      expect(screen.getByText('B-existing.txt')).toBeInTheDocument(); expect(screen.getByText('B-upload.txt')).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('button', { name: 'close' }));
    await waitFor(() => expect(screen.queryByTestId('composer-subject')).toBeNull());
    const saved = client.createDraft.mock.calls.at(-1)!;
    expect(saved[1]).toBe('B edited'); expect(saved[2]).toBe('B body edited'); expect(saved[7]).toBe('draft-B');
    expect(saved[8]).toEqual(expect.arrayContaining([
      expect.objectContaining({ blobId: 'B-existing-blob' }), expect.objectContaining({ blobId: 'completed-B-blob' }),
    ]));
  });
  it('ordinary close/reopen keeps B and never revives A', async () => {
    await replaceWithB(strict, true);
    fireEvent.click(screen.getByRole('button', { name: 'close' }));
    await waitFor(() => expect(screen.queryByTestId('composer-subject')).toBeNull());
    expect(screen.queryByTestId('continue-draft-bar')).toBeNull();
    fireEvent.click(screen.getByText('open saved B'));
    await waitFor(expectB); expect(screen.getByText('B-existing.txt')).toBeInTheDocument();
  });
  it('explicit Discard deletes B and suppresses recovery', async () => {
    await replaceWithB(strict);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(screen.getByRole('button', { name: 'discard' }));
    expect(screen.queryByTestId('composer-subject')).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(client.deleteEmail).not.toHaveBeenCalled();
    const discarded = useToastStore.getState().toasts.find(toast => toast.title === 'draft_discarded')!;
    await act(async () => { await vi.advanceTimersByTimeAsync(discarded.duration! + 1); });
    expect(client.deleteEmail).toHaveBeenCalledWith('draft-B', 'acc');
    expect(screen.queryByTestId('continue-draft-bar')).toBeNull();
    fireEvent.click(screen.getByText('stub compose'));
    await waitFor(() => expect(subject()).toHaveValue(''));
  });
  it('Discard Undo restores B and keeps its ownership during responsive recovery', async () => {
    await replaceWithB(strict, true);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(screen.getByRole('button', { name: 'discard' }));
    expect(screen.queryByTestId('composer-subject')).toBeNull();
    const discarded = useToastStore.getState().toasts.find(toast => toast.title === 'draft_discarded')!;
    await act(async () => { discarded.action!.onClick(); });
    await waitFor(expectB);
    for (const width of [500, 1200]) {
      resize(width);
      await waitFor(expectB);
      expect(screen.getByText('B-existing.txt')).toBeInTheDocument();
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(discarded.duration! + 1); });
    expect(client.deleteEmail).not.toHaveBeenCalled();
  });
  it.each(['default', 'mountain-view'])('a new message written in its own window leaves no Continue draft bar here (%s)', async layout => {
    useSettingsStore.setState({ interfaceLayout: layout as 'default' });
    // A composer opened and discarded here first, so the next one mounts at once.
    await openFresh(strict);
    fireEvent.click(screen.getByRole('button', { name: 'discard' }));
    await waitFor(() => expect(screen.queryByTestId('composer-subject')).toBeNull());
    inWindow.on = true;
    fireEvent.click(screen.getByText('stub compose'));
    await waitFor(() => expect(inWindow.opened).toBe(1));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(screen.queryByTestId('composer-subject')).toBeNull();
    expect(screen.queryByTestId('continue-draft-bar')).toBeNull();
  });
  it('intentional rescued-draft adoption and Continue preserve the snapshot', async () => {
    render(strict ? <React.StrictMode><MailApp /></React.StrictMode> : <MailApp />);
    act(() => keepRescuedDraft(recoveryData()));
    const bar = await screen.findByTestId('continue-draft-bar');
    fireEvent.click(within(bar).getByRole('button', { name: /continue_draft/ }));
    for (const width of [500, 1200]) {
      resize(width);
      await waitFor(() => expect(subject()).toHaveValue('Recovered'));
      expect(body()).toHaveValue('Recovered body');
    }
  });
});

describe('text waiting under Continue draft', () => {
  const waiting = (subjectText: string, more: Partial<ComposerDraftData> = {}) => act(() => keepRescuedDraft({ ...recoveryData(subjectText), ...more }));
  const bar = () => screen.findByTestId('continue-draft-bar');
  const goOn = async () => fireEvent.click(within(await bar()).getByRole('button', { name: /continue_draft/ }));
  const writeSecond = async () => {
    fireEvent.click(screen.getByText('stub compose'));
    await waitFor(() => expect(screen.getByTestId('composer-subject')).toHaveValue(''), { timeout: 5000 });
    expect(screen.queryByTestId('continue-draft-bar')).toBeNull();
    edit('Second', 'Second body');
  };

  it.each(['default', 'mountain-view'])('comes back once another message was written and closed (%s)', async (layout) => {
    useSettingsStore.setState({ interfaceLayout: layout as 'default' });
    render(<MailApp />);
    waiting('First');
    await bar();
    await writeSecond();
    fireEvent.click(screen.getByRole('button', { name: 'close' }));
    await goOn();
    await waitFor(() => expect(subject()).toHaveValue('First'));
    expect(body()).toHaveValue('First body');
    expect(client.createDraft.mock.calls.map((call: unknown[]) => call[1])).toEqual(['Second']);
  });

  it('stays when the other message is discarded and its Undo is over', async () => {
    render(<MailApp />);
    waiting('First');
    await bar();
    await writeSecond();
    // Saved by itself, so there is a draft to delete.
    await waitFor(() => expect(client.createDraft).toHaveBeenCalledOnce(), { timeout: 5000 });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(screen.getByRole('button', { name: 'discard' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(client.deleteEmail).toHaveBeenCalledOnce();
    expect(within(await bar()).getByText('First')).toBeInTheDocument();
  });

  it('is what opens when its older version is opened from Drafts, so it stays one draft', async () => {
    render(<MailApp />);
    waiting('Newer words', { draftId: 'draft-B', draftAccountId: 'acc', draftLocalAccountId: 'login-a' });
    await bar();
    fireEvent.click(screen.getByText('open saved B'));
    await waitFor(() => expect(subject()).toHaveValue('Newer words'), { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'close' }));
    await waitFor(() => expect(screen.queryByTestId('composer-subject')).toBeNull());
    expect(client.createDraft).toHaveBeenCalledOnce();
    expect(client.createDraft.mock.calls[0][7]).toBe('draft-B');
    expect(screen.queryByTestId('continue-draft-bar')).toBeNull();
  });

  it('leaves the older draft on the server when it is thrown away, and says so', async () => {
    render(<MailApp />);
    waiting('Newer words', { draftId: 'draft-B', draftAccountId: 'acc', draftLocalAccountId: 'login-a' });
    await bar();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(screen.getByTestId('continue-draft-discard'));
    expect(useToastStore.getState().toasts.map(({ title }) => title)).toContain('changes_discarded');
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(client.deleteEmail).not.toHaveBeenCalled();
    expect(screen.queryByTestId('continue-draft-bar')).toBeNull();
  });

  it('is not what opens for a draft of another account with the same id', async () => {
    render(<MailApp />);
    waiting('Of the other account', { draftId: 'draft-B', draftAccountId: 'acc', draftLocalAccountId: 'login-b' });
    waiting('Of a shared folder', { draftId: 'draft-B', draftAccountId: 'shared', draftLocalAccountId: 'login-a' });
    await bar();
    fireEvent.click(screen.getByText('open saved B'));
    await waitFor(() => expect(subject()).toHaveValue('B subject'), { timeout: 5000 });
  });

  it('is not offered in another account once its own is signed out, and is not lost', async () => {
    render(<MailApp />);
    waiting('Of the other account', { composerLogin: 'login-gone' });
    waiting('Of nobody else');
    expect(within(await bar()).getByText('Of nobody else')).toBeInTheDocument();
    expect(takeRescuedDraft()).toMatchObject({ subject: 'Of the other account' });
  });

  it('leaves the bar while its account is signed out, saves nothing in another one, and comes back with it', async () => {
    const before = useAccountStore.getState().accounts;
    const entry = (id: string) => ({ id, label: id, email: id, username: id, serverUrl: 'https://mail.example', isConnected: false }) as never;
    try {
      useAccountStore.setState({ accounts: [entry('login-a'), entry('login-b')] });
      render(<MailApp />);
      waiting('Of account B', { composerLogin: 'login-b' });
      await bar();

      act(() => useAccountStore.setState({ accounts: [entry('login-a')] }));
      expect(screen.queryByTestId('continue-draft-bar')).toBeNull();
      // Signing out account A saves what is open there.
      await act(async () => { await flushComposers(500); });
      expect(screen.queryByTestId('composer-subject')).toBeNull();
      expect(client.createDraft).not.toHaveBeenCalled();

      act(() => useAccountStore.setState({ accounts: [entry('login-a'), entry('login-b')] }));
      expect(within(await bar()).getByText('Of account B')).toBeInTheDocument();
    } finally {
      cleanup();
      useAccountStore.setState({ accounts: before });
    }
  });

  describe('and an open message of an account that goes', () => {
    const before = useAccountStore.getState().accounts;
    const accounts = (...ids: string[]) => useAccountStore.setState({ accounts: ids.map((id) => ({ id, label: id, email: id, username: id, serverUrl: 'https://mail.example', isConnected: false }) as never) });
    const own = makeClient();
    const activate = (login: string, loginClient: unknown) => useAuthStore.setState({
      activeAccountId: login, client: loginClient as JMAPClient, getClientForAccount: (id) => (id === 'login-a' ? client : own) as unknown as JMAPClient,
    });
    beforeEach(() => {
      accounts('login-a', 'login-b');
      own.createDraft.mockReset().mockRejectedValue(new Error('refused'));
      vi.spyOn(console, 'error').mockImplementation(() => {});
      activate('login-b', own);
    });
    afterEach(() => {
      cleanup();
      useAccountStore.setState({ accounts: before });
    });
    const expectHeldFor = async (text: string) => {
      await waitFor(() => expect(screen.queryByTestId('composer-subject')).toBeNull());
      expect(screen.queryByTestId('continue-draft-bar')).toBeNull();
      await act(async () => { await flushComposers(500); });
      expect(client.createDraft).not.toHaveBeenCalled();
      act(() => accounts('login-a', 'login-b'));
      expect(within(await bar()).getByText(text)).toBeInTheDocument();
      expect(takeRescuedDraft()).toBeNull();
    };

    it('takes a waiting text back that the sign-out opened and could not save', async () => {
      render(<MailApp />);
      waiting('Of account B', { composerLogin: 'login-b' });
      await bar();
      let saved: Promise<unknown> = Promise.resolve();
      act(() => { saved = flushComposers(3000); });
      await waitFor(() => expect(subject()).toHaveValue('Of account B'), { timeout: 5000 });
      await act(async () => { await saved; });
      expect(own.createDraft).toHaveBeenCalled();
      // As a sign-out does it: no client first, then the next account.
      await act(async () => { useAuthStore.setState({ client: null }); accounts('login-a'); });
      await act(async () => activate('login-a', client));
      await expectHeldFor('Of account B');
    });

    describe('in a compose tab', () => {
      function Tabs() {
        useProTabLogins(useAuthStore((state) => state.isAuthenticated));
        const tab = useProTabStore((state) => state.tabs.find(({ kind }) => kind === 'compose'));
        return tab ? <ProComposeTabBody tabId={tab.id} data={tab.composeData} /> : null;
      }
      const writeInTab = async () => {
        useProTabStore.getState().openComposeTabHere({ sessionId: 1, mode: 'compose', title: '' });
        render(<Tabs />);
        await screen.findByTestId('composer-subject', {}, { timeout: 5000 });
        edit('Written in a tab of B', 'Body');
        await act(async () => { await flushComposers(1000); });
        expect(own.createDraft).toHaveBeenCalled();
      };

      it('keeps the text, though the tab closes while the sign-out still names the login', async () => {
        await writeInTab();
        await act(async () => { useAuthStore.setState({ client: null }); accounts('login-a'); });
        expect(screen.queryByTestId('composer-subject')).toBeNull();
        await act(async () => activate('login-a', client));
        expect(client.createDraft).not.toHaveBeenCalled();
        expect(takeRescuedDraft()).toMatchObject({ subject: 'Written in a tab of B', composerLogin: 'login-b' });
        expect(takeRescuedDraft()).toBeNull();
      });

      it('keeps nothing once everyone signs out', async () => {
        await writeInTab();
        await act(async () => { useAuthStore.setState({ client: null }); accounts(); });
        await act(async () => useAuthStore.setState({ isAuthenticated: false, activeAccountId: null }));
        cleanup();
        expect(takeRescuedDraft()).toBeNull();
      });
    });

    it('closes one being written in it when it is removed from another account', async () => {
      render(<MailApp />);
      fireEvent.click(screen.getByText('stub compose'));
      await screen.findByTestId('composer-subject', {}, { timeout: 5000 });
      edit('Written in B', 'Body');
      await act(async () => activate('login-a', client));
      expect(subject()).toHaveValue('Written in B');
      await act(async () => accounts('login-a'));
      await expectHeldFor('Written in B');
    });
  });

  describe('over a start of the app', () => {
    const before = useAccountStore.getState().accounts;
    const entry = () => ({ id: 'login-a', label: 'a', email: 'a', username: 'a', serverUrl: 'https://mail.example', isConnected: true }) as never;
    const stored = () => (JSON.parse(sessionStorage.getItem('bulwark-rescued-drafts') ?? '[]') as { subject: string }[]).map(({ subject: name }) => name);
    afterEach(() => {
      cleanup();
      barWaits.for = null;
      useAccountStore.setState({ accounts: before });
    });

    it('keeps all three when the accounts come in before the first one is drawn', async () => {
      for (const name of ['First', 'Second', 'Third']) waiting(name);
      let draw: () => void = () => {};
      barWaits.for = new Promise((resolve) => { draw = resolve; });
      render(<MailApp />);
      await act(async () => useAccountStore.setState({ accounts: [entry()] }));
      expect(stored()).toEqual(['First', 'Second', 'Third']);
      await act(async () => draw());
      expect(within(await bar()).getByText('First')).toBeInTheDocument();
      expect(stored()).toEqual(['First', 'Second', 'Third']);
    });

    it('keeps them when the page gives way before the sign-in is known, as to the tabs', async () => {
      waiting('First');
      waiting('Second');
      const standard = render(<MailApp />);
      await bar();
      act(() => useAuthStore.setState({ isAuthenticated: false }));
      standard.unmount();
      expect(stored()).toEqual(['First', 'Second']);

      act(() => useAuthStore.setState({ isAuthenticated: true }));
      render(<MailApp />);
      expect(within(await bar()).getByText('First')).toBeInTheDocument();
      expect(stored()).toEqual(['First', 'Second']);
    });
  });

  it('is all there after a reload, each once, and not any more once opened', async () => {
    const afterReload = async () => {
      vi.resetModules();
      const page = await import('@/lib/popout/rescued-drafts');
      const kept: unknown[] = [];
      for (let draft = page.takeRescuedDraft(); draft; draft = page.takeRescuedDraft()) kept.push(draft.subject);
      return kept;
    };
    const stored = () => sessionStorage.getItem('bulwark-rescued-drafts');
    render(<MailApp />);
    waiting('First');
    waiting('Second');
    expect(within(await bar()).getByText('First')).toBeInTheDocument();
    const list = stored()!;
    expect(await afterReload()).toEqual(['First', 'Second']);
    sessionStorage.setItem('bulwark-rescued-drafts', list);
    await goOn();
    await waitFor(() => expect(subject()).toHaveValue('First'), { timeout: 5000 });
    expect(await afterReload()).toEqual(['Second']);
  });

  it.each([
    ['full width', { interfaceLayout: 'mountain-view' }, 1200, 'list'],
    ['focused list', { interfaceLayout: 'default', mailLayout: 'focus' }, 1200, 'list'],
    ['on a phone', { interfaceLayout: 'default' }, 500, 'list'],
    ['beside the list', { interfaceLayout: 'default', mailLayout: 'split' }, 1200, 'reader'],
  ])('shows where the user is: %s', async (_name, settings, width, pane) => {
    useSettingsStore.setState(settings as never);
    useUIStore.setState({ activeView: 'list' });
    viewportWidth = width;
    render(<MailApp />);
    waiting('First');
    const reader = document.querySelector('[data-pane="reader"]')!;
    expect(reader.contains(await bar())).toBe(pane === 'reader');
    await goOn();
    await waitFor(() => expect(subject()).toHaveValue('First'), { timeout: 5000 });
  });
});

it('preserves current-session edits when a recovered phone composer deliberately returns to Pro', async () => {
  const view = await openFresh(false); edit('A edited', 'A body edited');
  resize(500);
  await waitFor(() => expect(subject()).toHaveValue('A edited'));
  edit('A continued', 'A body continued');
  act(() => useSettingsStore.setState({ proInterface: true }));
  // The surrounding Pro route replaces the MailApp on widening. Simulate that
  // route unmount alongside the viewport event, keeping MailApp's real cleanup.
  resize(1200, view.unmount);
  const tabs = useProTabStore.getState().tabs.filter(tab => tab.kind === 'compose');
  expect(tabs).toHaveLength(1);
  expect(tabs[0].composeData?.initialData).toMatchObject({ subject: 'A continued', body: 'A body continued' });
});
it('preserves a Pro tab handoff and the edited snapshot handed back to Pro', async () => {
  const id = useProTabStore.getState().openComposeTab({ sessionId: 1, mode: 'compose', title: 'From Pro',
    initialData: recoveryData('From Pro'), sourceEmailId: 'source-A', sourceEmailSource: { clientAccountId: 'login-a', accountId: 'shared' } });
  handOffComposeTab(id);
  resize(500);
  const view = render(<MailApp />);
  await waitFor(() => expect(subject()).toHaveValue('From Pro'));
  edit('Pro edited', 'Pro edited body');
  act(() => useSettingsStore.setState({ proInterface: true }));
  resize(1200, view.unmount);
  const data = useProTabStore.getState().tabs.find(tab => tab.kind === 'compose')?.composeData;
  expect(data?.initialData).toMatchObject({ subject: 'Pro edited', body: 'Pro edited body' });
  expect(data?.sourceEmailId).toBe('source-A');
  expect(data?.sourceEmailSource).toEqual({ clientAccountId: 'login-a', accountId: 'shared' });
});
// Its draft was saved before the window narrowed, and nothing was written since: the composer
// has nothing new to report, and the message was gone from the screen when the window widened.
it('takes a message nobody wrote on back to Pro as well, once', async () => {
  const id = useProTabStore.getState().openComposeTab({ sessionId: 1, mode: 'compose', title: 'From Pro',
    initialData: { ...recoveryData('From Pro'), draftId: 'saved-draft', unsaved: false }, sourceEmailId: 'source-A', sourceEmailSource: { clientAccountId: 'login-a', accountId: 'shared' } });
  handOffComposeTab(id);
  resize(500);
  const view = render(<MailApp />);
  await waitFor(() => expect(subject()).toHaveValue('From Pro'));
  act(() => useSettingsStore.setState({ proInterface: true }));
  resize(1200, view.unmount);
  await waitFor(() => expect(useProTabStore.getState().tabs.filter(tab => tab.kind === 'compose')).toHaveLength(1));
  const data = useProTabStore.getState().tabs.find(tab => tab.kind === 'compose')?.composeData;
  expect(data).toMatchObject({ title: 'From Pro', sourceEmailId: 'source-A', initialData: { subject: 'From Pro', draftId: 'saved-draft' } });
});
it.each(['tab', 'mail'] as const)('hands the current sender to a new window from %s', async (host) => {
  const before = useAccountStore.getState().accounts;
  const entry = (id: string, email: string) => ({ id, email, username: email, label: email, serverUrl: 'https://mail.example' }) as never;
  useAccountStore.setState({ accounts: [entry('login-a', 'a@example.org'), entry('login-b', 'b@example.org')] });
  try {
    if (host === 'tab') {
      const data = { sessionId: 1, title: 'New message', mode: 'compose' as const };
      const id = useProTabStore.getState().openComposeTab(data);
      render(<ProComposeTabBody tabId={id} data={data} />);
    } else {
      await openFresh(false);
      edit('Started on A', 'Keep my sender');
    }
    act(() => {
      useAuthStore.setState({ activeAccountId: 'login-b', client: makeClient() as unknown as JMAPClient });
      useIdentityStore.setState({ identities: [{ id: 'me', email: 'b@example.org', name: 'B', mayDelete: false }] });
    });
    fireEvent.click(screen.getByTestId('composer-open-in-window'));
    await waitFor(() => expect(popout.handOver).toHaveBeenCalledOnce());
    const payload = popout.handOver.mock.calls[0][0];
    const login = host === 'tab' ? 'login-b' : 'login-a';
    expect(payload.initialData?.composerLogin).toBe(login);
    // Without a mailbox hint the window defaults to the login it opened for.
    expect(payload.composeFromAccountEmail ?? useAccountStore.getState().getAccountById(login)?.email)
      .toBe(host === 'tab' ? 'b@example.org' : 'a@example.org');
  } finally {
    cleanup();
    useAccountStore.setState({ accounts: before });
  }
});

it('moves the authoritative snapshot to a pop-out without resurrecting inline recovery', async () => {
  await replaceWithB(false, true);
  resize(500);
  await waitFor(expectB);
  fireEvent.click(screen.getByTestId('composer-open-in-window'));
  await waitFor(() => expect(popout.handOver).toHaveBeenCalledTimes(1));
  expect(popout.handOver.mock.calls[0][0].initialData).toMatchObject({ subject: 'B subject', body: 'B body',
    attachments: [expect.objectContaining({ blobId: 'B-existing-blob' })] });
  await waitFor(() => expect(screen.queryByTestId('composer-subject')).toBeNull());
  expect(screen.queryByTestId('continue-draft-bar')).toBeNull();
});
it('accepts a deliberate pop-out return and retains it through responsive recovery', async () => {
  render(<MailApp />);
  const answer = vi.fn();
  act(() => offerReturnedComposer({ returnId: 'return-B', answer, payload: { mode: 'compose', initialData: recoveryData('Returned B') },
    sendReady: () => commitReturnedComposer('return-B') }));
  await waitFor(() => expect(subject()).toHaveValue('Returned B'));
  await waitFor(() => expect(answer).toHaveBeenCalledWith('shown'));
  for (const width of [500, 1200]) {
    resize(width);
    await waitFor(() => expect(subject()).toHaveValue('Returned B'));
    expect(body()).toHaveValue('Returned B body');
  }
});
