import { describe, it, expect, beforeEach } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useAccountStore } from '@/stores/account-store';
import { useIdentityStore } from '@/stores/identity-store';
import { getOwnAddresses, getRuleAccountAddresses, knownListId, knownSpamBypass, loadListIds, resolveMailboxRuleTarget, resolveQuickRuleTarget, resolveUnifiedRuleTargets, sourceMailboxOf, type QuickRuleTarget } from '../quick-rule-target';

const client = {
  getAccountId: () => 'd',
  getSieveAccountId: () => 'd',
  supportsSieve: () => true,
  getSieveAccounts: () => [{ id: 'd', name: 'usera', isPrimary: true }, { id: 'c', name: 'Group', isPrimary: false }],
};

// usera's own folders plus the Inbox of the group account `c` they belong to.
// Stalwart numbers each account's folders from `a`, so the group's Inbox has
// the same bare id as usera's; the store namespaces it as `c:a`.
const mailboxes = [
  { id: 'a', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
  { id: 'h', name: 'Projects', role: null, parentId: null, myRights: { mayAddItems: true } },
  { id: 'c:a', originalId: 'a', name: 'Inbox', role: 'inbox', parentId: null, isShared: true, accountId: 'c', myRights: { mayAddItems: true } },
] as unknown as Mailbox[];

function email(mailboxIds: Record<string, boolean>, stamps: Partial<Email> = {}): Email {
  return { id: 'e1', mailboxIds, from: [{ email: 'userb@example.org', name: '' }], keywords: {}, ...stamps } as unknown as Email;
}

describe('resolveQuickRuleTarget', () => {
  beforeEach(() => {
    useAuthStore.setState({
      client, activeAccountId: 'login-a',
      getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined),
    } as never);
    useEmailStore.setState({ mailboxes, selectedMailbox: 'a', viewingAccountId: null, accountMailboxes: {} } as never);
  });

  it('treats a message in the own Inbox as own, although a group Inbox has the same bare id', () => {
    const target = resolveQuickRuleTarget(useEmailStore.getState, email({ a: true }));
    expect(target).toMatchObject({ shared: false, accountId: 'd', sieveAccountId: 'd', supportsSieve: true, clientAccountId: 'login-a' });
    expect(target!.mailboxes.map((m) => m.id)).toEqual(['a', 'h']);
  });

  it('writes a rule for a message in the group Inbox to the group\'s own script', () => {
    useEmailStore.setState({ selectedMailbox: 'c:a' } as never);
    const target = resolveQuickRuleTarget(useEmailStore.getState, email({ 'c:a': true }))!;
    expect(target).toMatchObject({ shared: true, accountId: 'c', sieveAccountId: 'c', supportsSieve: true });
    expect(target.mailboxes.map((m) => m.id)).toEqual(['a']);
    expect(sourceMailboxOf(useEmailStore.getState, email({ 'c:a': true }), target)?.id).toBe('a');
  });

  it('treats a stamped message of another account as shared', () => {
    expect(resolveQuickRuleTarget(useEmailStore.getState, email({ 'c:a': true }, { sourceAccountId: 'c', sourceClientAccountId: 'login-a' }))?.shared).toBe(true);
  });

  it('offers no target for a message of a login that is gone', () => {
    expect(resolveQuickRuleTarget(useEmailStore.getState, email({ a: true }, { sourceAccountId: 'd', sourceClientAccountId: 'login-b' }))).toBeNull();
  });

  it('finds the folder the message is in', () => {
    const target = resolveQuickRuleTarget(useEmailStore.getState, email({ h: true }))!;
    expect(sourceMailboxOf(useEmailStore.getState, email({ h: true }), target)?.id).toBe('h');
    expect(sourceMailboxOf(useEmailStore.getState, email({ 'c:a': true }), target)).toBeUndefined();
  });
});

describe('rules on a folder', () => {
  beforeEach(() => {
    useAuthStore.setState({ client, activeAccountId: 'login-a' } as never);
    useEmailStore.setState({ mailboxes, selectedMailbox: 'a', viewingAccountId: null, accountMailboxes: {} } as never);
  });

  it('runs a group folder\'s rules from the group\'s own script, under its server ids', () => {
    const resolved = resolveMailboxRuleTarget(useEmailStore.getState, mailboxes[2])!;
    expect(resolved.target).toMatchObject({ shared: true, accountId: 'c', sieveAccountId: 'c', supportsSieve: true });
    expect(resolved.mailbox.id).toBe('a');
    expect(resolved.target.mailboxes.map((m) => m.id)).toEqual(['a']);
  });

  it('offers no rules for a group whose script the login cannot reach', () => {
    useAuthStore.setState({ client: { ...client, getSieveAccounts: () => [{ id: 'd', name: 'usera', isPrimary: true }] } } as never);
    expect(resolveMailboxRuleTarget(useEmailStore.getState, mailboxes[2])?.target.supportsSieve).toBe(false);
  });

  it('gives a unified row one folder per account in its scope', () => {
    const scope = [
      { accountId: 'login-a', accountLabel: 'usera', client, mailboxes, clientAccountId: 'login-a', jmapAccountId: 'd' },
      { accountId: 'c', accountLabel: 'Group', client, mailboxes, clientAccountId: 'login-a', jmapAccountId: 'c', isShared: true },
    ];
    const targets = resolveUnifiedRuleTargets(useEmailStore.getState, 'inbox', scope as never);
    expect(targets.map((t) => [t.label, t.target.sieveAccountId, t.mailbox.id])).toEqual([['usera', 'd', 'a'], ['Group', 'c', 'a']]);
  });
});

