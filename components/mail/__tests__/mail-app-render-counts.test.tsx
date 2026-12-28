import React, { Profiler, Suspense, lazy } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { PushPromptProvider } from '@/components/push-prompt-slot';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';

// What the mail page costs in commits and component renders on the three
// paths CI's performance guard measures: opening a message, switching
// folders and searching. Counted as the guard counts them: every function,
// forwardRef and memo component whose render function ran in a commit. The
// page draws with its own sidebar and navigation rail; the list, the reader
// and the composer are stand-ins. The limits are what the page cost when the
// test was written: splitting the page into hooks and parts must not draw
// more.

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
const list = vi.hoisted(() => ({ select: undefined as ((email: Email) => void) | undefined }));
vi.mock('@/components/email/email-list', () => ({
  EmailList: ({ onEmailSelect }: { onEmailSelect?: (email: Email) => void }) => {
    list.select = onEmailSelect;
    return <div>message list</div>;
  },
}));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: ({ email }: { email?: { subject?: string } | null }) => <div>reading {email?.subject}</div>,
}));
vi.mock('@/components/email/email-composer', () => ({ EmailComposer: () => null }));
const search = vi.hoisted(() => ({ submit: undefined as ((query: string) => void) | undefined }));
vi.mock('@/components/search/search-box', () => ({
  SearchBox: ({ onSubmit }: { onSubmit?: (query: string) => void }) => {
    search.submit = onSubmit;
    return null;
  },
}));
vi.mock('@/components/layout/account-switcher', () => ({ AccountSwitcher: () => null }));
vi.mock('@/components/layout/calendar-event-notification-toaster', () => ({ CalendarEventNotificationToaster: () => null }));
vi.mock('@/components/layout/share-notification-toaster', () => ({ ShareNotificationToaster: () => null }));
vi.mock('@/components/email/message-list-tabs', () => ({ useMessageListPanelProps: (id: string) => ({ id }), MessageListTabs: () => null }));
vi.mock('@/components/tour/tour-provider', () => ({ useTour: () => ({ activeTour: null, registerStep: vi.fn(), startTour: vi.fn(), resetTourCompletion: vi.fn(), endTour: vi.fn() }) }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }) }));
vi.mock('@/hooks/use-stalwart-admin', () => ({ useStalwartAdmin: () => false }));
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

const { MailApp } = await import('../mail-app');

type Fiber = { tag: number; flags: number; alternate: Fiber | null; child: Fiber | null; sibling: Fiber | null; type: unknown; elementType: unknown };
// Function, class, forwardRef, memo and simple-memo components, as the guard counts.
const COUNTED = new Set([0, 1, 11, 14, 15]);
function componentName(fiber: Fiber): string {
  const type = (fiber.elementType ?? fiber.type) as { displayName?: string; name?: string; type?: { displayName?: string; name?: string }; render?: { name?: string } } | null;
  return type?.displayName ?? type?.name ?? type?.type?.displayName ?? type?.type?.name ?? type?.render?.name ?? '?';
}

/** Counts commits and component renders below the page's Profiler, as CI's guard does. */
function renderCounter() {
  const stats = { commits: 0, renders: 0, byName: new Map<string, number>() };
  let profilerFiber: Fiber | null = null;
  const walk = (fiber: Fiber | null) => {
    for (let f = fiber; f; f = f.sibling) {
      const prev = f.alternate;
      if (COUNTED.has(f.tag) && (prev === null || (f.flags & 1) === 1)) {
        stats.renders++;
        const name = componentName(f);
        stats.byName.set(name, (stats.byName.get(name) ?? 0) + 1);
      }
      if (f.child && (prev === null || f.child !== prev.child)) walk(f.child);
    }
  };
  const onRender = () => {
    stats.commits++;
    // The current tree of this commit, walked from the Profiler's children.
    if (profilerFiber) walk(profilerFiber.child);
  };
  const attach = (container: HTMLElement) => {
    const key = Object.keys(container).find((k) => k.startsWith('__reactContainer$'));
    const root = key ? (container as unknown as Record<string, Fiber & { stateNode: { current: Fiber } }>)[key] : null;
    const find = (fiber: Fiber | null): Fiber | null => {
      for (let f = fiber; f; f = f.sibling) {
        if (f.tag === 12) return f;
        const inner = find(f.child);
        if (inner) return inner;
      }
      return null;
    };
    profilerFiber = root ? find(root.stateNode.current.child) : null;
  };
  const snapshot = () => ({ commits: stats.commits, renders: stats.renders, byName: new Map(stats.byName) });
  const since = (before: ReturnType<typeof snapshot>) => {
    const byName: Record<string, number> = {};
    for (const [name, n] of stats.byName) {
      const d = n - (before.byName.get(name) ?? 0);
      if (d > 0) byName[name] = d;
    }
    return { commits: stats.commits - before.commits, renders: stats.renders - before.renders, byName };
  };
  return { onRender, attach, snapshot, since };
}

