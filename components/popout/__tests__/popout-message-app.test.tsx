import { useDocumentTitle } from '@/hooks/use-document-title';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { FakeBroadcastChannel } from '@/lib/__tests__/fixtures/fake-broadcast-channel';
import { openPopoutChannel } from '@/lib/popout/channel';
import { loginFingerprint } from '@/lib/pwa-notify/login-fingerprint';
import { useAccountStore } from '@/stores/account-store';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';

// The pop-out message around the view it hosts: the view is stubbed, since the
// Pro tab's tests cover it. The next-intl mock returns the key.

type ViewProps = {
  emailId: string;
  client?: unknown;
  clientAccountId?: string;
  accountId?: string;
  liveState?: { keywords?: Record<string, boolean>; mailboxIds?: Record<string, boolean> } | null;
  onLoaded?: (email: Email) => void;
  onClose: () => void;
  onOpenCompose?: (data: { mode: string }) => void;
  onMailChanged?: () => void;
};
let view: ViewProps;

vi.mock('@/components/pro/pro-email-view', () => ({
  ProEmailView: (props: ViewProps) => {
    view = props;
    return <div data-testid="message-view" />;
  },
}));
vi.mock('../popout-shell', () => ({
  PopoutShell: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoutNotice: ({ title, children }: { title: string; children: React.ReactNode }) => <div><h1>{title}</h1>{children}</div>,
  PopoutSkeleton: () => <div data-testid="skeleton" />,
}));
vi.mock('@/hooks/use-document-title', () => ({ useDocumentTitle: vi.fn() }));
type SavedProps = { blobId: string; name?: string; accountId?: string; onImported: (target: { emailId: string; ownerAccountId?: string }) => void };
let saved: SavedProps | null = null;
vi.mock('../popout-saved-message', () => ({
  PopoutSavedMessage: (props: SavedProps) => {
    saved = props;
    return <div data-testid="saved-message" />;
  },
}));

const { PopoutMessageApp } = await import('../popout-message-app');

const original = { auth: useAuthStore.getState(), email: useEmailStore.getState() };
const EMAIL = { id: 'm/1', subject: 'Hello', keywords: { $seen: true }, mailboxIds: { inbox: true } } as unknown as Email;
let found: Array<Partial<Email>> | Error;
let client: { getSomeEmails: ReturnType<typeof vi.fn> };

const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
};

beforeEach(() => {
  FakeBroadcastChannel.reset();
  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
  window.history.replaceState(null, '', '/en/popout/message/m%2F1?account=login-b&owner=group');
  found = [EMAIL];
  client = {
    getSomeEmails: vi.fn(async () => {
      if (found instanceof Error) throw found;
      return found;
    }),
  };
  useAuthStore.setState({
    client: client as never,
    activeAccountId: 'login-a',
    getClientForAccount: (id: string) => (id === 'login-b' ? client : undefined) as never,
  });
  useEmailStore.setState({
    emails: [],
    mailboxes: [{ id: 'inbox', name: 'Inbox', role: 'inbox' }, { id: 'archive', name: 'Old mail', role: null }] as never,
    fetchMailboxes: vi.fn(async () => {}) as never,
  });
});

