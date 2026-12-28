import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A folder in a tab of its own: which login's folder it is, and what the Mail page it
// draws gets to work with. The page itself has its own tests.
vi.mock('next-intl', () => ({ useTranslations: () => Object.assign((key: string) => key, { has: () => false }) }));
vi.mock('@/components/mail/mail-app', async () => {
  const { useEmailStore } = await import('@/stores/email-store');
  const { useEmailStoreApi, useIsFolderTab } = await import('@/hooks/use-email-store-api');
  const { useAuthStore } = await import('@/stores/auth-store');
  return {
    MailApp: ({ onFolderShown }: { onFolderShown?: (id: string) => void }) => {
      const view = useEmailStoreApi();
      const inOwnTab = useIsFolderTab();
      const { emails, selectedMailbox } = useEmailStore((s) => s);
      useEffect(() => { void view.getState().fetchEmails(useAuthStore.getState().client!, view.getState().selectedMailbox); }, [view]);
      return (
        <div data-testid="mail" data-own={inOwnTab} data-folder={selectedMailbox}>
          {emails.map((email) => <p key={email.id}>{email.subject}</p>)}
          <button onClick={() => { view.getState().selectMailbox('sent'); onFolderShown?.('sent'); }}>go to Sent</button>
        </div>
      );
    },
  };
});

import { droppedFolderTab } from '../pro-tab-address';
import { ProFolderTabBody } from '../pro-folder-tab-body';
import { ProTabFocusContext } from '@/hooks/use-pane-context';
import { makeClientDouble, type ClientDouble } from '@/lib/__tests__/helpers/client-double';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { frontMailView } from '@/stores/email/front-view';
import { useProTabStore } from '@/stores/pro-tab-store';

const entry = (username: string, isDefault: boolean) => ({
  label: username, serverUrl: 'https://mail.example.org', username, authMode: 'basic' as const,
  rememberMe: false, displayName: username, email: username, lastLoginAt: 0, isConnected: true, hasError: false, isDefault,
});
const folder = (id: string, role: string, accountId: string) => ({ id, name: role, role, sortOrder: 0, totalEmails: 1, unreadEmails: 1, accountId, myRights: {} });
const row = (subject: string) => ({ id: 'e1', threadId: 't', subject, receivedAt: '2026-11-11T10:00:00Z', keywords: {}, mailboxIds: { a: true } });
const clientOf = (account: string, subject: string) => makeClientDouble({ getAccountId: () => account, getEmails: vi.fn(async () => ({ emails: [row(subject)], total: 1, hasMore: false })) } as never);
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });

let a: string, b: string, clientA: ClientDouble, clientB: ClientDouble, connected: Map<string, ClientDouble>;
const revise = (patch: object = {}) => act(() => useAuthStore.setState((s) => ({ ...patch, connectedAccountsRevision: (s.connectedAccountsRevision ?? 0) + 1 }) as never));
const switchToB = () => {
  act(() => {
    useAccountStore.getState().setActiveAccount(b);
    useEmailStore.setState({ mailboxes: [folder('a', 'inbox', 'eb')], accountMailboxes: { [a]: [folder('a', 'inbox', 'ea')] } } as never);
  });
  revise({ activeAccountId: b, client: clientB });
};
const show = (accountId: string | null, focused = true) => render(<ProTabFocusContext.Provider value={focused}><ProFolderTabBody tabId="t1" data={{ accountId, mailboxId: 'a', title: 'Inbox' }} /></ProTabFocusContext.Provider>);

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
  a = useAccountStore.getState().addAccount(entry('a@example.org', true));
  b = useAccountStore.getState().addAccount(entry('b@example.org', false));
  useAccountStore.getState().setActiveAccount(a);
  clientA = clientOf('ea', 'A private note');
  clientB = clientOf('eb', 'B payroll');
  connected = new Map([[a, clientA], [b, clientB]]);
  useAuthStore.setState({ isAuthenticated: true, activeAccountId: a, client: clientA as never, getClientForAccount: ((id: string) => connected.get(id)) as never });
  useEmailStore.setState({ ...useEmailStore.getInitialState(), mailboxes: [folder('a', 'inbox', 'ea'), folder('sent', 'sent', 'ea')], accountMailboxes: { [b]: [folder('a', 'inbox', 'eb')] }, selectedMailbox: 'a' } as never, true);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); useAuthStore.setState(useAuthStore.getInitialState(), true); });

