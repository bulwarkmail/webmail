// onMailAccountsChange: plugins hear when the list user.getMailAccounts
// answers changes, instead of asking again on timers. It changes when another
// login becomes the active one, and when the server confirms which accounts
// are team (group) mailboxes (account-kind.ts), which can come a while after
// sign-in. Watched only while a plugin has the hook.

import { useAuthStore } from '@/stores/auth-store';
import { authHooks } from '../plugin-hooks';
import { useConfirmedGroups } from './account-kind';
import { doUserGetMailAccounts } from './host-api-account';

let watching = false;
let last = '';
let pending: Promise<void> | null = null;

/** Look at the list now and tell the plugins when it differs from the last one they heard. */
export function checkMailAccounts(): Promise<void> {
  if (authHooks.onMailAccountsChange.size === 0 || !useAuthStore.getState().client) return Promise.resolve();
  pending ??= (async () => {
    const { client } = useAuthStore.getState();
    try {
      const accounts = await doUserGetMailAccounts();
      if (useAuthStore.getState().client !== client) return;
      const key = JSON.stringify(accounts.map((a) => [a.accountId, a.kind, a.name, a.isReadOnly]));
      if (key === last) return;
      const first = last === '';
      last = key;
      // The first look is the list the plugin can read itself at start.
      if (!first) await authHooks.onMailAccountsChange.emit(accounts);
    } catch {
      // No session: nothing to tell.
    } finally {
      pending = null;
      // Another login became the active one meanwhile: that list counts now.
      if (useAuthStore.getState().client !== client) await checkMailAccounts();
    }
  })();
  return pending;
}

/** Start watching, once a plugin registers the hook. */
export function watchMailAccounts(): void {
  if (watching) return;
  watching = true;
  useConfirmedGroups.subscribe(() => { void checkMailAccounts(); });
  useAuthStore.subscribe((state, prev) => {
    if (state.client !== prev.client) void checkMailAccounts();
  });
  void checkMailAccounts();
}

/** For tests. */
export function resetMailAccountsWatch(): void {
  last = '';
  pending = null;
}
