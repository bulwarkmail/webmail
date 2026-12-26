import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { FilterRule } from '@/lib/jmap/sieve-types';
import { emailHooks, removeAllPluginHooks } from '@/lib/plugin-hooks';
import { reportNewInboxMail } from '../email/delta-sync';
import { useAuthStore } from '../auth-store';
import { useEmailStore } from '../email-store';
import { useFilterStore } from '../filter-store';

// Answers that come when another login is on screen, or for a login whose
// JMAP account has the same id as another one's.

vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));

const rule = (id: string): FilterRule => ({
  id, name: id, enabled: true, matchType: 'all', stopProcessing: false,
  conditions: [{ field: 'from', comparator: 'contains', value: '@' }], actions: [{ type: 'star' }],
});

describe('a filter save that ends after an account switch', () => {
  const filters = () => useFilterStore.getState();
  const OF_B = { rules: [rule('b')], rawScript: 'script of B', activeScriptId: null, selectedAccountId: 'acc', isSaving: true };
  let finish: { resolve: () => void; reject: (error: Error) => void };
  let client: IJMAPClient & { createSieveScript: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    filters().clearState();
    client = {
      getSieveAccountId: () => 'acc',
      createSieveScript: vi.fn(() => new Promise((resolve, reject) => {
        finish = { resolve: () => resolve({ id: 'script-of-a' }), reject };
      })),
    } as never;
    useFilterStore.setState({ rules: [rule('a')], selectedAccountId: 'acc', loadedFrom: { client, accountId: 'acc' } });
  });
  afterEach(() => filters().clearState());

  async function saveAndSwitch(): Promise<{ saving: Promise<void> }> {
    const saving = filters().saveFilters(client);
    saving.catch(() => {});
    await vi.waitFor(() => expect(client.createSieveScript).toHaveBeenCalled());
    filters().clearState();
    useFilterStore.setState(OF_B);
    return { saving };
  }

  it('leaves the other account\'s rules, script and save alone', async () => {
    const { saving } = await saveAndSwitch();
    finish.resolve();
    await saving;
    expect(filters()).toMatchObject(OF_B);
  });

  it('shows none of its error there', async () => {
    const { saving } = await saveAndSwitch();
    finish.reject(new Error('refused'));
    await expect(saving).rejects.toThrow('refused');
    expect(filters()).toMatchObject({ ...OF_B, error: null });
  });

  it('takes its result as before when nobody switched', async () => {
    const saving = filters().saveFilters(client);
    await vi.waitFor(() => expect(client.createSieveScript).toHaveBeenCalled());
    finish.resolve();
    await saving;
    expect(filters()).toMatchObject({ activeScriptId: 'script-of-a', isSaving: false });
    expect(filters().rawScript).toContain('a');
  });
});

describe('filters changed on the server for a login that is not on screen', () => {
  afterEach(() => {
    useAuthStore.setState({ client: null });
    useFilterStore.getState().clearState();
  });

  it('are not read into the filters of the login that is', async () => {
    const onScreen = { getAccountId: () => 'acc' } as unknown as IJMAPClient;
    const other = { getAccountId: () => 'acc' } as unknown as IJMAPClient;
    useAuthStore.setState({ client: onScreen });
    const fetchFilters = vi.fn(async () => {});
    const original = useFilterStore.getState().fetchFilters;
    useFilterStore.setState({ isSupported: true, fetchFilters });
    const change = { '@type': 'StateChange', changed: { acc: { SieveScript: 's2' } } } as never;

    await useEmailStore.getState().handleStateChange(change, other);
    expect(fetchFilters).not.toHaveBeenCalled();
    await useEmailStore.getState().handleStateChange(change, onScreen);
    expect(fetchFilters).toHaveBeenCalledTimes(1);
    useFilterStore.setState({ fetchFilters: original });
  });
});

describe('new mail told to plugins', () => {
  const server = (url: string) => ({
    getServerUrl: () => url,
    getUsername: () => 'me',
    hasClientFeature: () => true,
    getEmailChanges: vi.fn(async (since: string) => ({ created: [`mail-since-${since}`], updated: [], destroyed: [], newState: 'now', hasMoreChanges: false })),
    getSomeEmails: vi.fn(async (ids: string[]) => ids.map((id) => ({ id, keywords: {}, mailboxIds: { in: true } }))),
  }) as unknown as IJMAPClient & { getEmailChanges: ReturnType<typeof vi.fn> };
  const state = () => ({ mailboxes: [{ id: 'in', role: 'inbox' }] }) as never;

  afterEach(() => removeAllPluginHooks('late-answers'));

  it('comes with the next check when the connection dropped before the messages were read', async () => {
    const received = vi.fn();
    emailHooks.onNewEmailReceived.register('late-answers', received);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = server('https://dropped.example');
    vi.mocked(client.getSomeEmails).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await reportNewInboxMail(client, 'c', 'push-1', 'before', state);
    expect(received).not.toHaveBeenCalled();

    await reportNewInboxMail(client, 'c', 'push-2', undefined, state);

    expect(received).toHaveBeenCalledTimes(1);
    expect(received).toHaveBeenCalledWith(expect.objectContaining({ id: 'mail-since-before' }));
  });

  it('is counted per login, also when two servers give the account the same id', async () => {
    emailHooks.onNewEmailReceived.register('late-answers', () => {});
    const first = server('https://one.example');
    const second = server('https://two.example');
    await reportNewInboxMail(first, 'c', 'one-2', 'one-1', state);
    await reportNewInboxMail(second, 'c', 'two-2', 'two-1', state);
    expect(first.getEmailChanges).toHaveBeenCalledWith('one-1', undefined, expect.anything());
    expect(second.getEmailChanges).toHaveBeenCalledWith('two-1', undefined, expect.anything());
  });
});