it('draws the Mail page over a store of its own', async () => {
  show(a);
  expect(await screen.findByText('A private note')).toBeInTheDocument();
  expect(screen.getByTestId('mail').dataset).toMatchObject({ own: 'true', folder: 'a' });
  expect(useEmailStore.getState().emails).toEqual([]);
});

it('goes to another folder of its account with its tab', async () => {
  useProTabStore.setState({ tabs: [{ id: 't1', kind: 'folder', labelKey: '', title: 'Inbox', closeable: true, paneId: 'main', folderData: { accountId: a, mailboxId: 'a', title: 'Inbox' } }] });
  show(a);
  await screen.findByText('A private note');
  act(() => screen.getByText('go to Sent').click());
  expect(screen.getByTestId('mail').dataset.folder).toBe('sent');
  expect(useProTabStore.getState().tabs.find((tab) => tab.id === 't1')).toMatchObject({ title: 'sent', folderData: { accountId: a, mailboxId: 'sent' } });
  expect(useEmailStore.getState().selectedMailbox).toBe('a');
});

it('is the list the plugins mean while it is in front', async () => {
  const view = show(a, false);
  await screen.findByText('A private note');
  expect(frontMailView().getState().emails).toEqual([]);
  view.rerender(<ProTabFocusContext.Provider value><ProFolderTabBody tabId="t1" data={{ accountId: a, mailboxId: 'a', title: 'Inbox' }} /></ProTabFocusContext.Provider>);
  expect(frontMailView().getState().emails).toHaveLength(1);
  view.unmount();
  expect(frontMailView().getState().emails).toEqual([]);
});

describe('the login it belongs to', () => {
  it('is the active one at the drop of its own folder, and stays that when another becomes active', async () => {
    const data = droppedFolderTab({ mailboxId: 'a', name: 'Inbox', accountId: null })!;
    expect(data).toEqual({ accountId: a, mailboxId: 'a', title: 'Inbox' });
    render(<ProFolderTabBody tabId="t1" data={data} />);
    await screen.findByText('A private note');
    switchToB();
    await settle();
    expect(clientB.getEmails).not.toHaveBeenCalled();
    expect(screen.getByText('A private note')).toBeInTheDocument();
  });

  it('takes its folder along when it signs out, and shows no other login\'s with the same id', async () => {
    show(b);
    await screen.findByText('B payroll');
    connected.delete(b);
    revise();
    await settle();
    expect(screen.getByText('not_connected')).toBeInTheDocument();
    expect(screen.queryByText('B payroll')).toBeNull();
    expect(clientA.getEmails).not.toHaveBeenCalled();
  });

  it('lists its folder once it is connected', async () => {
    connected.delete(b);
    show(b);
    expect(screen.getByText('not_connected')).toBeInTheDocument();
    connected.set(b, clientB);
    revise();
    expect(await screen.findByText('B payroll')).toBeInTheDocument();
    expect(clientA.getEmails).not.toHaveBeenCalled();
  });

  it('is nobody\'s in a tab kept from before that names none, with two logins signed in', async () => {
    show(null);
    switchToB();
    await settle();
    expect(screen.getByText('tab_names_no_account')).toBeInTheDocument();
    expect(clientA.getEmails).not.toHaveBeenCalled();
    expect(clientB.getEmails).not.toHaveBeenCalled();
  });

  it('is the only login there is in such a tab, also after a second one signs in', async () => {
    useAccountStore.getState().removeAccount(b);
    connected.delete(b);
    show(null);
    await screen.findByText('A private note');
    act(() => { b = useAccountStore.getState().addAccount(entry('b@example.org', false)); });
    connected.set(b, clientB);
    switchToB();
    await waitFor(() => expect(screen.getByText('A private note')).toBeInTheDocument());
    expect(clientB.getEmails).not.toHaveBeenCalled();
  });
});
