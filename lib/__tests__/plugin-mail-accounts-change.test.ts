/**
 * onMailAccountsChange: a plugin hears when the server confirms which
 * accounts are team mailboxes, instead of reading the accounts on timers
 * (team-inbox did at 3 s and 15 s).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authHooks } from '../plugin-hooks';
import { useAuthStore } from '@/stores/auth-store';
import { useConfirmedGroups } from '../plugin-sandbox/account-kind';

const accounts = vi.hoisted(() => ({
  list: [] as Array<{ accountId: string; kind: string; name: string; isReadOnly: boolean; isOpen: boolean }>,
  wait: null as Promise<void> | null,
}));
vi.mock('../plugin-sandbox/host-api-account', () => ({
  doUserGetMailAccounts: async () => {
    const { list, wait } = accounts;
    await wait;
    return list;
  },
}));

import { checkMailAccounts, resetMailAccountsWatch, watchMailAccounts } from '../plugin-sandbox/mail-accounts-events';

const own = { accountId: 'a', kind: 'personal', name: 'me', isReadOnly: false, isOpen: true };

beforeEach(() => {
  resetMailAccountsWatch();
  accounts.wait = null;
  accounts.list = [own, { accountId: 'g', kind: 'shared', name: 'Team', isReadOnly: false, isOpen: false }];
  useAuthStore.setState({ client: {} as never });
});
afterEach(() => {
  authHooks.onMailAccountsChange.removePlugin('team');
  useAuthStore.setState({ client: null });
});

describe('onMailAccountsChange', () => {
  it('fires when the server names a team mailbox, not for the list the plugin saw at start', async () => {
    const handler = vi.fn();
    authHooks.onMailAccountsChange.register('team', handler);
    watchMailAccounts();
    await checkMailAccounts();
    expect(handler).not.toHaveBeenCalled();

    accounts.list = [own, { accountId: 'g', kind: 'group', name: 'Team', isReadOnly: false, isOpen: false }];
    useConfirmedGroups.setState((s) => ({ revision: s.revision + 1 }));
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    expect(handler.mock.calls[0][0]).toEqual(accounts.list);

    // The same list again: quiet.
    useConfirmedGroups.setState((s) => ({ revision: s.revision + 1 }));
    await checkMailAccounts();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('fires for another login that became active while the first one was still being looked at', async () => {
    const handler = vi.fn();
    authHooks.onMailAccountsChange.register('team', handler);
    watchMailAccounts();
    await checkMailAccounts();

    let answer!: () => void;
    accounts.wait = new Promise<void>((resolve) => { answer = resolve; });
    const looking = checkMailAccounts();
    accounts.list = [{ ...own, accountId: 'b' }];
    useAuthStore.setState({ client: {} as never });
    answer();
    await looking;
    expect(handler.mock.calls).toEqual([[accounts.list]]);
  });
});
