import { draftMethods } from '@/lib/__tests__/helpers/draft-methods';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { CONTROLS_ATTRIBUTE, ROW_RIGHT_ATTRIBUTE, markWindowRows } from '@/lib/window-controls-overlay';

// The "Continue draft" bar and clicking another message while writing: the
// bar's X is its own button and deletes the saved draft, with Undo; another
// message closes the composer the way its X does (it keeps the draft).

const PARKED = { subject: 'Parked', draftId: 'draft-7', draftAccountId: 'acc', draftLocalAccountId: 'login-a', mode: 'compose' };
const stub = vi.hoisted(() => ({
  requestClose: null as null | ((afterClose?: () => void) => void),
  offered: false,
  // What the composer hands over as it unmounts.
  saved: {} as Record<string, unknown>,
  initialData: undefined as Record<string, unknown> | null | undefined,
  // What the page answers as the composer unmounts.
  hostGone: undefined as boolean | undefined,
}));

vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
vi.mock('@/components/layout/sidebar', () => ({
  Sidebar: ({ onCompose }: { onCompose: () => void }) => <button onClick={onCompose}>stub compose</button>,
}));
// The composer hands its draft to the host as it unmounts, and offers the
// host its close when the test says so.
vi.mock('@/components/email/email-composer', async () => {
  const { useEffect } = await import('react');
  return {
    EmailComposer: ({ initialData, onSaveState, hostGone, requestCloseRef }: {
      initialData?: Record<string, unknown> | null;
      onSaveState: (data: Record<string, unknown>) => void;
      hostGone?: () => boolean;
      requestCloseRef?: { current: unknown };
    }) => {
      stub.initialData = initialData;
      useEffect(() => {
        if (requestCloseRef && stub.requestClose) {
          requestCloseRef.current = stub.requestClose;
          stub.offered = true;
        }
        return () => {
          if (requestCloseRef) requestCloseRef.current = null;
          onSaveState(stub.saved);
          stub.hostGone = hostGone?.();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return <div>stub composer</div>;
    },
  };
});
vi.mock('@/components/search/mv-search-form', () => ({ MvSearchForm: () => null }));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: ({ onCancelScheduledForEdit }: { onCancelScheduledForEdit?: () => void }) => (
    <button onClick={() => onCancelScheduledForEdit?.()}>message viewer</button>
  ),
}));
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
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }) }));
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
vi.mock('@/components/email/email-list', () => ({
  EmailList: ({ onEmailSelect }: { onEmailSelect: (email: { id: string }) => void }) => (
    <button onClick={() => void onEmailSelect({ id: 'other-mail' })}>stub other mail</button>
  ),
}));


const { MailApp } = await import('../mail-app');
const { clearRescuedDrafts, takeRescuedDraft } = await import('@/lib/popout/rescued-drafts');

const inbox = { id: 'inbox', name: 'Inbox', role: 'inbox', totalEmails: 0, unreadEmails: 0 } as Mailbox;
const drafts = { id: 'drafts', name: 'Drafts', role: 'drafts', totalEmails: 1, unreadEmails: 0 } as Mailbox;
const trash = { id: 'trash', name: 'Trash', role: 'trash', totalEmails: 0, unreadEmails: 0 } as Mailbox;
let deleteEmail: ReturnType<typeof vi.fn>;
let moveToTrash: ReturnType<typeof vi.fn>;
let client: Record<string, unknown>;

