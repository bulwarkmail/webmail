import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InProcessStore } from '@/lib/store/__tests__/helpers/in-process-store';
import { FAKE_SESSION, FakeJmap, JMAP_ACCOUNT } from '@/lib/store/__tests__/helpers/fake-jmap';
import { setStoreBackend } from '@/lib/store/client/api';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { pluginStoragePrefix } from '@/lib/plugin-sandbox/storage-scope';
import { useAccountStore } from '@/stores/account-store';
import { emptyPartition, useAccountTemplatesStore } from '@/stores/account-templates-store';
import { useAuthStore } from '@/stores/auth-store';
import { clients } from '@/stores/auth/connected-clients';
import { usePolicyStore } from '@/stores/policy-store';
import * as offline from '../offline-mode';
import * as queue from '../queue';
import * as state from '../state';
import { entry } from './helpers/login-entry';
import { signedInClient } from './helpers/signed-in-client';

// The page can close, and a write can fail, at any point of the way out and back. Whoever starts
// next, with the sign-in the browser kept or with a new one: nobody gets what is somebody else's,
// and nothing unsent is lost. Each write of the way is one point where it is cut short here.

vi.mock('@/lib/files-sync/lifecycle', async (original) => ({ ...(await original<object>()), leaveDrive: async () => {} }));

const ALICE = 'alice@example.org@mail.example.org';
const SERVER = 'https://mail.example.org';
const PLUGIN = `${pluginStoragePrefix('x', ALICE)}color`;

let store: InProcessStore;

/** One server that was set up anew gives out the same ids: only its key tells the two apart. */
const sessionOf = (key: string) => ({ ...FAKE_SESSION, capabilities: { ...FAKE_SESSION.capabilities, 'urn:ietf:params:jmap:webpush-vapid': { applicationServerKey: key } } });
const OWNER = 'k1';
const OTHER = 'k2';

type Start = 'kept' | 'new';

/** What went out through each of them, in this round. */
const sent: Record<string, string[]> = { [OWNER]: [], [OTHER]: [] };

async function start(who: string, how: Start) {
  const client = signedInClient(new FakeJmap(), { getSessionSnapshot: (): unknown => sessionOf(who) });
  const send = client.sendEmail.getMockImplementation() as (...args: unknown[]) => unknown;
  client.sendEmail.mockImplementation(((...args: unknown[]) => { sent[who].push(args[1] as string); return send(...args); }) as never);
  await state.checkStoreOwner(ALICE, client, SERVER, { kept: how === 'kept' });
  clients.set(ALICE, client as never);
  state.clearEvicted(ALICE);
  useAuthStore.setState({ client: client as never, activeAccountId: ALICE, isAuthenticated: true } as never);
  return client;
}

const template = { id: 't', name: 't', subject: '', body: '', category: '', isFavorite: false, createdAt: '1', updatedAt: '1' };
const templatesHere = () => useAccountTemplatesStore.getState().personal[ALICE]?.templates.length ?? 0;
const send = (subject: string) => queue.queueSend(ALICE, { subject, to: ['bob@example.org'] }, { kind: 'email', args: [['bob@example.org'], subject, 'text'] });

/** What a page finds after it was closed: the storage, the stores, and nothing it had in memory. */
interface Kept { local: Record<string, string>; engines: Map<string, never>; dbs: Map<string, never> }
const keep = (): Kept => ({ local: Object.fromEntries(Object.entries(localStorage)), engines: new Map(store.engines) as never, dbs: new Map(store.dbs) as never });

async function reopen(kept: Kept): Promise<void> {
  localStorage.clear();
  for (const [key, value] of Object.entries(kept.local)) localStorage.setItem(key, value);
  const next = new InProcessStore(undefined, sessionOf(OWNER) as never);
  for (const [id, engine] of kept.engines) next.engines.set(id, engine);
  for (const [id, db] of kept.dbs) next.dbs.set(id, db);
  store = next;
  setStoreBackend(store);
  clients.clear();
  useAuthStore.setState({ client: null, activeAccountId: null, isAuthenticated: false } as never);
  // Also what the page before remembers of a list it couldn't store.
  state.writeEnabled(JSON.parse(localStorage.getItem(state.OFFLINE_ACCOUNTS_KEY) ?? '[]') as string[]);
  state.useOfflineStore.setState({ setAside: state.readSetAside(), outbox: [], localDrafts: [] });
  await useAccountTemplatesStore.persist.rehydrate();
  if (!localStorage.getItem('account-templates')) useAccountTemplatesStore.setState({ personal: {}, teams: {} });
}

const soon = setImmediate;

/** Until the work is done, and for a while after: what waits for time gets it at once, code that loads takes what it takes. */
async function quietly(work: () => Promise<unknown>): Promise<void> {
  vi.useFakeTimers();
  let over = false;
  const done = work().finally(() => { over = true; });
  done.catch(() => {});
  while (!over) {
    await vi.advanceTimersByTimeAsync(500);
    await new Promise<void>((resolve) => { soon(resolve); });
  }
  await vi.advanceTimersByTimeAsync(20_000);
  vi.useRealTimers();
  await done;
}

