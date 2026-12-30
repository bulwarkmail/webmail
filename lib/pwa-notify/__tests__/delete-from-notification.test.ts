import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clients, put, servers, signInBoth, where } from '@/lib/__tests__/helpers/two-logins';
import { useAccountStore } from '@/stores/account-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { loginFingerprint } from '../login-fingerprint';
import { runNotificationAction } from '../page-actions';

// Delete on a notification asks nothing, so it moves the message to the Trash, also with "Delete
// permanently".

async function clickDelete(accountId = 'own') {
  const answers: string[] = [];
  await runNotificationAction({
    action: 'delete', emailId: 'a', accountId, slot: 0, at: Date.now(), login: await loginFingerprint(servers.me.url, 'me@example.org'),
  }, (status) => { answers.push(status); });
  return answers;
}

beforeEach(async () => {
  signInBoth();
  useAccountStore.setState((state) => ({ accounts: state.accounts.map((account, cookieSlot) => ({ ...account, cookieSlot, username: account.email })) as never }));
  useSettingsStore.setState({ deleteAction: 'permanent', permanentlyDeleteJunk: true } as never);
  useEmailStore.setState(useEmailStore.getInitialState(), true);
  put('a', ['inbox'], { seen: false }); put('a', ['inbox'], { login: 'them' }); put('a', ['inbox'], { account: 'team' });
  await useEmailStore.getState().fetchMailboxes(clients.me);
});
afterEach(() => { vi.unstubAllGlobals(); });

const show = async (folder: string) => { useEmailStore.getState().selectAccountMailbox(null, folder); await useEmailStore.getState().fetchEmails(clients.me, folder); };

it.each([['listed', 'inbox'], ['not listed', 'work']])('a message that is %s', async (_where, folder) => {
  await show(folder);
  expect(await clickDelete()).toEqual(['accepted', 'done']);
  expect([where('a'), where('a', 'them'), where('a', 'me', 'team')]).toEqual([['trash'], ['inbox'], ['inbox']]);
});

it('a listed message of a shared mailbox', async () => {
  await show('team:inbox');
  expect(await clickDelete('team')).toEqual(['accepted', 'done']);
  expect([where('a'), where('a', 'me', 'team')]).toEqual([['inbox'], ['trash']]);
});