function mailbox(id: string, role: string | null, name = role ?? id): Mailbox {
  return {
    id, name, role, sortOrder: 0, totalEmails: 4, unreadEmails: 1, totalThreads: 4, unreadThreads: 1, isSubscribed: true,
    myRights: { mayAddItems: true, mayRemoveItems: true, mayCreateChild: true, mayRename: true, mayDelete: true },
  } as unknown as Mailbox;
}
const folders = [
  mailbox('inbox', 'inbox'), mailbox('drafts', 'drafts'), mailbox('sent', 'sent'), mailbox('trash', 'trash'),
  mailbox('projects', null, 'Projects'), mailbox('family', null, 'Family'),
];
function message(id: string, hour: number, mailboxId = 'inbox'): Email {
  return {
    id, threadId: `t-${id}`, subject: id, receivedAt: `2026-10-26T${String(hour).padStart(2, '0')}:00:00Z`,
    keywords: { $seen: true }, mailboxIds: { [mailboxId]: true }, from: [{ email: `${id}@example.org` }],
  } as unknown as Email;
}
const inbox = [message('a', 12), message('b', 11), message('open', 10), message('c', 9)];
const trash = [message('t1', 8, 'trash'), message('t2', 7, 'trash')];
const row = (email: Email) => ({ key: email.id, members: [email.id] });

let client: ReturnType<typeof makeClientDouble>;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  clearAllHooks();
  client = makeClientDouble({
    getMailboxes: async () => folders,
    getEmail: async (id: string) => [...inbox, ...trash].find((email) => email.id === id) ?? null,
  });
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({ enableUnifiedMailbox: false, mailLayout: 'split', markAsReadDelay: -1, hideAccountSwitcher: true } as never);
  const fetchEmails = vi.fn(async (_client: unknown, mailboxId?: string) => {
    const emails = mailboxId === 'trash' ? trash : inbox;
    useEmailStore.setState({ emails, isLoading: false, listRows: emails.map(row), listRowsEmails: emails } as never);
  });
  // As the store does: the query and the loading state first, then the hits.
  const searchEmails = vi.fn(async (_client: unknown, query: string) => {
    useEmailStore.setState({ searchQuery: query, isLoading: true } as never);
    await Promise.resolve();
    const hits = [inbox[0], inbox[2]];
    useEmailStore.setState({ emails: hits, isLoading: false, listRows: hits.map(row), listRowsEmails: hits } as never);
  });
  useEmailStore.setState({
    emails: inbox, selectedEmail: null, selectedMailbox: 'inbox', selectedKeyword: null, mailboxes: folders,
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
    selectedEmailKeys: new Set(), listRows: inbox.map(row), listRowsEmails: inbox,
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails, searchEmails,
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
  } as never);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mountPage() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const counter = renderCounter();
  const view = render(
    <PushPromptProvider>
      <Profiler id="mail" onRender={counter.onRender}><MailApp /></Profiler>
    </PushPromptProvider>,
  );
  counter.attach(view.container);
  await screen.findByText('message list', {}, { timeout: 5000 });
  // Let the mount settle (late effects, the folder list, lazy parts).
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  return counter;
}
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(300); });

// The limits: what the page drew when this test was written, per path.
const LIMITS = {
  open: { commits: 5, renders: 210 },
  // Two commits: the folder column settles one render after it is first drawn,
  // which here is this switch (its folders are unfolded from the first render).
  folder: { commits: 2, renders: 80 },
  search: { commits: 2, renders: 80 },
};

function report(path: string, cost: { commits: number; renders: number; byName: Record<string, number> }) {
  console.info(`[render-counts] ${path}: ${cost.commits} commits, ${cost.renders} renders`, JSON.stringify(cost.byName));
}

describe('what the mail page draws', () => {
  it('opening a message', async () => {
    const counter = await mountPage();
    const before = counter.snapshot();
    act(() => { list.select?.(inbox[2]); });
    await screen.findByText('reading open', {}, { timeout: 5000 });
    await settle();
    const cost = counter.since(before);
    report('open', cost);
    expect(cost.commits).toBeLessThanOrEqual(LIMITS.open.commits);
    expect(cost.renders).toBeLessThanOrEqual(LIMITS.open.renders);
  });

  it('switching folders', async () => {
    const counter = await mountPage();
    const before = counter.snapshot();
    const trashRow = document.querySelector('[data-mailbox-id="trash"]');
    expect(trashRow).not.toBeNull();
    fireEvent.click(trashRow!);
    await settle();
    expect(useEmailStore.getState().selectedMailbox).toBe('trash');
    const cost = counter.since(before);
    report('folder', cost);
    expect(cost.byName.PushPromptSlot ?? 0).toBe(0);
    expect(cost.byName.PagePrompt ?? 0).toBe(0);
    expect(cost.commits).toBeLessThanOrEqual(LIMITS.folder.commits);
    expect(cost.renders).toBeLessThanOrEqual(LIMITS.folder.renders);
  });

  it('searching', async () => {
    const counter = await mountPage();
    const before = counter.snapshot();
    act(() => { search.submit?.('report'); });
    await settle();
    expect(useEmailStore.getState().searchQuery).toBe('report');
    const cost = counter.since(before);
    report('search', cost);
    expect(cost.commits).toBeLessThanOrEqual(LIMITS.search.commits);
    expect(cost.renders).toBeLessThanOrEqual(LIMITS.search.renders);
  });
});
