import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContactCard } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { PartialAccountsError } from '@/lib/jmap/partial-accounts';
import {
  activeDismissedPairs,
  duplicatePairKey,
  markPairsNotDuplicate,
  mergeStoredDismissedDuplicates,
  pruneStaleDismissedPairs,
  sharedOwnerTag,
  unmarkPairsNotDuplicate,
} from '@/lib/contacts/not-duplicates';
import { mergeStoredSettingStamps } from '@/lib/settings-sync-stamps';
import { planSettingsSync, readRemoteSettings, valueKey } from '@/lib/settings-metadata-sync';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', () => ({ apiFetch }));

import { useAccountStore } from '../account-store';
import { useSettingsStore } from '../settings-store';
import { completeContactOwners, useContactStore } from '../contact-store';

const SERVER = 'https://mail.example.org';
const LOGIN_A = 'alice@example.org@mail.example.org';
const LOGIN_B = 'bob@example.org@mail.example.org';

const card = (id: string, uid: string, extra: Partial<ContactCard> = {}): ContactCard => ({
  id,
  uid,
  addressBookIds: { b1: true },
  ...extra,
});

const p1 = duplicatePairKey(card('1', 'u-1'), card('2', 'u-2'))!;
const p2 = duplicatePairKey(card('3', 'u-3'), card('4', 'u-4'))!;
const p3 = duplicatePairKey(card('5', 'u-5'), card('6', 'u-6'))!;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('dismissed contact duplicates in settings sync and multi-login', () => {
  let serverStore: Record<string, Record<string, unknown> | null>;

  beforeEach(() => {
    localStorage.clear();
    serverStore = { 'alice@example.org': null, 'bob@example.org': null };
    useSettingsStore.getState().disableSync();
    useSettingsStore.setState({ dismissedContactDuplicates: {} });
    useAccountStore.setState({
      accounts: [
        { id: LOGIN_A, username: 'alice@example.org', serverUrl: SERVER },
        { id: LOGIN_B, username: 'bob@example.org', serverUrl: SERVER },
      ] as never,
      activeAccountId: LOGIN_A,
    });

    apiFetch.mockReset();
    apiFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const { username, settings } = JSON.parse(init.body as string) as {
          username: string;
          settings: Record<string, unknown>;
        };
        const stored = serverStore[username] ?? null;
        serverStore[username] = mergeStoredDismissedDuplicates(
          stored,
          mergeStoredSettingStamps(stored, settings),
        );
        return json({ ok: true });
      }
      const username = (init?.headers as Record<string, string>)['x-settings-username'];
      return json({ settings: structuredClone(serverStore[username] ?? null) });
    });
  });

  afterEach(() => {
    useSettingsStore.getState().disableSync();
  });

  it('merges different pairs marked concurrently by two browsers through /api/settings', async () => {
    const now = Date.now();
    // Browser 1 already pushed p1.
    serverStore['alice@example.org'] = {
      dismissedContactDuplicates: { [LOGIN_A]: markPairsNotDuplicate({}, [p1], now - 500) },
    };

    // Browser 2 marked p2 locally before syncing.
    useSettingsStore.getState().enableSync('alice@example.org', SERVER);
    useSettingsStore.getState().updateSetting(
      'dismissedContactDuplicates',
      { [LOGIN_A]: markPairsNotDuplicate({}, [p2], now) },
      { internal: true },
    );
    await useSettingsStore.getState().flushSync();

    // Server has BOTH p1 and p2.
    const onServer = (serverStore['alice@example.org']!.dismissedContactDuplicates as Record<string, Record<string, number>>)[LOGIN_A];
    expect([...activeDismissedPairs(onServer)].sort()).toEqual([p1, p2].sort());

    // Browser 2 reloads from server and gets both too.
    await useSettingsStore.getState().loadFromServer('alice@example.org', SERVER);
    expect([...activeDismissedPairs(useSettingsStore.getState().dismissedContactDuplicates[LOGIN_A])].sort()).toEqual(
      [p1, p2].sort(),
    );
  });

  it('propagates Undo tombstones without resurrecting the pair from a stale browser', async () => {
    const now = Date.now();
    const initial = markPairsNotDuplicate({}, [p1, p2], now - 1000);
    serverStore['alice@example.org'] = {
      dismissedContactDuplicates: { [LOGIN_A]: initial },
    };

    // Browser 1 undoes p1.
    const undone = unmarkPairsNotDuplicate(initial, [p1], now);
    useSettingsStore.getState().enableSync('alice@example.org', SERVER);
    useSettingsStore.getState().updateSetting(
      'dismissedContactDuplicates',
      { [LOGIN_A]: undone },
      { internal: true },
    );
    await useSettingsStore.getState().flushSync();

    // Stale Browser 2 pushes the old { p1, p2 } plus a new p3.
    const staleWithP3 = markPairsNotDuplicate(initial, [p3], now + 50);
    await apiFetch('/api/settings', {
      method: 'POST',
      body: JSON.stringify({
        username: 'alice@example.org',
        serverUrl: SERVER,
        settings: { dismissedContactDuplicates: { [LOGIN_A]: staleWithP3 } },
      }),
    });

    const onServer = (serverStore['alice@example.org']!.dismissedContactDuplicates as Record<string, Record<string, number>>)[LOGIN_A];
    expect([...activeDismissedPairs(onServer)].sort()).toEqual([p2, p3].sort());
  });

  it('keeps two logins completely isolated and clears pairs on sign-out', async () => {
    const now = Date.now();
    useSettingsStore.setState({
      dismissedContactDuplicates: {
        [LOGIN_A]: markPairsNotDuplicate({}, [p1], now),
        [LOGIN_B]: markPairsNotDuplicate({}, [p2], now),
      },
    });

    // Exporting for sync under Login A only sends Login A's pairs.
    useSettingsStore.getState().enableSync('alice@example.org', SERVER);
    const forSync = JSON.parse(useSettingsStore.getState().exportSettings({ forSync: true }));
    expect(Object.keys(forSync.dismissedContactDuplicates)).toEqual([LOGIN_A]);
    expect(forSync.dismissedContactDuplicates[LOGIN_B]).toBeUndefined();

    // Backup & import file includes the pairs and restores them cleanly.
    const backup = useSettingsStore.getState().exportSettings();
    useSettingsStore.setState({ dismissedContactDuplicates: {} });
    expect(useSettingsStore.getState().importSettings(backup)).toBe(true);
    expect([...activeDismissedPairs(useSettingsStore.getState().dismissedContactDuplicates[LOGIN_A])]).toEqual([p1]);
    expect([...activeDismissedPairs(useSettingsStore.getState().dismissedContactDuplicates[LOGIN_B])]).toEqual([p2]);

    // Signing out removes all pairs from the browser.
    useAccountStore.setState({ accounts: [] as never, activeAccountId: null });
    useSettingsStore.getState().disableSync();
    useSettingsStore.getState().forgetSyncedSettings();
    expect(useSettingsStore.getState().dismissedContactDuplicates).toEqual({});
  });

  it('merges pairs per item in planSettingsSync for Stalwart private Inbox metadata', () => {
    const now = Date.now();
    const localPairs = markPairsNotDuplicate({}, [p2], now + 10);
    const remotePairs = markPairsNotDuplicate({}, [p1], now);
    const remote = readRemoteSettings({
      [valueKey('dismissedContactDuplicates')]: {
        k: 'dismissedContactDuplicates',
        v: remotePairs,
        at: now,
      },
    });
    const plan = planSettingsSync([
      {
        name: 'dismissedContactDuplicates',
        value: localPairs,
        defaultValue: {},
        at: now + 10,
        reset: false,
        chosen: true,
        locked: false,
        accept: (v) => v,
        merge: (l, r) => ({ ...(l as Record<string, number>), ...(r as Record<string, number>) }),
      },
    ], remote);

    expect(Object.keys(plan.take.dismissedContactDuplicates as Record<string, number>).sort()).toEqual([p1, p2].sort());
    expect(plan.push).toHaveLength(1);
    expect(plan.push[0].ownEntry).toBe(true);
    expect(Object.keys(plan.push[0].value as Record<string, number>).sort()).toEqual([p1, p2].sort());
  });
});

