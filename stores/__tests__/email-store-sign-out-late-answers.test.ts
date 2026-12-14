import { beforeEach, describe, expect, it } from 'vitest';
import { useEmailStore } from '../email-store';
import { useAuthStore } from '../auth-store';
import { refreshMailboxesForViewingAccount } from '@/stores/email/archive';
import { invalidateUnifiedMailboxes, loadAccountMailboxes } from '@/stores/email/account-clients';
import type { Mailbox } from '@/lib/jmap/types';
import type { UnifiedAccountClient } from '@/lib/unified-mailbox';
import { makeClientDouble, type ClientDouble } from '@/lib/__tests__/helpers/client-double';

// Signing out keeps nothing of the session in the email store. An answer
// that lands after the sign-out is that session's too: it must not put the
// signed-out logins' clients, counts or folders back for the next person.

function inbox(unread: number): Mailbox {
  return {
    id: 'inbox', name: 'Inbox', role: 'inbox', sortOrder: 0, totalEmails: unread, unreadEmails: unread, totalThreads: unread, unreadThreads: unread,
    myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true },
    isSubscribed: true, isShared: false,
  } as Mailbox;
}

let a: ClientDouble;
let c: ClientDouble;

beforeEach(() => {
  a = makeClientDouble({ getMailboxes: async () => [inbox(3)] });
  c = makeClientDouble({ getMailboxes: async () => [inbox(5)] });
  useAuthStore.setState({
    isAuthenticated: true, activeAccountId: 'login-a', client: a,
    getClientForAccount: (id: string) => (id === 'login-a' ? a : id === 'login-c' ? c : undefined),
  } as never);
  useEmailStore.setState({ viewingAccountId: null, accountMailboxes: {}, accountSharedMailboxes: {}, unifiedScope: [], mailboxes: [inbox(3)] });
});

function signOut() {
  useAuthStore.setState({ isAuthenticated: false, activeAccountId: null, client: null, getClientForAccount: () => undefined } as never);
}

describe('answers that land after a sign-out', () => {
  it('leave the unified scope and its badges empty', () => {
    const scope: UnifiedAccountClient[] = [{
      accountId: 'login-a', accountLabel: 'a', clientAccountId: 'login-a', jmapAccountId: 'me',
      isShared: false, client: a, mailboxes: [inbox(3)],
    }];
    signOut();
    useEmailStore.getState().refreshUnifiedCounts(scope);
    useEmailStore.getState().refreshCrossCounts(scope);
    const state = useEmailStore.getState();
    expect({ scope: state.unifiedScope, unread: state.crossUnreadCount }).toEqual({ scope: [], unread: 0 });
  });

  it("leave a browsed login's folder list out", async () => {
    let answer!: (folders: Mailbox[]) => void;
    c.getMailboxes.mockImplementation(() => new Promise<Mailbox[]>((resolve) => { answer = resolve; }));
    useEmailStore.setState({ viewingAccountId: 'login-c' });
    const done = refreshMailboxesForViewingAccount(a);
    signOut();
    answer([inbox(5)]);
    await done;
    expect(useEmailStore.getState().accountMailboxes).toEqual({});
  });
});

/** Login C's folder list held until `answer` is called, as getMailboxes and getAllMailboxes. */
function holdFoldersOfC(): () => void {
  let answer!: () => void;
  const held = new Promise<Mailbox[]>((resolve) => { answer = () => resolve([inbox(5)]); });
  c.getMailboxes.mockImplementation(() => held);
  c.getAllMailboxes.mockImplementation(() => held);
  return answer;
}

/** Login C becomes the active login; A stays signed in. */
function switchToC() {
  useAuthStore.setState({ activeAccountId: 'login-c', client: c } as never);
}

const loads: [string, () => Promise<unknown>][] = [
  ['loadAccountMailboxes', () => loadAccountMailboxes(c, 'login-c')],
  ['loadAccountMailboxes with the shared folders', () => loadAccountMailboxes(c, 'login-c', { withShared: true })],
  ['fetchAccountMailboxes', () => useEmailStore.getState().fetchAccountMailboxes(c, 'login-c')],
];

describe.each(loads)("a login's folder list read by %s", (_name, load) => {
  beforeEach(() => invalidateUnifiedMailboxes());

  it('is left out when the answer lands after a sign-out', async () => {
    const answer = holdFoldersOfC();
    const done = load();
    signOut();
    answer();
    await done;
    const state = useEmailStore.getState();
    expect({ own: state.accountMailboxes, shared: state.accountSharedMailboxes }).toEqual({ own: {}, shared: {} });
  });

  it('is written when the answer lands after an account switch', async () => {
    const answer = holdFoldersOfC();
    const done = load();
    switchToC();
    answer();
    await done;
    expect(useEmailStore.getState().accountMailboxes['login-c']?.map((m) => m.unreadEmails)).toEqual([5]);
  });
});