beforeEach(() => {
  clearRescuedDrafts();
  stub.requestClose = null;
  stub.offered = false;
  stub.saved = { ...PARKED };
  stub.initialData = undefined;
  stub.hostGone = undefined;
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  deleteEmail = vi.fn().mockResolvedValue(undefined);
  moveToTrash = vi.fn().mockResolvedValue(undefined);
  client = {
    getAccountId: () => 'acc', getUsername: () => 'a@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    deleteEmail, ...draftMethods(deleteEmail), moveToTrash,
    getEmail: vi.fn().mockResolvedValue(null),
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: () => client as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({ enableUnifiedMailbox: false, interfaceLayout: 'default', mailLayout: 'split' } as never);
  useEmailStore.setState({
    emails: [], selectedEmail: null, selectedMailbox: 'inbox', selectedKeyword: null, mailboxes: [inbox],
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '', isAdvancedSearchOpen: false,
    selectedEmailKeys: new Set(), unreadSection: null,
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
  } as never);
  useToastStore.getState().clearToasts();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useToastStore.getState().clearToasts();
});

async function parkDraft() {
  render(<MailApp />);
  fireEvent.click(screen.getByText('stub compose'));
  await screen.findByText('stub composer');
  // No close offered: the composer unmounts and parks its draft.
  fireEvent.click(screen.getByText('stub other mail'));
  await screen.findByText('email_composer.continue_draft');
}

const discardButton = () => screen.getByRole('button', { name: 'discard_draft' });

describe('the Continue draft bar', () => {
  it('has a Discard button of its own, outside the bar button', async () => {
    await parkDraft();
    expect(discardButton().parentElement?.closest('button')).toBeNull();
  });

  it('deletes the saved draft once the Undo window is over', async () => {
    await parkDraft();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(discardButton());
    expect(screen.queryByText('email_composer.continue_draft')).toBeNull();
    const undoToast = useToastStore.getState().toasts.find((t) => t.title === 'draft_discarded');
    expect(undoToast?.action?.label).toBe('undo');
    expect(deleteEmail).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(undoToast!.duration! + 10); });
    expect(deleteEmail).toHaveBeenCalledWith('draft-7', 'acc');
  });

  it('brings the bar back on Undo and keeps the draft', async () => {
    await parkDraft();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(discardButton());
    const undoToast = useToastStore.getState().toasts.find((t) => t.title === 'draft_discarded')!;
    act(() => undoToast.action!.onClick());
    expect(await screen.findByText('email_composer.continue_draft')).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(deleteEmail).not.toHaveBeenCalled();
  });
});

describe('Cancel and compose again on a scheduled S/MIME message in the reader', () => {
  it('opens an empty message, and keeps the text of the parked one', async () => {
    stub.saved = { ...PARKED, body: 'Not saved yet', unsaved: true };
    client.getEmail = vi.fn().mockResolvedValue({
      id: 'other-mail', threadId: 't1', subject: 'Signed', mailboxIds: {}, keywords: { $seen: true }, isSmimeScheduled: true, emailSubmissionId: 'sub',
    });
    useEmailStore.setState({ cancelScheduledEmailForEdit: vi.fn().mockResolvedValue(null) });
    await parkDraft();
    await waitFor(() => expect(useEmailStore.getState().selectedEmail?.isSmimeScheduled).toBe(true));
    fireEvent.click(await screen.findByText('message viewer'));
    await screen.findByText('stub composer');
    expect(stub.initialData).toBeNull();
    expect(takeRescuedDraft()).toMatchObject({ body: 'Not saved yet' });
  });
});

describe('leaving the mail page', () => {
  it('tells an open composer that nobody keeps its text', async () => {
    const view = render(<MailApp />);
    fireEvent.click(screen.getByText('stub compose'));
    await screen.findByText('stub composer');
    view.unmount();
    expect(stub.hostGone).toBe(true);
  });

  it('keeps unsaved text that was set aside for the next mail page', async () => {
    stub.saved = { ...PARKED, body: 'Not saved yet', unsaved: true };
    await parkDraft();
    expect(stub.hostGone).toBe(false);
    cleanup();
    expect(takeRescuedDraft()).toMatchObject({ body: 'Not saved yet' });
  });
});

