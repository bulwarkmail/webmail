import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { TITLE_UNTIL_LOADED, useProTabStore, type ProTab } from '@/stores/pro-tab-store';
import { useEmailStore } from '@/stores/email-store';
import { useRestoredTabTitles } from '../use-restored-tab-titles';

const stored = (id: string, title = TITLE_UNTIL_LOADED): ProTab => ({
  id, kind: 'email', labelKey: '', title, closeable: true, paneId: 'main',
  emailData: { accountId: 'j', emailId: `m-${id}`, mailboxId: null, title },
});

const getEmailFields = vi.fn(async (ids: string[]) => ids.map((id) => ({ id, subject: id === 'm-empty' ? '' : `Subject of ${id}` })));

function current(id: string) {
  return useProTabStore.getState().tabs.find((tab) => tab.id === id);
}

beforeEach(() => {
  getEmailFields.mockClear();
  // One login, signed in: tabs stored without a login are its tabs.
  useAccountStore.setState({ accounts: [] });
  useAuthStore.setState({ client: { getEmailFields } as never, activeAccountId: 'login-a' });
});

describe('tabs restored without their subjects', () => {
  it('get them back without being opened, also an empty one', async () => {
    const tabs = [stored('a'), stored('empty'), stored('known', 'Known')];
    useProTabStore.setState({ tabs });
    renderHook(() => useRestoredTabTitles(tabs));
    await waitFor(() => expect(current('a')?.title).toBe('Subject of m-a'));
    expect(current('a')?.emailData?.title).toBe('Subject of m-a');
    await waitFor(() => expect(current('empty')?.title).toBe('no_subject'));
    // One request for both, not one per tab.
    expect(getEmailFields).toHaveBeenCalledTimes(1);
    expect(getEmailFields).toHaveBeenCalledWith(['m-a', 'm-empty'], ['id', 'subject'], 'j');
  });

  it('are asked for once while other logins connect, and an answer that comes late changes no other title', async () => {
    const tabs = [stored('a'), stored('b')];
    useProTabStore.setState({ tabs });
    let answer = () => {};
    getEmailFields.mockImplementationOnce((ids: string[]) => new Promise((resolve) => { answer = () => resolve(ids.map((id) => ({ id, subject: `Late ${id}` }))); }));
    renderHook(() => useRestoredTabTitles(tabs));
    act(() => useAuthStore.setState((s) => ({ connectedAccountsRevision: s.connectedAccountsRevision + 1 })));
    act(() => useProTabStore.getState().updateTabTitle('b', 'Opened meanwhile'));
    answer();
    await waitFor(() => expect(current('a')?.title).toBe('Late m-a'));
    expect(current('b')?.title).toBe('Opened meanwhile');
    expect(getEmailFields).toHaveBeenCalledTimes(1);
  });

  it('wait for a client, and keep their mark if the message can\'t be read', async () => {
    const tabs = [stored('a')];
    useProTabStore.setState({ tabs });
    useAuthStore.setState({ client: null });
    const { rerender } = renderHook(() => useRestoredTabTitles(tabs));
    expect(getEmailFields).not.toHaveBeenCalled();
    getEmailFields.mockRejectedValueOnce(new Error('offline'));
    useAuthStore.setState({ client: { getEmailFields } as never });
    rerender();
    await waitFor(() => expect(getEmailFields).toHaveBeenCalled());
    expect(current('a')?.title).toBe(TITLE_UNTIL_LOADED);
  });

  it('a folder gets its name although neither Mail nor a folder is in front to read the folders', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const getAllMailboxes = vi.fn(async () => [{ id: 'f1', name: 'Projects', role: null }]);
    useAuthStore.setState({ client: { getEmailFields, getAllMailboxes, getAccountId: () => 'j' } as never, getClientForAccount: (() => undefined) as never });
    useEmailStore.setState({ mailboxes: [], accountMailboxes: {}, accountSharedMailboxes: {} });
    const tab: ProTab = { id: 'f', kind: 'folder', labelKey: '', title: TITLE_UNTIL_LOADED, closeable: true, paneId: 'main', folderData: { accountId: 'login-a', mailboxId: 'f1', title: TITLE_UNTIL_LOADED } as never };
    useProTabStore.setState({ tabs: [tab] });
    renderHook(() => useRestoredTabTitles(useProTabStore((s) => s.tabs)));
    // Mail would have asked by itself.
    expect(getAllMailboxes).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    vi.useRealTimers();
    await waitFor(() => expect(current('f')?.title).toBe('Projects'));
    expect(getAllMailboxes).toHaveBeenCalledTimes(1);
  });

  // Ids repeat across logins: a tab that names its login is read through
  // that login only, and one that names none is read only where a single
  // login can own it.
  describe('with two logins signed in', () => {
    const other = vi.fn(async (ids: string[]) => ids.map((id) => ({ id, subject: `Other login's ${id}` })));
    const entry = (id: string) => ({ id, label: id, email: id, username: id, serverUrl: 'https://mail.example', isConnected: true }) as never;

    beforeEach(() => {
      other.mockClear();
      useAccountStore.setState({ accounts: [entry('login-a'), entry('login-b')] });
      useAuthStore.setState({
        getClientForAccount: ((id: string) => (id === 'login-a' ? { getEmailFields } : id === 'login-b' ? { getEmailFields: other } : undefined)) as never,
      });
    });
    afterEach(() => {
      useAccountStore.setState({ accounts: [] });
      useAuthStore.setState({ getClientForAccount: (() => undefined) as never });
    });

    it('a tab that names its login gets its subject from that login', async () => {
      const tab = stored('a');
      tab.emailData!.clientAccountId = 'login-b';
      useProTabStore.setState({ tabs: [tab] });
      renderHook(() => useRestoredTabTitles([tab]));
      await waitFor(() => expect(current('a')?.title).toBe("Other login's m-a"));
      expect(getEmailFields).not.toHaveBeenCalled();
    });

    it('a tab that names none is not read through the active login', async () => {
      const tabs = [stored('a')];
      useProTabStore.setState({ tabs });
      renderHook(() => useRestoredTabTitles(tabs));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(getEmailFields).not.toHaveBeenCalled();
      expect(other).not.toHaveBeenCalled();
      expect(current('a')?.title).toBe(TITLE_UNTIL_LOADED);
    });
  });
});
