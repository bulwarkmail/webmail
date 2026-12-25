import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { droppedEmailTabs, droppedFolderTab, emailTabPath, mailTabPath, standardPathLeavingPro } from '../pro-tab-address';

// The Pro shell's address names a message with its login and account, so a
// reload opens that message and not one of another account or login with
// the same id. Here the team's Inbox (`ce`) is listed by login A, whose own
// account is `cf`, and login B (`bf`) has a message with the same id too.

const ID = 'eaaaaab';
const folders = [
  { id: 'a', name: 'Inbox', role: 'inbox', accountId: 'cf', isShared: false },
  { id: 'ce:a', originalId: 'a', name: 'Inbox', role: 'inbox', accountId: 'ce', isShared: true },
] as unknown as Mailbox[];
const row = (stamps: Partial<Email> = {}) => ({ id: ID, threadId: 't', subject: 'Order', receivedAt: '2026-11-11T10:00:00Z', keywords: {}, mailboxIds: { a: true }, ...stamps }) as Email;
const clientOf = (account: string) => ({ getAccountId: () => account });

const original = { auth: useAuthStore.getState(), email: useEmailStore.getState(), accounts: useAccountStore.getState().accounts };

beforeEach(() => {
  useAccountStore.setState({ accounts: [] });
  const a = clientOf('cf');
  useAuthStore.setState({
    activeAccountId: 'login-a', client: a as never,
    getClientForAccount: (id: string) => (id === 'login-a' ? a : id === 'login-b' ? clientOf('bf') : undefined) as never,
  } as never);
  useEmailStore.setState({
    mailboxes: folders, accountMailboxes: {}, viewingAccountId: null, selectedMailbox: 'ce:a',
    isUnifiedView: false, isScheduledView: false, searchQuery: '', searchMailboxId: '', emails: [],
  } as never);
});
afterEach(() => {
  useAuthStore.setState(original.auth);
  useEmailStore.setState(original.email);
  useAccountStore.setState({ accounts: original.accounts });
});

describe('the address of a Pro message tab', () => {
  it('names the login and the account of the tab', () => {
    expect(emailTabPath({ accountId: 'ce', clientAccountId: 'login-a', emailId: ID, mailboxId: null, title: '' }))
      .toBe(`/mail/message/${ID}?account=login-a&owner=ce`);
    expect(emailTabPath({ accountId: '', clientAccountId: 'login-b', emailId: ID, mailboxId: null, title: '' }))
      .toBe(`/mail/message/${ID}?account=login-b`);
  });

  it('names the only login for a tab that came without one', () => {
    expect(emailTabPath({ accountId: '', emailId: ID, mailboxId: null, title: '' })).toBe(`/mail/message/${ID}?account=login-a`);
  });

  it('names no login for such a tab while several logins are signed in', () => {
    useAccountStore.setState({ accounts: [{ id: 'login-a' }, { id: 'login-b' }] as never });
    expect(emailTabPath({ accountId: '', emailId: ID, mailboxId: null, title: '' })).toBe(`/mail/message/${ID}`);
    // A tab that names its login is not affected.
    expect(emailTabPath({ accountId: '', clientAccountId: 'login-b', emailId: ID, mailboxId: null, title: '' }))
      .toBe(`/mail/message/${ID}?account=login-b`);
  });
});

describe('a folder dragged from the sidebar onto the Pro shell', () => {
  it('opens a tab that names the active login for one of its own folders', () => {
    expect(droppedFolderTab({ mailboxId: 'a', name: 'Inbox', accountId: null }))
      .toEqual({ accountId: 'login-a', mailboxId: 'a', title: 'Inbox' });
  });

  it('keeps the login the sidebar named for another login\'s folder', () => {
    expect(droppedFolderTab({ mailboxId: 'a', name: 'Inbox', accountId: 'login-b' }))
      .toEqual({ accountId: 'login-b', mailboxId: 'a', title: 'Inbox' });
  });

  it('opens nothing while no login is active', () => {
    useAuthStore.setState({ activeAccountId: null } as never);
    expect(droppedFolderTab({ mailboxId: 'a', name: 'Inbox', accountId: null })).toBeNull();
  });
});

describe('the address of the Mail tab', () => {
  it('names the login, the team account and the folder of a message open from the team Inbox', () => {
    expect(mailTabPath('ce:a', row(), folders)).toBe(`/mail/message/${ID}?account=login-a&owner=ce&folder=inbox`);
  });

  it('names the login and folder of a message of another login in a list that mixes accounts', () => {
    expect(mailTabPath('__unified_inbox__', row({ sourceClientAccountId: 'login-b', sourceAccountId: 'bf' }), folders))
      .toBe(`/mail/message/${ID}?account=login-b&folder=unified-inbox`);
  });

  // The folder is what tells this address from a message permalink's (#2239).
  it('names no folder for a folder alone, which is the folder address already', () => {
    expect(mailTabPath('a', null, folders)).toBe('/mail/folder/inbox');
  });
});

describe('messages dragged onto the Pro shell', () => {
  it('open with the login and account of their row', () => {
    useEmailStore.setState({ emails: [row()] } as never);
    const source = { accountId: 'ce', clientAccountId: 'login-a', emailId: ID };
    expect(droppedEmailTabs([source], 'New')).toEqual([{ ...source, mailboxId: null, title: 'Order' }]);
  });

  it('opens the requested login and owner when both ids repeat', () => {
    const source = { accountId: 'bf', clientAccountId: 'login-b', emailId: ID };
    useEmailStore.setState({
      isUnifiedView: true, selectedMailbox: '__unified_inbox__',
      emails: [
        row({ sourceClientAccountId: 'login-a', sourceAccountId: 'bf', subject: 'Other login' }),
        row({ sourceClientAccountId: 'login-b', sourceAccountId: 'cf', subject: 'Other owner' }),
        row({ sourceClientAccountId: 'login-b', sourceAccountId: 'bf', subject: 'Dragged' }),
      ],
    } as never);
    expect(droppedEmailTabs([source], 'New')).toEqual([{ ...source, mailboxId: null, title: 'Dragged' }]);
  });

  it('keeps a personal folder row consistent with the account used by double-click', () => {
    useEmailStore.setState({ selectedMailbox: 'a', emails: [row()] } as never);
    const source = { accountId: 'cf', clientAccountId: 'login-a', emailId: ID };
    expect(droppedEmailTabs([source], 'New')).toEqual([{ ...source, accountId: '', mailboxId: null, title: 'Order' }]);
  });
});

describe('turning the Pro interface off', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('stays on the settings page the switch is on', () => {
    // The focused Settings tab writes its page into the address bar.
    window.history.replaceState(null, '', '/settings/appearance');
    expect(standardPathLeavingPro('settings', '/settings')).toBe('/settings/appearance');
  });

  it('keeps a calendar day and its query', () => {
    window.history.replaceState(null, '', '/calendar/week/2026-12-14?x=1');
    expect(standardPathLeavingPro('calendar', '/calendar')).toBe('/calendar/week/2026-12-14?x=1');
  });

  it('opens the bare surface when the address belongs to another tab or names no page', () => {
    window.history.replaceState(null, '', '/calendar/week/2026-12-14');
    expect(standardPathLeavingPro('settings', '/settings')).toBe('/settings');
    window.history.replaceState(null, '', '/settings');
    expect(standardPathLeavingPro('settings', '/settings')).toBe('/settings');
    expect(standardPathLeavingPro(undefined, '/')).toBe('/');
  });
});
