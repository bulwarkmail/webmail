import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The embedding page learns where the app is and how many unread messages the
// inbox holds. Both are posted to the pinned parent origin, only while the app
// is embedded.

const bridge = vi.hoisted(() => ({
  embedded: true,
  notifyParent: vi.fn(),
}));
const nav = vi.hoisted(() => ({ pathname: '/en/mail' }));
const config = vi.hoisted(() => ({ embeddedMode: true, parentOrigin: 'https://parent.example.com' }));

vi.mock('@/lib/iframe-bridge', () => ({
  isEmbedded: () => bridge.embedded,
  notifyParent: bridge.notifyParent,
  listenFromParent: () => () => {},
}));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => config }));

import { EmbeddedBridgeProvider } from '../embedded-bridge-provider';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import type { Mailbox } from '@/lib/jmap/types';

function inbox(unreadEmails: number, extra: Partial<Mailbox> = {}): Mailbox {
  return {
    id: 'inbox', name: 'Inbox', role: 'inbox', sortOrder: 1, totalEmails: 10, unreadEmails,
    totalThreads: 10, unreadThreads: unreadEmails, myRights: {}, isSubscribed: true, ...extra,
  } as Mailbox;
}

function mount() {
  return render(<EmbeddedBridgeProvider><span /></EmbeddedBridgeProvider>);
}

const sent = (type: string) => bridge.notifyParent.mock.calls.filter((c) => c[0] === type);

describe('EmbeddedBridgeProvider reports', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    bridge.embedded = true;
    bridge.notifyParent.mockClear();
    nav.pathname = '/en/mail';
    config.embeddedMode = true;
    config.parentOrigin = 'https://parent.example.com';
    useAuthStore.setState({ username: 'ann@example.com' });
    useEmailStore.setState({ mailboxes: [inbox(3)] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('posts the current path, and again when it changes', () => {
    const view = mount();
    expect(sent('navigation')).toEqual([['navigation', { path: '/en/mail' }]]);
    nav.pathname = '/en/calendar';
    view.rerender(<EmbeddedBridgeProvider><span /></EmbeddedBridgeProvider>);
    expect(sent('navigation')[1]).toEqual(['navigation', { path: '/en/calendar' }]);
  });

  it('posts the inbox unread count after the debounce, and every change after it', () => {
    mount();
    expect(sent('unread')).toHaveLength(0);
    act(() => { vi.advanceTimersByTime(500); });
    expect(sent('unread')).toEqual([['unread', { mailbox: 'ann@example.com', count: 3 }]]);

    act(() => { useEmailStore.setState({ mailboxes: [inbox(2)] }); });
    act(() => { useEmailStore.setState({ mailboxes: [inbox(1)] }); });
    act(() => { vi.advanceTimersByTime(500); });
    expect(sent('unread')).toHaveLength(2);
    expect(sent('unread')[1]).toEqual(['unread', { mailbox: 'ann@example.com', count: 1 }]);
  });

  it('ignores a shared inbox and says nothing while no inbox is loaded', () => {
    useEmailStore.setState({ mailboxes: [inbox(9, { isShared: true })] });
    mount();
    act(() => { vi.advanceTimersByTime(1000); });
    expect(sent('unread')).toHaveLength(0);
  });

  it('posts the new account\'s count after a switch to an account kept on screen', () => {
    mount();
    act(() => { vi.advanceTimersByTime(500); });
    expect(sent('unread')).toHaveLength(1);

    // switchAccount restores the other account's mailboxes and its name in one go.
    act(() => {
      useEmailStore.setState({ mailboxes: [inbox(7)] });
      useAuthStore.setState({ username: 'bob@example.com' });
    });
    act(() => { vi.advanceTimersByTime(500); });
    expect(sent('unread')).toEqual([
      ['unread', { mailbox: 'ann@example.com', count: 3 }],
      ['unread', { mailbox: 'bob@example.com', count: 7 }],
    ]);
  });

  it('posts the new account\'s count after a switch that loads its mailboxes', () => {
    mount();
    act(() => { vi.advanceTimersByTime(500); });

    // switchAccount empties the stores first, then names the account, then loads.
    act(() => { useEmailStore.setState({ mailboxes: [] }); });
    act(() => { useAuthStore.setState({ username: 'bob@example.com' }); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(sent('unread')).toHaveLength(1);

    act(() => { useEmailStore.setState({ mailboxes: [inbox(7)] }); });
    act(() => { vi.advanceTimersByTime(500); });
    expect(sent('unread')).toEqual([
      ['unread', { mailbox: 'ann@example.com', count: 3 }],
      ['unread', { mailbox: 'bob@example.com', count: 7 }],
    ]);
  });

  it('posts nothing when not embedded, or without embedded mode or a parent origin', () => {
    bridge.embedded = false;
    mount().unmount();
    bridge.embedded = true;
    config.embeddedMode = false;
    mount().unmount();
    config.embeddedMode = true;
    config.parentOrigin = '';
    mount().unmount();
    act(() => { vi.advanceTimersByTime(1000); });
    expect(sent('unread')).toHaveLength(0);
    // navigation is also suppressed without embedding; without a parent origin
    // notifyParent itself refuses (lib/iframe-bridge), so only the first two are checked here.
    expect(sent('navigation')).toHaveLength(1);
  });
});
