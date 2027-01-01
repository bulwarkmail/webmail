import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContactCard } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { PartialAccountsError } from '@/lib/jmap/partial-accounts';
import {
  activeDismissedPairs,
  duplicatePairKey,
  markPairsNotDuplicate,
  mergeDismissedPairs,
  mergeStoredDismissedDuplicates,
  sanitizeDismissedPairs,
  unmarkPairsNotDuplicate,
} from '@/lib/contacts/not-duplicates';
import { mergeStoredSettingStamps } from '@/lib/settings-sync-stamps';
import { planSettingsSync, readRemoteSettings, valueKey } from '@/lib/settings-metadata-sync';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', () => ({ apiFetch }));

import { useAccountStore } from '../account-store';
import { useSettingsStore } from '../settings-store';
import { hasAllServerContacts, useContactStore } from '../contact-store';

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

describe('dismissed contact duplicates in settings sync, metadata sync and multi-login', () => {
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

  it('merges different entries marked concurrently by two browsers through /api/settings and never sends empty', async () => {
    const now = Date.now();
    // Exporting with no marks omits dismissedContactDuplicates from the sync blob.
    useSettingsStore.getState().enableSync('alice@example.org', SERVER);
    const emptySync = JSON.parse(useSettingsStore.getState().exportSettings({ forSync: true }));
    expect(emptySync.dismissedContactDuplicates).toBeUndefined();

    // Browser 1 already pushed p1.
    serverStore['alice@example.org'] = {
      dismissedContactDuplicates: { [LOGIN_A]: markPairsNotDuplicate({}, [p1], now - 500) },
    };

    // Browser 2 marked p2 locally before syncing.
    useSettingsStore.getState().updateSetting(
      'dismissedContactDuplicates',
      { [LOGIN_A]: markPairsNotDuplicate({}, [p2], now) },
      { internal: true },
    );
    await useSettingsStore.getState().flushSync();

    const onServer = (serverStore['alice@example.org']!.dismissedContactDuplicates as Record<string, Record<string, number>>)[LOGIN_A];
    expect([...activeDismissedPairs(onServer)].sort()).toEqual([p1, p2].sort());

    await useSettingsStore.getState().loadFromServer('alice@example.org', SERVER);
    expect([...activeDismissedPairs(useSettingsStore.getState().dismissedContactDuplicates[LOGIN_A])].sort()).toEqual(
      [p1, p2].sort(),
    );
  });

  it('propagates Undo tombstones without resurrecting the entry from a stale browser', async () => {
    const now = Date.now();
    const initial = markPairsNotDuplicate({}, [p1, p2], now - 1000);
    serverStore['alice@example.org'] = {
      dismissedContactDuplicates: { [LOGIN_A]: initial },
    };

    const undone = unmarkPairsNotDuplicate(initial, [p1], now);
    useSettingsStore.getState().enableSync('alice@example.org', SERVER);
    useSettingsStore.getState().updateSetting(
      'dismissedContactDuplicates',
      { [LOGIN_A]: undone },
      { internal: true },
    );
    await useSettingsStore.getState().flushSync();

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

  it('Probe 3: switching to a secondary login keeps its local marks, joins with server, and pushes them up', async () => {
    const now = Date.now();
    // Login A is active and owns settings sync; server has p1 for Login B.
    useSettingsStore.getState().enableSync('alice@example.org', SERVER);
    serverStore['bob@example.org'] = {
      dismissedContactDuplicates: { [LOGIN_B]: markPairsNotDuplicate({}, [p1], now - 500) },
    };

    // In Pro mode, user marks p2 on Login B while Login A is still the sync owner.
    useSettingsStore.getState().updateSetting(
      'dismissedContactDuplicates',
      {
        [LOGIN_A]: markPairsNotDuplicate({}, [p3], now - 100),
        [LOGIN_B]: markPairsNotDuplicate({}, [p2], now),
      },
      { internal: true },
    );

    // Switch active account to Login B: loadFromServer(LOGIN_B) triggers takeOver -> resetSyncedState.
    useAccountStore.setState({ activeAccountId: LOGIN_B });
    await useSettingsStore.getState().loadFromServer('bob@example.org', SERVER);
    useSettingsStore.getState().enableSync('bob@example.org', SERVER);
    await useSettingsStore.getState().flushSync();

    // Login B kept p2 AND joined p1 from its server; Login A kept p3; server for Login B now holds both p1 and p2.
    expect([...activeDismissedPairs(useSettingsStore.getState().dismissedContactDuplicates[LOGIN_B])].sort()).toEqual([p1, p2].sort());
    expect([...activeDismissedPairs(useSettingsStore.getState().dismissedContactDuplicates[LOGIN_A])]).toEqual([p3]);
    const onServerB = (serverStore['bob@example.org']!.dismissedContactDuplicates as Record<string, Record<string, number>>)[LOGIN_B];
    expect([...activeDismissedPairs(onServerB)].sort()).toEqual([p1, p2].sort());
  });

  it('shared browser: drops a prior user who left without signing out from store, localStorage and backup export', async () => {
    const now = Date.now();
    // Simulate a shared browser after restart where User A left without signing out:
    // settings-sync-owner and settings-storage still hold User A's data while User B is now the only account.
    localStorage.setItem('settings-sync-owner', LOGIN_A);
    useAccountStore.setState({
      accounts: [{ id: LOGIN_B, username: 'bob@example.org', serverUrl: SERVER }] as never,
      activeAccountId: LOGIN_B,
    });
    useSettingsStore.setState({
      dismissedContactDuplicates: { [LOGIN_A]: markPairsNotDuplicate({}, [p1], now) },
    });
    // Confirm User A's leftover marks are present right before User B's loadFromServer runs.
    expect(useSettingsStore.getState().dismissedContactDuplicates[LOGIN_A]).toBeDefined();

    serverStore['bob@example.org'] = {
      dismissedContactDuplicates: { [LOGIN_B]: markPairsNotDuplicate({}, [p2], now) },
    };
    await useSettingsStore.getState().loadFromServer('bob@example.org', SERVER);

    // User A's marks are completely gone from the store, localStorage, and User B's backup export.
    expect(useSettingsStore.getState().dismissedContactDuplicates[LOGIN_A]).toBeUndefined();
    expect([...activeDismissedPairs(useSettingsStore.getState().dismissedContactDuplicates[LOGIN_B])]).toEqual([p2]);

    const stored = JSON.parse(localStorage.getItem('settings-storage') ?? '{}');
    expect(stored.state?.dismissedContactDuplicates?.[LOGIN_A]).toBeUndefined();

    const exported = JSON.parse(useSettingsStore.getState().exportSettings());
    expect(exported.dismissedContactDuplicates?.[LOGIN_A]).toBeUndefined();
    expect(Object.keys(exported.dismissedContactDuplicates ?? {})).toEqual([LOGIN_B]);
  });

  it('shared browser: a sign-in drops what an earlier user left, also when nobody knows whose settings these are', () => {
    useAccountStore.setState({ accounts: [], activeAccountId: null });
    const marks = markPairsNotDuplicate({}, [p1], Date.now());
    useSettingsStore.setState({ dismissedContactDuplicates: { [LOGIN_A]: marks } });
    const signIn = (...ids: string[]) => useAccountStore.setState({ accounts: ids.map((id) => ({ id, username: id, serverUrl: SERVER })) as never });
    signIn(LOGIN_B);
    expect(useSettingsStore.getState().dismissedContactDuplicates).toEqual({});
    // A second login of the same person takes nothing from the first one.
    useSettingsStore.setState({ dismissedContactDuplicates: { [LOGIN_B]: marks } });
    signIn(LOGIN_B, LOGIN_A);
    expect(useSettingsStore.getState().dismissedContactDuplicates).toEqual({ [LOGIN_B]: marks });
  });

  it('hasAllServerContacts blocks room-making after a partial contact load or offline/device-copy load', async () => {
    const ownCard = card('c1', 'u-1');
    // Partial load: own account succeeded, shared-1 failed -> NOT complete!
    const partialClient = {
      supportsContacts: () => true,
      isOfflineOnly: () => false,
      answeredFromDevice: () => false,
      getServerUrl: () => SERVER,
      getAllContacts: vi.fn()
        .mockRejectedValueOnce(new PartialAccountsError([ownCard], ['shared-1'], 'primary-1', new Error('timeout')))
        .mockResolvedValueOnce([ownCard]),
    } as unknown as IJMAPClient;

    useContactStore.setState({ contacts: [], addressBooks: [], supportsSync: true, contactsLoaded: false, accountClients: null });
    await useContactStore.getState().fetchContacts(partialClient, { changed: true });
    expect(hasAllServerContacts(partialClient)).toBe(false);

    // Offline/device-copy load: answeredFromDevice was true during fetchContacts, then later flips back to false.
    let fromDevice = true;
    const offlineCopyClient = {
      supportsContacts: () => true,
      isOfflineOnly: () => false,
      answeredFromDevice: () => fromDevice,
      getServerUrl: () => SERVER,
      getAllContacts: vi.fn().mockResolvedValue([ownCard]),
    } as unknown as IJMAPClient;
    await useContactStore.getState().fetchContacts(offlineCopyClient, { changed: true });
    fromDevice = false; // unrelated later network call resets client flag
    expect(hasAllServerContacts(offlineCopyClient)).toBe(false);

    // Clean full server load -> complete!
    await useContactStore.getState().fetchContacts(partialClient, { changed: true });
    expect(hasAllServerContacts(partialClient)).toBe(true);
  });

  it('keeps two logins isolated, preserves marks across resetToDefaults/resetSettings, and clears on sign-out', async () => {
    const now = Date.now();
    useSettingsStore.setState({
      dismissedContactDuplicates: {
        [LOGIN_A]: markPairsNotDuplicate({}, [p1], now),
        [LOGIN_B]: markPairsNotDuplicate({}, [p2], now),
      },
    });

    // Resetting settings leaves every login's marks alone.
    useSettingsStore.getState().resetToDefaults();
    useSettingsStore.getState().resetSettings(['dismissedContactDuplicates']);
    expect([...activeDismissedPairs(useSettingsStore.getState().dismissedContactDuplicates[LOGIN_A])]).toEqual([p1]);
    expect([...activeDismissedPairs(useSettingsStore.getState().dismissedContactDuplicates[LOGIN_B])]).toEqual([p2]);

    // Exporting for sync under Login A only sends Login A's entries.
    useSettingsStore.getState().enableSync('alice@example.org', SERVER);
    const forSync = JSON.parse(useSettingsStore.getState().exportSettings({ forSync: true }));
    expect(Object.keys(forSync.dismissedContactDuplicates)).toEqual([LOGIN_A]);
    expect(forSync.dismissedContactDuplicates[LOGIN_B]).toBeUndefined();

    // Backup & import file includes and restores entries.
    const backup = useSettingsStore.getState().exportSettings();
    useSettingsStore.setState({ dismissedContactDuplicates: {} });
    expect(useSettingsStore.getState().importSettings(backup)).toBe(true);
    expect([...activeDismissedPairs(useSettingsStore.getState().dismissedContactDuplicates[LOGIN_A])]).toEqual([p1]);
    expect([...activeDismissedPairs(useSettingsStore.getState().dismissedContactDuplicates[LOGIN_B])]).toEqual([p2]);

    // Signing out removes all marks from the browser.
    useAccountStore.setState({ accounts: [] as never, activeAccountId: null });
    useSettingsStore.getState().disableSync();
    useSettingsStore.getState().forgetSyncedSettings();
    expect(useSettingsStore.getState().dismissedContactDuplicates).toEqual({});
  });

  it('Probe 2: metadata sync never pushes empty/reset and never wipes marks when remote has hasValue: false', () => {
    const now = Date.now();
    const makeLocal = (value: Record<string, number>, at: number) => ({
      name: 'dismissedContactDuplicates',
      value,
      defaultValue: {},
      at,
      reset: false,
      chosen: Object.keys(value).length > 0,
      locked: false,
      accept: (v: unknown) => sanitizeDismissedPairs(v),
      merge: (l: unknown, r: unknown) => mergeDismissedPairs(l as Record<string, number>, r as Record<string, number>),
    });

    // (a) Local is {} even with a non-zero stamp and remote is missing -> nothing pushed, nothing reset.
    const emptyPlan = planSettingsSync([makeLocal({}, now)], readRemoteSettings({}));
    expect(emptyPlan.push).toEqual([]);
    expect(emptyPlan.reset).toEqual([]);
    expect(emptyPlan.take).toEqual({});

    // (b) Remote carries a reset entry (`hasValue: false`), Browser 2 holds active mark p1 -> keeps p1 and pushes it up!
    const remoteReset = readRemoteSettings({
      [valueKey('dismissedContactDuplicates')]: { k: 'dismissedContactDuplicates', at: now + 1000 },
    });
    const browser2Local = markPairsNotDuplicate({}, [p1], now);
    const keepPlan = planSettingsSync([makeLocal(browser2Local, now)], remoteReset);
    expect(keepPlan.reset).toEqual([]);
    expect(keepPlan.push).toHaveLength(1);
    expect(keepPlan.push[0].reset).toBe(false);
    expect([...activeDismissedPairs(keepPlan.push[0].value as Record<string, number>)]).toEqual([p1]);
  });

  it('Probe 6: future timestamp from a fast clock settles on round 1 with zero writes/pushes on later rounds', () => {
    const now = Date.now();
    const futureAt = now + 48 * 60 * 60 * 1000;
    const remote = readRemoteSettings({
      [valueKey('dismissedContactDuplicates')]: {
        k: 'dismissedContactDuplicates',
        v: { [p1]: futureAt },
        at: futureAt,
      },
    });
    const makeLocal = (value: Record<string, number>, at: number) => ({
      name: 'dismissedContactDuplicates',
      value,
      defaultValue: {},
      at,
      reset: false,
      chosen: Object.keys(value).length > 0,
      locked: false,
      accept: (v: unknown) => sanitizeDismissedPairs(v),
      merge: (l: unknown, r: unknown) => mergeDismissedPairs(l as Record<string, number>, r as Record<string, number>),
    });

    // Round 1: Browser B adopts the future-stamped entry as-is (no clamping).
    const r1 = planSettingsSync([makeLocal({}, 0)], remote);
    expect(r1.take.dismissedContactDuplicates).toEqual({ [p1]: futureAt });
    expect(r1.push).toEqual([]);

    // Round 2 (later): identical value -> zero take, zero push, zero stamp update.
    const r2 = planSettingsSync([makeLocal(r1.take.dismissedContactDuplicates as Record<string, number>, r1.stamps.dismissedContactDuplicates)], remote);
    expect(r2.take).toEqual({});
    expect(r2.push).toEqual([]);
    expect(r2.stamps).toEqual({});
  });

  it('Probe 5: faulty empty or truncated server contact loads never wipe dismissed marks', async () => {
    const now = Date.now();
    useSettingsStore.setState({
      dismissedContactDuplicates: { [LOGIN_A]: markPairsNotDuplicate({}, [p1, p2], now) },
    });
    const faultyClient = {
      supportsContacts: () => true,
      isOfflineOnly: () => false,
      answeredFromDevice: () => false,
      getServerUrl: () => SERVER,
      getAllContacts: vi.fn().mockResolvedValue([]),
    } as unknown as IJMAPClient;

    useContactStore.setState({ contacts: [], addressBooks: [], supportsSync: true, contactsLoaded: false, accountClients: null });
    await useContactStore.getState().fetchContacts(faultyClient, { changed: true });

    // Neither p1 nor p2 is touched when the server returns an empty or truncated list.
    expect([...activeDismissedPairs(useSettingsStore.getState().dismissedContactDuplicates[LOGIN_A])].sort()).toEqual([p1, p2].sort());
  });
});