describe('completeContactOwners guards stale-pair cleanup on failed or partial loads', () => {
  const a = card('c1', 'u-1');
  const b = card('c2', 'u-2');
  const sa = card('shared-1:c1', 'u-s1', { isShared: true, accountId: 'shared-1' });
  const sb = card('shared-1:c2', 'u-s2', { isShared: true, accountId: 'shared-1' });

  it('refuses to prune shared pairs after a PartialAccountsError, then prunes after a complete load', async () => {
    const ownPair = duplicatePairKey(a, b)!;
    const sharedPair = duplicatePairKey(sa, sb)!;
    const current = markPairsNotDuplicate({}, [ownPair, sharedPair], Date.now());

    // Simulate a partial load: own account loaded (only `a`), shared-1 failed.
    const partialClient = {
      getAllContacts: vi.fn().mockRejectedValueOnce(
        new PartialAccountsError([a], ['shared-1'], 'primary-1', new Error('timeout')),
      ).mockResolvedValueOnce([a, sa]),
    } as unknown as IJMAPClient;

    useContactStore.setState({ contacts: [], addressBooks: [], supportsSync: true, contactsLoaded: false, accountClients: null });
    await useContactStore.getState().fetchContacts(partialClient, { changed: true });

    const partialOwners = completeContactOwners(partialClient);
    expect(partialOwners.allComplete).toBe(false);
    if (!partialOwners.allComplete) {
      expect(partialOwners.ownerTags.has('')).toBe(true);
      expect(partialOwners.ownerTags.has(sharedOwnerTag('shared-1'))).toBe(false);
    }

    // Shared pair survives the partial load; own stale pair (b gone) is pruned.
    const afterPartial = pruneStaleDismissedPairs(current, useContactStore.getState().contacts, partialOwners)!;
    expect([...activeDismissedPairs(afterPartial)]).toEqual([sharedPair]);

    // Simulate a total failure: nothing at all is pruned.
    const failingClient = {
      getAllContacts: vi.fn().mockRejectedValueOnce(new Error('network down')),
    } as unknown as IJMAPClient;
    await useContactStore.getState().fetchContacts(failingClient, { changed: true });
    const failedOwners = completeContactOwners(failingClient);
    expect(pruneStaleDismissedPairs(current, [], failedOwners)).toBeNull();

    // After a complete load where sb is gone, sharedPair is pruned too.
    await useContactStore.getState().fetchContacts(partialClient, { changed: true });
    const fullOwners = completeContactOwners(partialClient);
    expect(fullOwners.allComplete).toBe(true);
    const afterFull = pruneStaleDismissedPairs(afterPartial, useContactStore.getState().contacts, fullOwners)!;
    expect(activeDismissedPairs(afterFull).size).toBe(0);
  });
});
