import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore as store } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { bumpStoreEpoch } from '@/lib/store-epoch';
import { freshStores } from './helpers/fresh-stores';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Email, Mailbox } from '@/lib/jmap/types';

// A list the server answered before a change must not replace the one it
// answered after it, whichever of the two arrives last.

const folder = (id: string, role: string) => ({ id, name: id, role, totalEmails: 3, unreadEmails: 0, sortOrder: 0, myRights: {} }) as unknown as Mailbox;
const team = { ...folder('team:inbox', 'inbox'), originalId: 'inbox', isShared: true, accountId: 'team' } as Mailbox;
const mail = (id: string, day: string, box = 'inbox') =>
  ({ id, threadId: `t-${id}`, mailboxIds: { [box]: true }, keywords: {}, receivedAt: `2026-12-${day}T10:00:00Z`, from: [], to: [], subject: id }) as unknown as Email;

const before = { emails: [mail('old', '01')], total: 1, hasMore: false, state: 'before' };
const after = { emails: [mail('new', '26'), mail('old', '01')], total: 2, hasMore: false, state: 'after' };
type Page = typeof before;

const push = (state: string, account = 'acc') => ({ '@type': 'StateChange', changed: { [account]: { Email: state } } }) as never;
const shown = () => ({ rows: store.getState().emails.map((e) => e.id), state: store.getState().emailListSync?.state });
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

let answers: Array<(page: Page) => void>;
let client: IJMAPClient;
const getEmailChanges = vi.fn();

beforeEach(() => {
  freshStores();
  answers = [];
  getEmailChanges.mockReset().mockResolvedValue(null);
  client = makeClientDouble({
    getAccountId: () => 'acc',
    getEmails: vi.fn(() => new Promise((resolve) => { answers.push(resolve as never); })),
    getEmailChanges,
    getTagCounts: vi.fn(async () => ({})),
    hasClientFeature: () => true,
  } as never);
  useAuthStore.setState({ client, activeAccountId: 'login' } as never);
  store.setState({ mailboxes: [folder('inbox', 'inbox'), folder('archive', 'archive'), team], selectedMailbox: 'inbox', emails: [], emailListSync: null });
});

describe('a change pushed while the first list is on its way', () => {
  it('is on the list once an older answer has come', async () => {
    const loading = store.getState().fetchEmails(client, 'inbox');
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const following = store.getState().handleStateChange(push('after'), client);
    await settle();
    // Whichever is answered first: a second question may be out by now.
    answers[1]?.(after);
    await settle();
    answers[0](before);
    await vi.waitFor(() => expect(answers.length).toBeGreaterThan(1));
    answers[1](after);
    await Promise.all([loading, following]);
    expect(shown()).toEqual({ rows: ['new', 'old'], state: 'after' });
  });

  it('asks nothing more when the first list has it already', async () => {
    const loading = store.getState().fetchEmails(client, 'inbox');
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const following = store.getState().handleStateChange(push('after'), client);
    await settle();
    answers[0](after);
    await settle();
    answers[1]?.(after);
    await Promise.all([loading, following]);
    expect(answers).toHaveLength(1);
    expect(getEmailChanges).not.toHaveBeenCalled();
  });

  it('asks once more however many changes came in the meantime', async () => {
    const loading = store.getState().fetchEmails(client, 'inbox');
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const refreshing = [1, 2, 3, 4].map(() => store.getState().refreshCurrentMailbox(client));
    await settle();
    answers[0](before);
    for (let asked = 1; asked < 5; asked++) {
      await settle();
      answers[asked]?.(after);
    }
    await Promise.all([loading, ...refreshing]);
    expect(answers).toHaveLength(2);
  });

  it('reaches a shared folder, whose account only its list names', async () => {
    store.setState({ selectedMailbox: 'team:inbox' });
    const loading = store.getState().fetchEmails(client, 'team:inbox');
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const following = store.getState().handleStateChange(push('after', 'team'), client);
    await settle();
    answers[0](before);
    await settle();
    answers[1]?.(after);
    await Promise.all([loading, following]);
    expect(shown()).toEqual({ rows: ['new', 'old'], state: 'after' });
  });
});

it('keeps a pushed change when a refresh asked before it is answered after it', async () => {
  store.setState({ emails: before.emails, totalEmails: 1, emailListSync: { state: 'before', accountId: 'acc', mailboxId: 'inbox' } });
  const gone = { created: [], updated: [], destroyed: ['old'], newState: 'after', hasMoreChanges: false };
  getEmailChanges.mockResolvedValue(gone);
  const refreshing = store.getState().refreshCurrentMailbox(client);
  await vi.waitFor(() => expect(answers).toHaveLength(1));
  const following = store.getState().handleStateChange(push('after'), client);
  await settle();
  answers[0](before);
  await Promise.all([refreshing, following]);
  expect(shown()).toEqual({ rows: [], state: 'after' });
});

it('does not wait for a page of the account that was left', async () => {
  void store.getState().fetchEmails(client, 'inbox');
  await vi.waitFor(() => expect(answers).toHaveLength(1));
  bumpStoreEpoch();
  void store.getState().handleStateChange(push('after'), client);
  await vi.waitFor(() => expect(answers).toHaveLength(2));
});

it('does not hold back the folder opened next while the one before is still not answered', async () => {
  void store.getState().fetchEmails(client, 'inbox');
  await vi.waitFor(() => expect(answers).toHaveLength(1));
  const waiting = store.getState().refreshCurrentMailbox(client);
  store.setState({ selectedMailbox: 'archive' });
  const loading = store.getState().fetchEmails(client, 'archive');
  await vi.waitFor(() => expect(answers).toHaveLength(2));
  answers[1]({ ...before, emails: [mail('kept', '02', 'archive')] });
  await loading;
  await vi.waitFor(() => expect(answers).toHaveLength(3));
  answers[2]({ ...after, emails: [mail('kept', '02', 'archive')], total: 1 });
  await waiting;
  expect(shown()).toEqual({ rows: ['kept'], state: 'after' });
});
