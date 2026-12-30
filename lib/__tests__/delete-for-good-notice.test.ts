import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTranslator } from 'use-intl/core';
import { clients, put, servers, signInBoth } from '@/lib/__tests__/helpers/two-logins';
import { deleteForGood } from '@/lib/email-action-toast';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { emailKeyFor } from '@/lib/thread-utils';
import messages from '@/locales/en/common.json';
import { deleteRequest, useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useToastStore } from '@/stores/toast-store';

// The notice after a delete for good says how many went and how many stayed.

const t = createTranslator({ locale: 'en', messages: messages as never }) as never;
const notices = () => useToastStore.getState().toasts.map(({ type, title, message }) => [type, title, message]);
const ids = ['a', 'b', 'c'];
async function run(count: number, change: () => void = () => {}) {
  const rows = useEmailStore.getState().emails.slice(0, count);
  useEmailStore.setState({ selectedEmailKeys: new Set(rows.map(emailKeyFor)) });
  const asked = deleteRequest(clients.me);
  change();
  await deleteForGood(clients.me, asked, t, 'All of them went');
}

beforeEach(async () => {
  signInBoth();
  clearAllHooks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useSettingsStore.setState({ deleteAction: 'trash' } as never);
  useToastStore.setState({ toasts: [] });
  useEmailStore.setState(useEmailStore.getInitialState(), true);
  for (const id of ids) put(id, ['trash']);
  await useEmailStore.getState().fetchMailboxes(clients.me);
  useEmailStore.setState({ selectedMailbox: 'trash' });
  await useEmailStore.getState().fetchEmails(clients.me, 'trash');
});
afterEach(() => { clearAllHooks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const refuses = () => { servers.me.instead = (method, args) => (method === 'Email/set' && args.destroy ? () => ({ destroyed: ['a'], notDestroyed: { b: { type: 'forbidden', description: 'Not yours' }, c: { type: 'forbidden', description: 'Not yours' } } }) : undefined); };

it.each([
  ['all went', 3, () => {}, ['success', 'All of them went', undefined]],
  ['some stayed', 3, () => put('c', ['inbox']), ['success', '2 emails deleted', '1 message could not be deleted']],
  ['all stayed', 3, () => ids.forEach((id) => put(id, ['inbox'])), ['info', '3 messages could not be deleted', undefined]],
  ['the only one stayed', 1, () => put('a', ['inbox']), ['info', 'This message was moved to another folder.', undefined]],
  ['one was gone', 3, () => { delete servers.me.mail.own.a; }, ['success', '2 emails deleted', undefined]],
  ['all were gone', 3, () => { servers.me.mail.own = {}; }, ['info', 'This message is no longer available.', undefined]],
  ['the server refused some', 3, refuses, ['error', '2 messages could not be deleted', expect.stringContaining('1 email deleted. ')]],
  ['the server is away', 3, () => { servers.me.isDown = true; }, ['error', 'Failed to delete email', expect.any(String)]],
])('when %s', async (_what, count, change, notice) => {
  await run(count, change);
  expect(notices()).toEqual([notice]);

});

it('when a plugin stopped it: nothing, the plugin says why', async () => {
  emailHooks.onBeforeEmailDelete.register('test', async () => false);
  await run(3);
  expect(notices()).toEqual([]);
});