describe('another message clicked while writing', () => {
  it('closes the composer through its own close, which keeps the draft', async () => {
    const requestClose = vi.fn();
    stub.requestClose = requestClose;
    render(<MailApp />);
    fireEvent.click(screen.getByText('stub compose'));
    await screen.findByText('stub composer');
    // The composer is loaded lazily and drawn outside act(); like the real
    // one, it offers its close in an effect that runs a moment after it
    // shows. A click before that would find no close to call.
    await waitFor(() => expect(stub.offered).toBe(true));

    fireEvent.click(screen.getByText('stub other mail'));

    await waitFor(() => expect(requestClose).toHaveBeenCalledTimes(1));
    // Still there until it has saved and closes itself; no bar.
    expect(screen.getByText('stub composer')).toBeInTheDocument();
    expect(screen.queryByText('email_composer.continue_draft')).toBeNull();
  });
});

describe('the Continue draft bar once its draft is gone', () => {
  // The parked draft as a row of the Drafts list, deleted there as its Delete does.
  async function deleteFromList(id: string) {
    act(() => useEmailStore.setState({
      mailboxes: [inbox, drafts, trash], selectedMailbox: 'drafts',
      emails: [{ id, threadId: `t-${id}`, subject: 'Parked', mailboxIds: { drafts: true }, keywords: { $draft: true, $seen: true } }],
    } as never));
    await act(async () => { await useEmailStore.getState().deleteEmail(client as never, id); });
  }

  it('goes when its draft is deleted from the list', async () => {
    await parkDraft();
    await deleteFromList('draft-7');
    expect(moveToTrash.mock.calls[0].slice(0, 2)).toEqual(['draft-7', 'trash']);
    expect(screen.queryByTestId('continue-draft-bar')).toBeNull();
  });

  it('stays when another message is deleted', async () => {
    await parkDraft();
    await deleteFromList('draft-8');
    expect(screen.getByTestId('continue-draft-bar')).toBeInTheDocument();
  });

  it('stays for text the server never had, which goes on as a new draft', async () => {
    stub.saved = { ...PARKED, body: 'Not saved yet', unsaved: true };
    await parkDraft();
    await deleteFromList('draft-7');
    fireEvent.click(screen.getByRole('button', { name: /continue_draft/ }));
    await screen.findByText('stub composer');
    expect(stub.initialData).toMatchObject({ body: 'Not saved yet', unsaved: true, draftId: null });
  });

  it('is not left by a composer that closed with nothing written', async () => {
    stub.saved = { subject: '', body: '', to: '', cc: '', bcc: '', draftId: null, mode: 'compose', unedited: true };
    render(<MailApp />);
    fireEvent.click(screen.getByText('stub compose'));
    await screen.findByText('stub composer');
    fireEvent.click(screen.getByText('stub other mail'));
    await waitFor(() => expect(screen.queryByText('stub composer')).toBeNull());
    expect(screen.queryByTestId('continue-draft-bar')).toBeNull();
  });
});

describe('the Continue draft bar beside the window controls', () => {
  afterEach(() => document.documentElement.removeAttribute(CONTROLS_ATTRIBUTE));

  it('is a top row that leaves the window controls their room', async () => {
    await parkDraft();
    const bar = screen.getByTestId('continue-draft-bar');
    expect(bar).toHaveAttribute('data-window-top-row');
    // The desktop app: the reading pane runs to the top of the window, and its
    // minimise, maximise and close take the last 138 pixels of the top row.
    document.documentElement.setAttribute(CONTROLS_ATTRIBUTE, '');
    const width = window.innerWidth;
    vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({
      top: 0, bottom: 41, left: 400, right: width, width: width - 400, height: 41, x: 400, y: 0, toJSON: () => ({}),
    });
    markWindowRows({ x: 0, y: 0, width: width - 138, height: 32 });
    // app/globals.css pads a row so marked by the controls' width: the bin sits left of them.
    expect(bar).toHaveAttribute(ROW_RIGHT_ATTRIBUTE);
  });
});