afterEach(() => {
  cleanup();
  useAuthStore.setState(original.auth);
  useEmailStore.setState(original.email);
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it('loads the folders of its own login, with another one active', async () => {
  const own = makeClientDouble({ getSomeEmails: async () => [EMAIL], getAllMailboxesWithState: async () => ({ mailboxes: [{ id: 'work', name: 'Work' }], states: {} }) });
  useAuthStore.setState({
    client: makeClientDouble(), getClientForAccount: ((id: string) => (id === 'login-b' ? own : undefined)) as never,
    getAllConnectedClients: () => new Map([['login-b', own]]) as never,
  });
  useEmailStore.setState({ mailboxes: [], fetchMailboxes: original.email.fetchMailboxes });
  render(<PopoutMessageApp id="m/1" />);
  await settle();
  expect(useEmailStore.getState().mailboxes.map(({ id }) => id)).toEqual(['work']);
});

describe('a message opened from a bulwark:// link', () => {
  it('asks for nothing automatic: such a link may show a message, not act on it', async () => {
    window.history.replaceState(null, '', '/en/popout/message/m%2F1?account=login-b&via=link');
    render(<PopoutMessageApp id="m/1" />);
    await settle();
    expect((view as unknown as { noAutomaticActions?: boolean }).noAutomaticActions).toBe(true);
  });

  it('an ordinary pop-out acts as ever', async () => {
    render(<PopoutMessageApp id="m/1" />);
    await settle();
    expect((view as unknown as { noAutomaticActions?: boolean }).noAutomaticActions).toBeFalsy();
  });
});

describe('PopoutMessageApp', () => {
  // desktop-p2-5: "<subject> - <account> - Bulwark" was the main window's title too.
  it('in the desktop app, leaves the account out of its title; in a browser, keeps it', async () => {
    const title = vi.mocked(useDocumentTitle);
    title.mockClear();
    render(<PopoutMessageApp id="m/1" />);
    await settle();
    expect(title.mock.calls.at(-1)?.[1]).toEqual({ showAccount: true });
    cleanup();
    title.mockClear();
    window.bulwarkDesktop = { version: 1, platform: 'win32', windows: {} } as never;
    try {
      render(<PopoutMessageApp id="m/1" />);
      await settle();
      expect(title.mock.calls.at(-1)?.[1]).toEqual({ showAccount: false });
    } finally {
      delete window.bulwarkDesktop;
    }
  });

  // pass-2 mail-p2-5: the window showed one message of a conversation.
  it('reads the message in its conversation, as the reading pane does', async () => {
    render(<PopoutMessageApp id="m/1" />);
    await settle();
    expect((view as unknown as { conversation?: boolean }).conversation).toBe(true);
  });

  it('opens the message of the address, through its login and account', async () => {
    render(<PopoutMessageApp id="rendered-for-another-id" />);
    await settle();
    expect(view.emailId).toBe('m/1');
    expect(view.clientAccountId).toBe('login-b');
    expect(view.accountId).toBe('group');
    expect(client.getSomeEmails).toHaveBeenCalledWith(['m/1'], 'group');
  });

  it('shows the message once the folders are in: Delete needs Trash, and the toolbar must not move', async () => {
    let finish: () => void = () => {};
    useEmailStore.setState({ mailboxes: [], fetchMailboxes: vi.fn(() => new Promise<void>((resolve) => { finish = resolve; })) as never });
    render(<PopoutMessageApp id="m1" />);
    await settle();
    expect(screen.queryByTestId('message-view')).toBeNull();
    expect(screen.getByTestId('skeleton')).toBeTruthy();
    await act(async () => { finish(); });
    await settle();
    expect(screen.getByTestId('message-view')).toBeTruthy();
  });

  it('shows the message anyway when the folders cannot be fetched', async () => {
    useEmailStore.setState({ mailboxes: [], fetchMailboxes: vi.fn(async () => { throw new Error('offline'); }) as never });
    render(<PopoutMessageApp id="m1" />);
    await settle();
    expect(screen.getByTestId('message-view')).toBeTruthy();
  });

  it('puts the loaded message where delete, move, star and read look for it', async () => {
    render(<PopoutMessageApp id="m1" />);
    await settle();
    act(() => view.onLoaded?.(EMAIL));
    expect(useEmailStore.getState().emails).toEqual([EMAIL]);
    expect(useEmailStore.getState().selectedMailbox).toBe('inbox');
  });

  it('says so when the message is gone', async () => {
    found = [];
    render(<PopoutMessageApp id="m1" />);
    await screen.findByText('message_gone_title');
    expect(screen.queryByTestId('message-view')).toBeNull();
  });

  it('keeps the message on screen when the server does not answer', async () => {
    found = new TypeError('Failed to fetch');
    render(<PopoutMessageApp id="m1" />);
    await settle();
    expect(screen.getByTestId('message-view')).toBeTruthy();
    expect(screen.queryByText('message_gone_title')).toBeNull();
  });

  it('checks again when another window reports a change, and shows the new flags', async () => {
    const main = openPopoutChannel(() => {})!;
    render(<PopoutMessageApp id="m1" />);
    await settle();
    act(() => view.onLoaded?.(EMAIL));
    found = [{ ...EMAIL, keywords: { $seen: false } }];
    main.post({ type: 'state-change' });
    await waitFor(() => expect(view.liveState?.keywords).toEqual({ $seen: false }));
    // And the next toggle starts from them.
    expect(useEmailStore.getState().emails[0].keywords).toEqual({ $seen: false });
    main.close();
  });

  it('checks again when the window gets the focus', async () => {
    render(<PopoutMessageApp id="m1" />);
    await settle();
    found = [];
    act(() => { window.dispatchEvent(new Event('focus')); });
    await screen.findByText('message_gone_title');
  });

  it('says where a moved message went, and keeps showing it', async () => {
    useEmailStore.setState({ mailboxes: [{ id: 'group:archive', originalId: 'archive', name: 'Team archive', role: null, isShared: true, accountId: 'group' }] as never });
    render(<PopoutMessageApp id="m1" />);
    await settle();
    expect(document.querySelector('[data-popout-moved]')).toBeNull();
    found = [{ ...EMAIL, mailboxIds: { archive: true } }];
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(document.querySelector('[data-popout-moved]')?.textContent).toContain('message_moved_to'));
    expect(screen.getByTestId('message-view')).toBeTruthy();
  });

  it('names no folder of the user\'s own that has the id of the shared one', async () => {
    render(<PopoutMessageApp id="m1" />);
    await settle();
    found = [{ ...EMAIL, mailboxIds: { archive: true } }];
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(document.querySelector('[data-popout-moved]')?.textContent).toBe('message_moved'));
  });

  it('tells the main window when it changed something', async () => {
    const heard: string[] = [];
    const main = openPopoutChannel((message) => heard.push(message.type))!;
    render(<PopoutMessageApp id="m1" />);
    await settle();
    act(() => view.onMailChanged?.());
    await settle();
    expect(heard).toContain('mail-changed');
    main.close();
  });

  it('closes the window when the message leaves it', async () => {
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    render(<PopoutMessageApp id="m1" />);
    await settle();
    act(() => view.onClose());
    expect(close).toHaveBeenCalledTimes(1);
    close.mockRestore();
  });
});