/**
 * Runs `work` and stops it right before its write number `at`: from there on nothing gets through.
 * 'closed': the page is gone, and what the work does about the failure doesn't happen either.
 * 'failed': only that one write fails, and the page goes on. Answers what is there after, and
 * whether it got that far.
 */
async function cutShort(work: () => Promise<unknown>, at: number, how: 'closed' | 'failed'): Promise<{ kept: Kept; reached: boolean; what: string }> {
  let count = 0;
  let kept: Kept | null = null;
  let what = '';
  const step = (name: string) => {
    if (kept && how === 'closed') throw new Error('The page is closed');
    if (count++ !== at) return;
    what = name;
    kept = keep();
    throw new Error('Cut short');
  };
  const spies = (['moveKey', 'close', 'remove'] as const).map((name) => {
    const real = store[name].bind(store) as (...args: string[]) => Promise<void>;
    return vi.spyOn(store, name).mockImplementation((async (...args: string[]) => { step(`${name} ${args.map((arg) => arg.replace(/^aside:.*/, 'aside')).join(' ')}`); return real(...args); }) as never);
  });
  const set = Storage.prototype.setItem;
  const remove = Storage.prototype.removeItem;
  // Only what the way out and back writes: a counter of the app isn't a step of it. A full storage
  // refuses what is beside the store too, but that isn't cut short, it is lost.
  const counts = (storage: Storage, key: string) => storage === localStorage && (how === 'closed' ? /offline|templates|plugin/ : /^bulwark-offline-(set-aside|owners|accounts)$/).test(key);
  spies.push(vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) { if (counts(this, key) && this.getItem(key) !== value) step(`write ${key}`); set.call(this, key, value); }) as never);
  spies.push(vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key: string) { if (how === 'closed' && counts(this, key) && this.getItem(key) !== null) step(`remove ${key}`); remove.call(this, key); }) as never);
  await quietly(() => work().catch(() => {}));
  for (const spy of spies) spy.mockRestore();
  return { kept: how === 'closed' && kept ? kept : keep(), reached: kept !== null, what };
}


beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  clients.clear();
  useAccountTemplatesStore.setState({ personal: {}, teams: {} });
  vi.spyOn(usePolicyStore.getState(), 'fetchPolicy').mockResolvedValue(undefined as never);
  usePolicyStore.setState({ rawPolicy: DEFAULT_POLICY, policy: DEFAULT_POLICY, loaded: true, source: 'server', missing: false } as never);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ policy: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  useAuthStore.setState({ client: null, activeAccountId: null, isAuthenticated: false } as never);
  useAccountStore.setState({ accounts: [{ ...entry(ALICE, 0), serverUrl: SERVER, username: 'alice@example.org' }] } as never);
  store = new InProcessStore(undefined, sessionOf(OWNER) as never);
  setStoreBackend(store);
  state.useOfflineStore.setState({ setAside: {}, outbox: [], localDrafts: [], startedOffline: false, downServers: [], browserOffline: false });
  state.writeEnabled([ALICE]);
  // As 1.26.1 leaves it: a record without a key, which proves nothing.
  localStorage.setItem(state.OFFLINE_OWNERS_KEY, JSON.stringify({ [ALICE]: { jmap: JMAP_ACCOUNT, server: SERVER } }));
  await send('Waiting');
  useAccountTemplatesStore.setState({ personal: { [ALICE]: { ...emptyPartition(), templates: [template] } } });
  localStorage.setItem(PLUGIN, 'red');
});

