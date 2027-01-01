import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clients, put, signInBoth, where, writes } from '@/lib/__tests__/helpers/two-logins';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useToastStore } from '@/stores/toast-store';
import type { FilterRule } from '@/lib/jmap/sieve-types';
import { runRuleOnFolder, type QuickRuleText } from '../quick-rule-flow';
import { resolveMailboxRuleTarget } from '../quick-rule-target';

// A rule run from the menu of `me`'s folder while a folder of `them` is open. Folders and messages
// have the same ids in both.

const initialAuth = useAuthStore.getState();
const store = () => useEmailStore.getState();
const text = { notifications: (key: string) => key, filters: (key: string) => key, menu: (key: string) => key } as unknown as QuickRuleText;
const rule = {
  id: 'r', name: 'Tidy', enabled: true, matchType: 'all', stopProcessing: false,
  conditions: [{ field: 'from', comparator: 'address_is', value: 'sam@example.org' }],
  actions: [{ type: 'mark_read' }, { type: 'move', value: 'old', mailboxId: 'old' }],
} as FilterRule;
const mine = (id: string) => store().mailboxes.find((folder) => folder.id === id)!;

beforeEach(async () => {
  signInBoth();
  for (const login of ['me', 'them'] as const) put('m', ['work'], { login, seen: false });
  useToastStore.setState({ toasts: [] });
  useEmailStore.setState({ ...useEmailStore.getInitialState(), mailboxes: await clients.me.getAllMailboxes(), accountMailboxes: { them: await clients.them.getMailboxes() } }, true);
});
afterEach(() => { vi.unstubAllGlobals(); useAuthStore.setState(initialAuth, true); });

it.each<[string, 'them' | null]>([["another login's", 'them'], ['its own', null]])('runs in the login the folder belongs to, with %s folder open', async (_whose, open) => {
  store().selectAccountMailbox(open, 'work');
  await store().fetchEmails(clients.me, 'work');
  const shown = store().emails;
  expect(shown).toHaveLength(1);

  const { target } = resolveMailboxRuleTarget(store, mine('work'))!;
  expect(target).toMatchObject({ client: clients.me, clientAccountId: 'me', shared: false });
  const listed = vi.fn(); // every list that was shown meanwhile
  const stop = useEmailStore.subscribe(({ emails }) => { listed(emails.map((email) => `${email.subject} ${!!email.keywords.$seen}`).join()); });
  await runRuleOnFolder(target, rule, 'work', 'Work', text);
  stop();

  expect(useToastStore.getState().toasts.at(-1)).toMatchObject({ type: 'success', title: 'rule_applied' });
  expect([where('m'), where('m', 'them')]).toEqual([['old'], ['work']]);
  expect(writes().every((write) => write.startsWith('me own Email/set'))).toBe(true);
  if (open) expect(new Set(listed.mock.calls.map(([list]) => list))).toEqual(new Set(['them own m false']));
  else expect(store().emails).toEqual([]);
});

it('knows the folders of the login the folder belongs to', () => {
  useEmailStore.setState(({ accountMailboxes }) => ({ accountMailboxes: { them: accountMailboxes.them.filter(({ id }) => id !== 'work') } }));
  store().selectAccountMailbox('them', 'inbox');
  expect(resolveMailboxRuleTarget(store, mine('work'))?.target.mailboxes.map(({ id }) => id)).toContain('work');
});

it('has no account for a folder the active login doesn\'t have', () => {
  store().selectAccountMailbox('them', 'work');
  expect(resolveMailboxRuleTarget(store, { ...mine('work'), id: 'elsewhere' })).toBeNull();
});

it('tells plugins of the login the folder belongs to, not of the message with the id on screen', async () => {
  store().selectAccountMailbox('them', 'work');
  await store().fetchEmails(clients.me, 'work');
  // Only theirs is an Archive.
  useEmailStore.setState(({ accountMailboxes }) => ({ accountMailboxes: { them: accountMailboxes.them.map((folder) => (folder.id === 'old' ? { ...folder, role: 'archive' } : folder)) } }));
  const [moved, archived] = [vi.fn(), vi.fn()];
  emailHooks.onAfterEmailMove.register('t', moved);
  emailHooks.onEmailArchive.register('t', archived);
  await runRuleOnFolder(resolveMailboxRuleTarget(store, mine('work'))!.target, rule, 'work', 'Work', text);
  clearAllHooks();
  expect(moved).toHaveBeenCalledWith({ emailIds: ['m'], fromMailboxId: null, toMailboxId: 'old' });
  expect(archived).not.toHaveBeenCalled();
});