describe('a message from a file (desktop-p3-5)', () => {
  beforeEach(() => {
    saved = null;
    window.history.replaceState(null, '', '/en/popout/message/_?blob=blob-1&name=letter.eml&account=login-b');
  });

  it('shows the uploaded file, not a stored message', async () => {
    render(<PopoutMessageApp id="_" />);
    await settle();
    expect(screen.getByTestId('saved-message')).toBeTruthy();
    expect(screen.queryByTestId('message-view')).toBeNull();
    expect(saved).toMatchObject({ blobId: 'blob-1', name: 'letter.eml', accountId: 'login-b' });
    expect(client.getSomeEmails).not.toHaveBeenCalled();
  });

  it('once imported, the window is that message\'s, and a reload opens it there', async () => {
    render(<PopoutMessageApp id="_" />);
    await settle();
    act(() => saved?.onImported({ emailId: 'new-1', ownerAccountId: 'group' }));
    await settle();
    expect(screen.queryByTestId('saved-message')).toBeNull();
    expect(view.emailId).toBe('new-1');
    expect(view.clientAccountId).toBe('login-b');
    expect(view.accountId).toBe('group');
    expect(window.location.pathname + window.location.search).toBe('/popout/message/new-1?account=login-b&owner=group');
  });
});

/**
 * A message window names its login in its address. When that login has no
 * client in the window (dropped while the window is open: the desktop server
 * policy, a login that did not come back), the window shows nothing of the
 * message: through the login that is active instead, the same id is another
 * account's message. It is not read, looked up or given its folders through
 * that other login.
 */