afterEach(() => {
  vi.useRealTimers();
  setStoreBackend(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Somebody else is in: nothing of the owner's is theirs, whatever they do. */
async function hasNothingOfTheOwner(how: Start): Promise<void> {
  await quietly(async () => { await start(OTHER, how); await offline.settleSetAside(); await offline.flushAll(); await offline.enableOffline(ALICE); await offline.flushAll(); });
  expect(sent[OTHER]).toEqual([]);
  expect((await queue.readQueue(ALICE)).outbox).toEqual([]);
  expect(templatesHere()).toBe(0);
  expect(localStorage.getItem(PLUGIN)).toBeNull();
  // Closed, and there: the unsent message, and the template with it.
  const all = await Promise.all(Object.keys(state.readSetAside()).map(async (id) => ({ mail: (await queue.readQueue(id)).outbox.length, templates: useAccountTemplatesStore.getState().personal[id]?.templates.length ?? 0 })));
  expect(all.reduce((sum, { mail }) => sum + mail, 0) + sent[OWNER].length).toBe(1);
  expect(all.reduce((sum, { templates }) => sum + templates, 0)).toBe(1);
}

/** The owner is in: everything is back, and what waited goes out once. Only once somebody else got in, it stays closed. */
async function hasEverything(how: Start): Promise<void> {
  const othersGotIn = state.readStoreOwners()[ALICE]?.key === OTHER;
  await quietly(async () => { await start(OWNER, how); await offline.settleSetAside(); await offline.flushAll(); await offline.settleSetAside(); await offline.flushAll(); });
  expect(sent[OTHER]).toEqual([]);
  if (othersGotIn && sent[OWNER].length === 0) {
    const kept = await Promise.all(Object.keys(state.readSetAside()).map(async (id) => (await queue.readQueue(id)).outbox.length));
    expect(kept.reduce((sum, mail) => sum + mail, 0)).toBe(1);
    return;
  }
  expect(sent[OWNER]).toEqual(['Waiting']);
  expect(state.readSetAside()).toEqual({});
  expect(templatesHere()).toBe(1);
  // Once it was found to be somebody else's, only what is unsent was kept.
  if (!othersGotIn) expect(localStorage.getItem(PLUGIN)).toBe('red');
  expect(state.useOfflineStore.getState().enabled).toEqual([ALICE]);
}

/** Each step of `work` in turn: stopped there, then `check` on what is left. Answers how many there were. */
async function atEachStep(work: () => Promise<unknown>, how: 'closed' | 'failed', check: () => Promise<void>, atStart: () => void = () => {}, leavesATrace: (kept: Kept) => boolean = () => true): Promise<number> {
  const begin = keep();
  for (let at = 0; ; at += 1) {
    sent[OWNER] = [];
    sent[OTHER] = [];
    // The stores are the same objects each time: a round starts from a fresh one.
    if (at > 0) {
      await reopen(begin);
      store = new InProcessStore(undefined, sessionOf(OWNER) as never);
      setStoreBackend(store);
      await send('Waiting');
    }
    atStart();
    const { kept, reached, what } = await cutShort(work, at, how);
    if (!reached) return at;
    if (!leavesATrace(kept)) continue;
    await reopen(kept);
    await check().catch((error: unknown) => { throw new Error(`Cut short before step ${at}, ${what}: ${(error as Error).message}`, { cause: error }); });
  }
}

const NEXT: Array<[string, (how: Start) => Promise<void>]> = [['the owner', hasEverything], ['somebody else', hasNothingOfTheOwner]];

describe.each(['closed', 'failed'] as const)('the way out, the page %s at each write', (how) => {
  it.each([
    ['somebody else', OTHER, 'the owner', 'new'], ['somebody else', OTHER, 'somebody else', 'new'], ['somebody else', OTHER, 'somebody else', 'kept'],
    ['the owner', OWNER, 'the owner', 'new'], ['the owner', OWNER, 'the owner', 'kept'], ['the owner', OWNER, 'somebody else', 'new'],
  ] as const)('%s (%s) signs in, then %s starts, %s', async (_who, signingIn, next, start_) => {
    // Refused, the sign-in leaves nothing in its slot that a start could take for a kept one.
    if (how === 'failed' && signingIn === OTHER && start_ === 'kept') return;
    const check = NEXT.find(([name]) => name === next)![1];
    // Before anything is on the list, nothing says that anybody was about to sign in.
    const leavesATrace = (kept: Kept) => signingIn === OWNER || start_ === 'new' || state.OFFLINE_SET_ASIDE_KEY in kept.local;
    const steps = await atEachStep(async () => { await start(signingIn, 'new'); await offline.settleSetAside(); }, how, () => check(start_), undefined, leavesATrace);
    expect(steps).toBeGreaterThan(how === 'closed' ? 15 : 5);
  }, 120_000);
});

describe.each(['closed', 'failed'] as const)('turning it on with a store there all the same, the page %s at each write', (how) => {
  // The browser lost the list of accounts, and the store is still there.
  const loseList = () => {
    state.writeEnabled([]);
    localStorage.setItem(state.OFFLINE_OWNERS_KEY, JSON.stringify({ [ALICE]: { jmap: JMAP_ACCOUNT, server: SERVER, key: OWNER } }));
  };
  it.each(NEXT.flatMap(([next, check]) => (['kept', 'new'] as const).filter((start_) => next === 'the owner' || start_ === 'new').map((start_) => [next, start_, check] as const)))('the owner turns it on, then %s starts, %s', async (_next, start_, check) => {
    const steps = await atEachStep(async () => { await start(OWNER, 'kept'); await offline.enableOffline(ALICE); await offline.settleSetAside(); }, how, async () => {
      // Off in the list again, it is turned on again.
      if (check === hasEverything && !state.readEnabled().includes(ALICE)) await quietly(async () => { await start(OWNER, start_); await offline.settleSetAside(); await offline.enableOffline(ALICE); });
      await check(start_);
    }, loseList);
    expect(steps).toBeGreaterThan(5);
  }, 120_000);
});