describe('List-Id of list rows', () => {
  it('uses the raw header when the server answers the text form with null', async () => {
    const getEmailFields = async (ids: string[]) => ids.map((id) => ({
      id,
      'header:List-Id:asText': null,
      'header:List-Id': id === 'list' ? ' Rules live list <rules-live.example.org>' : null,
    }));
    const target = { key: 'k-list', accountId: 'd', client: { getEmailFields } } as unknown as QuickRuleTarget;
    const rows = [email({ a: true }, { id: 'list' } as Partial<Email>), email({ a: true }, { id: 'plain' } as Partial<Email>)];
    expect(rows.map((e) => knownListId(target, e))).toEqual([undefined, undefined]);
    await loadListIds(target, rows);
    expect(rows.map((e) => knownListId(target, e))).toEqual(['rules-live.example.org', null]);
  });

  it('reads it from the headers an opened message carries, whatever their case', () => {
    const target = { key: 'k-open' } as unknown as QuickRuleTarget;
    const opened = email({ a: true }, { headers: { 'List-ID': ' News <news.example.org>', Subject: 'x' } } as Partial<Email>);
    expect(knownListId(target, opened)).toBe('news.example.org');
    const withoutList = email({ a: true }, { headers: { Subject: 'x' } } as Partial<Email>);
    expect(knownListId(target, withoutList)).toBeNull();
  });

  it('reads X-Spam-Status bypass reasons from opened messages and list-row fetches (#2076)', async () => {
    const getEmailFields = async (ids: string[]) => ids.map((id) => ({
      id,
      'header:List-Id:asText': null,
      'header:List-Id': null,
      // The relay's own verdict stands below the server's.
      'header:X-Spam-Status:all': id === 'bypassed' ? [' No, reason=card-exists', ' No, score=-0.1'] : [' No, score=-0.5'],
    }));
    const target = { key: 'k-spam-bypass', accountId: 'd', client: { getEmailFields } } as unknown as QuickRuleTarget;
    const rows = [
      email({ a: true }, { id: 'bypassed' } as Partial<Email>),
      email({ a: true }, { id: 'clean' } as Partial<Email>),
    ];
    expect(rows.map((e) => knownSpamBypass(target, e))).toEqual([undefined, undefined]);
    await loadListIds(target, rows);
    expect(rows.map((e) => knownSpamBypass(target, e))).toEqual([true, false]);

    const openedTrusted = email({ a: true }, {
      id: 'open-trusted',
      headers: { 'x-spam-status': 'No, reason=trusted-reply', Subject: 'Re: hi' },
    } as Partial<Email>);
    expect(knownSpamBypass(target, openedTrusted)).toBe(true);
  });
});

// mail-p3-9: with a second account signed in (a colleague's mailbox, or a
// second one of the user's), its mail counted as the user's own, so "Create
// rule…" started with no sender and the "Always move…" lines were missing.
describe('the addresses of the account a rule goes into', () => {
  beforeEach(() => {
    useAuthStore.setState({ activeAccountId: 'login-a', identities: [{ email: 'Alice@example.org' }] } as never);
    useIdentityStore.setState({ identities: [{ email: 'sales@example.org' }] } as never);
    useAccountStore.setState({
      accounts: [
        { id: 'login-a', email: 'alice@example.org', username: 'alice@example.org' },
        { id: 'login-b', email: 'bob@example.org', username: 'bob' },
      ],
    } as never);
  });

  it('leave out the other signed-in accounts', () => {
    const { own, main } = getRuleAccountAddresses({ clientAccountId: 'login-a' });
    expect([...own].sort()).toEqual(['alice@example.org', 'sales@example.org']);
    expect([...main]).toEqual(['alice@example.org']);
    // Every signed-in account still counts for things that aren't rules.
    expect(getOwnAddresses().has('bob@example.org')).toBe(true);
  });

  it('are those of the message account when it is not the active one', () => {
    const { own, main } = getRuleAccountAddresses({ clientAccountId: 'login-b' });
    expect([...own]).toEqual(['bob@example.org']);
    expect([...main]).toEqual(['bob@example.org']);
  });
});