describe('a message window whose login has no client while another login is active', () => {
  let active: { getSomeEmails: ReturnType<typeof vi.fn>; getAccountId: () => string };
  let fetchMailboxes: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    view = null as unknown as ViewProps;
    // The window of login b's message eaaaaab.
    window.history.replaceState(null, '', '/en/popout/message/eaaaaab?account=login-b');
    // Login a is the active one here now and has its own eaaaaab; login b has no client.
    active = {
      getAccountId: () => 'ee',
      getSomeEmails: vi.fn(async () => [{ id: 'eaaaaab', subject: 'OWN private note', keywords: {}, mailboxIds: { a: true } }]),
    };
    fetchMailboxes = vi.fn(async () => {});
    useAuthStore.setState({
      client: active as never,
      activeAccountId: 'login-a',
      getClientForAccount: ((id: string) => (id === 'login-a' ? active : undefined)) as never,
    });
    useEmailStore.setState({
      emails: [],
      mailboxes: [{ id: 'a', name: 'Inbox', role: 'inbox' }] as never,
      fetchMailboxes: fetchMailboxes as never,
    });
  });

  it('does not hand the message view the active login\'s client', async () => {
    render(<PopoutMessageApp id="eaaaaab" />);
    await settle();
    // Either no view at all, or one that has no client to read through.
    expect(view?.client).not.toBe(active);
  });

  it('does not look the id up through the active login', async () => {
    render(<PopoutMessageApp id="eaaaaab" />);
    await settle();
    expect(active.getSomeEmails).not.toHaveBeenCalled();
  });

  it('does not fetch the active login\'s folders for it', async () => {
    render(<PopoutMessageApp id="eaaaaab" />);
    await settle();
    expect(fetchMailboxes).not.toHaveBeenCalled();
  });
});

/**
 * A message window's address names its login (`?account=`). The desktop shell
 * also opens one from a `bulwark://message/<id>` link, and that link names no
 * login when it was made without one (a link pasted from elsewhere, an older
 * shell): `/popout/message/<id>?via=link`, or `?owner=<account>&via=link`.
 *
 * Message ids repeat across logins. While several logins are in the account
 * list, such a window must open nothing: through the active login the id is
 * that login's message, not necessarily the one the link meant. With a single
 * login it opens as that login's, as before. A login named by its fingerprint
 * (how a notification's or the tray's context names one) opens as that login.
 */
