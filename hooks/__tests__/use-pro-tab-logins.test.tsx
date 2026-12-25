import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useProTabLogins } from '@/hooks/use-pro-tab-logins';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { useProTabStore, type ProTab } from '@/stores/pro-tab-store';

const entry = (id: string, over: Partial<AccountEntry> = {}) => ({ id, email: id, label: id, isConnected: true, ...over }) as AccountEntry;
const message = (id: string, login: string): ProTab => ({ id, kind: 'email', labelKey: '', title: id, closeable: true, paneId: 'main', emailData: { accountId: 'x', clientAccountId: login, emailId: id, mailboxId: null, title: id } });
const open = () => useProTabStore.getState().tabs.map((tab) => tab.id);

beforeEach(() => {
  useAccountStore.setState({ accounts: [entry('a'), entry('b')] });
  useProTabStore.setState({
    tabs: [{ id: 'mail', kind: 'mail', labelKey: 'mail', closeable: false, paneId: 'main' }, message('of-a', 'a'), message('of-b', 'b')],
    activeTabId: 'of-b', activeSplitTabId: null, focusedPaneId: 'main', splitOrientation: null, loadedTabIds: ['of-b'], tabHistory: ['of-b', 'of-a'], closedTabs: [],
  });
});
afterEach(() => cleanup());

describe('tabs of an account that signs out', () => {
  it('close, and the tab used before comes to the front', () => {
    renderHook(() => useProTabLogins(true));
    act(() => useAccountStore.setState({ accounts: [entry('a')] }));
    expect(open()).toEqual(['mail', 'of-a']);
    expect(useProTabStore.getState().activeTabId).toBe('of-a');
  });

  it('close with a message in them that has no draft yet', () => {
    useProTabStore.setState({ tabs: [...useProTabStore.getState().tabs, { id: 'typed', kind: 'compose', labelKey: '', closeable: true, paneId: 'main', composeData: { sessionId: 1, mode: 'compose', title: 'New message' } }] });
    useProTabStore.getState().noteComposeLogin('typed', 'b');
    renderHook(() => useProTabLogins(true));
    expect(open()).toContain('typed');
    act(() => useAccountStore.setState({ accounts: [entry('a')] }));
    expect(open()).toEqual(['mail', 'of-a']);
  });

  it('close as the shell opens when the account left before', () => {
    useAccountStore.setState({ accounts: [entry('a')] });
    renderHook(() => useProTabLogins(true));
    expect(open()).toEqual(['mail', 'of-a']);
  });

  it('stay while the account only has to sign in again', () => {
    renderHook(() => useProTabLogins(true));
    act(() => useAccountStore.setState({ accounts: [entry('a'), entry('b', { isConnected: false, awaitingSignIn: true })] }));
    expect(open()).toEqual(['mail', 'of-a', 'of-b']);
  });

  it('stay where there is no account list, or before anyone is signed in', () => {
    const { rerender } = renderHook(({ on }) => useProTabLogins(on), { initialProps: { on: false } });
    act(() => useAccountStore.setState({ accounts: [entry('a')] }));
    expect(open()).toHaveLength(3);
    act(() => useAccountStore.setState({ accounts: [] }));
    rerender({ on: true });
    expect(open()).toHaveLength(3);
  });
});