describe('a message window from an address that names no login by id', () => {
  const originalAccounts = useAccountStore.getState();
  const SERVER = 'https://mail.example.org';
  const entry = (username: string, isDefault: boolean) => ({
    label: username, serverUrl: SERVER, username, authMode: 'basic' as const,
    rememberMe: false, displayName: username, email: username, lastLoginAt: 0,
    isConnected: true, hasError: false, isDefault,
  });
  let active: { getSomeEmails: ReturnType<typeof vi.fn>; getAccountId: () => string };
  let other: { getSomeEmails: ReturnType<typeof vi.fn>; getAccountId: () => string };
  let fetchMailboxes: ReturnType<typeof vi.fn>;
  let a: string;
  let b: string;

  beforeEach(() => {
    view = null as unknown as ViewProps;
    saved = null;
    useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
    a = useAccountStore.getState().addAccount(entry('a@example.org', true));
    b = useAccountStore.getState().addAccount(entry('b@example.org', false));
    useAccountStore.getState().setActiveAccount(a);
    // Both logins have a message eaaaaab; login a is the active one.
    active = {
      getAccountId: () => 'ee',
      getSomeEmails: vi.fn(async () => [{ id: 'eaaaaab', subject: 'OWN private note', keywords: {}, mailboxIds: { a: true } }]),
    };
    other = {
      getAccountId: () => 'ef',
      getSomeEmails: vi.fn(async () => [{ id: 'eaaaaab', subject: 'B payroll', keywords: {}, mailboxIds: { a: true } }]),
    };
    fetchMailboxes = vi.fn(async () => {});
    const connected = new Map<string, unknown>([[a, active], [b, other]]);
    useAuthStore.setState({
      client: active as never,
      activeAccountId: a,
      getClientForAccount: ((id: string) => connected.get(id)) as never,
    });
    useEmailStore.setState({
      emails: [],
      mailboxes: [{ id: 'a', name: 'Inbox', role: 'inbox' }] as never,
      fetchMailboxes: fetchMailboxes as never,
    });
  });

  afterEach(() => {
    useAccountStore.setState(originalAccounts);
  });

  describe('while two logins are signed in', () => {
    it.each([
      ['a desktop link without an account', '/en/popout/message/eaaaaab?via=link'],
      ['a link with an owner and no account', '/en/popout/message/eaaaaab?owner=ef&via=link'],
      ['a bare window address', '/en/popout/message/eaaaaab'],
    ])('%s: shows no message of the active login', async (_label, address) => {
      window.history.replaceState(null, '', address);
      render(<PopoutMessageApp id="eaaaaab" />);
      await settle();
      // Either no view at all, or one that has no client to read through.
      expect(view?.client).not.toBe(active);
      expect(active.getSomeEmails).not.toHaveBeenCalled();
      expect(fetchMailboxes).not.toHaveBeenCalled();
    });

    it('says why it opened nothing', async () => {
      window.history.replaceState(null, '', '/en/popout/message/eaaaaab?via=link');
      render(<PopoutMessageApp id="eaaaaab" />);
      await settle();
      expect(screen.getByText('link_names_no_account')).toBeInTheDocument();
      expect(view).toBeNull();
    });

    it('a message from a file whose address names no login is not read either', async () => {
      window.history.replaceState(null, '', '/en/popout/message/_?blob=Gblob1&name=saved.eml');
      render(<PopoutMessageApp id="_" />);
      await settle();
      expect(saved).toBeNull();
      expect(screen.getByText('link_names_no_account')).toBeInTheDocument();
    });
  });

  describe('that names its login by fingerprint', () => {
    it('opens the message of the login with that fingerprint, through that login', async () => {
      const print = await loginFingerprint(SERVER, 'b@example.org');
      window.history.replaceState(null, '', `/en/popout/message/eaaaaab?owner=ef&account=${print}&via=link`);
      render(<PopoutMessageApp id="eaaaaab" />);
      await settle();
      await settle();
      expect(view?.client).toBe(other);
      expect(view?.clientAccountId).toBe(b);
      expect(active.getSomeEmails).not.toHaveBeenCalled();
    });

    it('opens nothing for a fingerprint of no login here, and reads nothing through the active login', async () => {
      const print = await loginFingerprint('https://elsewhere.example.net', 'c@example.net');
      window.history.replaceState(null, '', `/en/popout/message/eaaaaab?account=${print}&via=link`);
      render(<PopoutMessageApp id="eaaaaab" />);
      await settle();
      await settle();
      expect(view?.client).not.toBe(active);
      expect(active.getSomeEmails).not.toHaveBeenCalled();
      expect(fetchMailboxes).not.toHaveBeenCalled();
    });
  });

  describe('with one login', () => {
    beforeEach(() => {
      useAccountStore.getState().removeAccount(b);
      expect(useAccountStore.getState().accounts).toHaveLength(1);
    });

    it('opens that login\'s message, as before', async () => {
      window.history.replaceState(null, '', '/en/popout/message/eaaaaab?via=link');
      render(<PopoutMessageApp id="eaaaaab" />);
      await settle();
      expect(view?.client).toBe(active);
      expect(view?.clientAccountId).toBe(a);
      expect(screen.queryByText('link_names_no_account')).toBeNull();
    });

    it('opens a message from a file, as before', async () => {
      window.history.replaceState(null, '', '/en/popout/message/_?blob=Gblob1&name=saved.eml');
      render(<PopoutMessageApp id="_" />);
      await settle();
      expect(screen.getByTestId('saved-message')).toBeInTheDocument();
      expect(screen.queryByText('link_names_no_account')).toBeNull();
    });
  });
});
