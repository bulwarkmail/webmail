import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InProcessStore } from '@/lib/store/__tests__/helpers/in-process-store';
import { FAKE_SESSION, FakeJmap, JMAP_ACCOUNT } from '@/lib/store/__tests__/helpers/fake-jmap';
import { setStoreBackend } from '@/lib/store/client/api';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { keepRescuedDraft, clearRescuedDrafts, rescuedDraftsOf } from '@/lib/popout/rescued-drafts';
import { useAccountStore } from '@/stores/account-store';
import { emptyPartition, useAccountTemplatesStore } from '@/stores/account-templates-store';
import { useAuthStore } from '@/stores/auth-store';
import { clients } from '@/stores/auth/connected-clients';
import { useNotificationCenterStore } from '@/stores/notification-center-store';
import { useProTabStore } from '@/stores/pro-tab-store';
import * as vault from '@/lib/app-lock/vault';
import * as offline from '../offline-mode';
import * as queue from '../queue';
import * as state from '../state';
import { installFakeLocks } from '@/lib/app-lock/__tests__/fake-locks';
import { entry } from './helpers/login-entry';
import { signedInClient } from './helpers/signed-in-client';

// At a new sign-in the record doesn't prove, what is kept under the account's id goes out of the way
// first. Whose it is gets asked after that, and it comes back or stays away.

const leaveDrive = vi.hoisted(() => vi.fn(async (_account: string) => {}));
vi.mock('@/lib/files-sync/lifecycle', async (original) => ({ ...(await original<object>()), leaveDrive }));

const ALICE = 'alice@example.org@mail.example.org';
const BOB = 'bob@example.org@mail.example.org';
const SERVER = 'https://mail.example.org';
const OTHER = 'zz';

let store: InProcessStore;

interface Session { jmap?: string; key?: string; server?: string; apiUrl?: string }

/** What the server says at a sign-in, which the page hands to a store it opens. */
const sessionOf = ({ jmap = JMAP_ACCOUNT, key, apiUrl = FAKE_SESSION.apiUrl }: Session) => ({
  ...FAKE_SESSION,
  apiUrl,
  primaryAccounts: Object.fromEntries(Object.keys(FAKE_SESSION.primaryAccounts).map((capability) => [capability, jmap])),
  accounts: { [jmap]: Object.values(FAKE_SESSION.accounts)[0] },
  capabilities: { ...FAKE_SESSION.capabilities, ...(key ? { 'urn:ietf:params:jmap:webpush-vapid': { applicationServerKey: key } } : {}) },
});
/** As a server answers that says who a mailbox belongs to. */
const withOwner = (session: ReturnType<typeof sessionOf>) => ({
  ...session,
  accounts: Object.fromEntries(Object.entries(session.accounts).map(([id, account]) => [id, { ...account, isPersonal: true, accountCapabilities: { ...account.accountCapabilities, 'urn:ietf:params:jmap:principals:owner': { accountIdForPrincipal: id, principalId: id } } }])),
});
const clientOf = (session: Session = {}, namesOwner = false) => signedInClient(new FakeJmap(), { getAccountId: () => session.jmap ?? JMAP_ACCOUNT, getServerUrl: () => session.server ?? SERVER, getSessionSnapshot: (): unknown => (namesOwner ? withOwner(sessionOf(session)) : sessionOf(session)) });

async function signIn(session: Session = {}, account = ALICE) {
  const client = clientOf(session);
  await state.checkStoreOwner(account, client, session.server ?? SERVER);
  clients.set(account, client as never);
  state.clearEvicted(account);
  useAuthStore.setState({ client: client as never, activeAccountId: account, isAuthenticated: true } as never);
  return client;
}

const queueOne = (subject = 'Waiting', account = ALICE) => queue.queueSend(account, { subject, to: ['bob@example.org'] }, { kind: 'email', args: [['bob@example.org'], subject, 'text'] });
const asides = () => Object.entries(state.readSetAside());
const outbox = async (id = ALICE) => (await queue.readQueue(id)).outbox.map((row) => row.summary.subject);
const enabled = () => state.useOfflineStore.getState().enabled;
const record = (value: Partial<state.StoreOwner> | null) => localStorage.setItem(state.OFFLINE_OWNERS_KEY, JSON.stringify(value ? { [ALICE]: { jmap: JMAP_ACCOUNT, server: SERVER, ...value } } : {}));
/** A store that has synced with this session, one message waiting in it. */
async function haveStore(session: Session = {}) {
  store = new InProcessStore(undefined, sessionOf(session));
  setStoreBackend(store);
  await queueOne();
}

/** Lets time pass for work that waits for something that doesn't come. */
async function whileTimePasses<T>(work: () => Promise<T>, ms = 20_000): Promise<T> {
  vi.useFakeTimers();
  try {
    const done = work();
    done.catch(() => {});
    await vi.advanceTimersByTimeAsync(ms);
    return await done;
  } finally {
    vi.useRealTimers();
  }
}

const told: offline.OfflineNotice[] = [];
const said = () => told.flatMap((notice) => (notice.kind === 'set-aside' ? [notice.state] : []));

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  clients.clear();
  leaveDrive.mockClear();
  clearRescuedDrafts();
  useAccountTemplatesStore.setState({ personal: {}, teams: {} });
  const { usePolicyStore } = await import('@/stores/policy-store');
  vi.spyOn(usePolicyStore.getState(), 'fetchPolicy').mockResolvedValue(undefined as never);
  // A policy that couldn't be fetched leaves its limits behind.
  usePolicyStore.setState({ rawPolicy: DEFAULT_POLICY, policy: DEFAULT_POLICY, loaded: true, source: 'server', missing: false } as never);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ policy: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
  useAuthStore.setState({ client: null, activeAccountId: null, isAuthenticated: false } as never);
  useAccountStore.setState({ accounts: [ALICE, BOB].map((id, slot) => ({ ...entry(id, slot), serverUrl: SERVER, username: id.split('@mail')[0] })) } as never);
  state.useOfflineStore.setState({ setAside: {}, outbox: [], localDrafts: [], startedOffline: false, downServers: [], browserOffline: false });
  state.writeEnabled([ALICE]);
  offline.setOfflineNotifier((notice) => told.push(notice));
  told.length = 0;
  await haveStore();
  record({});
  state.markEvicted(ALICE);
});

afterEach(() => {
  offline.setOfflineNotifier(null);
  setStoreBackend(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a new sign-in', () => {
  it('leaves everything where it is when the record proves the owner', async () => {
    const moved = vi.spyOn(store, 'moveKey');
    record({ key: 'k1' });
    await signIn({ key: 'k1' });
    await signIn({ key: 'k1', server: `${SERVER}:8443` });
    record({});
    await signIn();
    expect(moved).not.toHaveBeenCalled();
    expect(await outbox()).toEqual(['Waiting']);
  });

  it.each<[string, Partial<state.StoreOwner> | null, Session, Session]>([
    ['no record', null, {}, {}],
    ['a record with no key, as from an older version', {}, { key: 'k1' }, { key: 'k1' }],
    ['a record older than its store', { jmap: 'before' }, {}, {}],
  ])('has its own store back by the time it is through: %s', async (_case, known, kept, now) => {
    await haveStore(kept);
    record(known);
    await signIn(now);
    expect(asides()).toEqual([]);
    expect(enabled()).toEqual([ALICE]);
    expect(await outbox()).toEqual(['Waiting']);
    expect(said()).toEqual([]);
  });

  it.each<[string, Partial<state.StoreOwner> | null, Session, Session]>([
    ['another id', {}, {}, { jmap: OTHER }],
    ['another id, with no record', null, {}, { jmap: OTHER }],
    ['the same id of a server with another key, noted in the store alone', {}, { key: 'k1' }, { key: 'k2' }],
    ['the same id of a server with another key', { key: 'k1' }, { key: 'k1' }, { key: 'k2' }],
    ['the same id at another address, with no keys', {}, {}, { server: `${SERVER}:8443` }],
    ['the same id at another address, with no keys and no record', null, {}, { apiUrl: `${SERVER}:8443/jmap/` }],
  ])('leaves what another owner has away: %s', async (_case, known, kept, now) => {
    await haveStore(kept);
    record(known);
    const client = await signIn(now);
    await offline.settleSetAside();
    expect(asides()).toEqual([[expect.stringMatching(/^aside:/), expect.objectContaining({ account: ALICE, count: 1 })]]);
    expect(asides()[0][1].unsure).toBeUndefined();
    expect(enabled()).toEqual([]);
    expect(await outbox(asides()[0][0])).toEqual(['Waiting']);
    await offline.flushAll();
    expect(client.sendEmail).not.toHaveBeenCalled();
    expect(state.storeOwner(ALICE)).toMatchObject({ jmap: now.jmap ?? JMAP_ACCOUNT });
  });

  it('is not held up by a slow store, which comes back by itself later', async () => {
    record(null);
    const area = store.area.bind(store);
    const slow = vi.spyOn(store, 'area').mockImplementation((() => new Promise(() => {})) as never);
    const client = await whileTimePasses(() => signIn(), 140_000);
    expect(asides()).toEqual([[expect.any(String), expect.objectContaining({ unsure: true, count: null })]]);
    expect(client.sendEmail).not.toHaveBeenCalled();
    slow.mockImplementation(area as never);
    await whileTimePasses(() => offline.settleSetAside(), 60_000);
    expect(asides()).toEqual([]);
    // In that time it went out, too.
    expect(client.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('is through before a store that takes long to open, which is left the time it needs', async () => {
    record(null);
    const area = store.area.bind(store);
    const close = vi.spyOn(store, 'close');
    vi.spyOn(store, 'area').mockImplementation((async (id: string, name: string, params?: unknown) => {
      if (id.startsWith('aside:') && name === 'mail.session') await new Promise((resolve) => setTimeout(resolve, 20_000));
      return area(id, name, params);
    }) as never);
    vi.useFakeTimers();
    let through = false;
    const signing = signIn().then(() => { through = true; });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(through).toBe(true);
    expect(close.mock.calls.filter(([id]) => id.startsWith('aside:'))).toEqual([]);
    await vi.advanceTimersByTimeAsync(30_000);
    vi.useRealTimers();
    await signing;
    expect(asides()).toEqual([]);
    expect(enabled()).toEqual([ALICE]);
  });

  it('has its store back though this window takes the stores over while it is being closed', async () => {
    record(null);
    const close = store.close.bind(store);
    vi.spyOn(store, 'close').mockImplementation(async (id) => {
      // Closing starts the worker, and with that everything set aside is looked at: too early for this one.
      if (id === ALICE) void offline.settleSetAside();
      else await new Promise((resolve) => setTimeout(resolve, 100));
      await close(id);
    });
    await signIn();
    expect(asides()).toEqual([]);
    expect(await outbox()).toEqual(['Waiting']);
  });

  it('is looked at again when that was asked for while a look was about to end', async () => {
    record(null);
    store.owner = false;
    await whileTimePasses(() => signIn());
    store.owner = true;
    let second: Promise<void> | undefined;
    const area = store.area.bind(store);
    vi.spyOn(store, 'area').mockImplementationOnce((async () => { throw new Error('Not yet'); }) as never).mockImplementation(area as never);
    vi.spyOn(store, 'close').mockImplementationOnce(async () => { second = offline.settleSetAside(); });
    await offline.settleSetAside();
    await second;
    expect(asides()).toEqual([]);
  });

  it('has its store back though one of another account hangs', async () => {
    localStorage.setItem(state.OFFLINE_OWNERS_KEY, JSON.stringify({ [BOB]: { jmap: 'before', server: SERVER } }));
    state.writeEnabled([ALICE, BOB]);
    await queueOne('Other', BOB);
    const area = store.area.bind(store);
    let hanging = '';
    vi.spyOn(store, 'area').mockImplementation(((id: string, name: string, params?: unknown) => (id === hanging ? new Promise(() => {}) : area(id, name, params))) as never);
    store.owner = false;
    vi.useFakeTimers();
    const first = signIn({}, BOB);
    await vi.advanceTimersByTimeAsync(6_000);
    await first;
    [[hanging]] = asides();
    store.owner = true;
    const second = signIn();
    await vi.advanceTimersByTimeAsync(1_000);
    await second;
    expect(asides().map(([id]) => id)).toEqual([hanging]);
    expect(enabled()).toEqual([ALICE]);
    await vi.advanceTimersByTimeAsync(200_000);
    vi.useRealTimers();
  });

  it('waits for the window that owns the stores, and says so only after a while', async () => {
    record({});
    await haveStore({ key: 'k1' });
    store.owner = false;
    await whileTimePasses(() => signIn({ key: 'k1' }));
    expect(asides()).toEqual([[expect.any(String), expect.objectContaining({ unsure: true })]]);
    await offline.settleSetAside();
    expect(said()).toEqual([]);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + offline.CHECKING_AFTER_MS);
    await offline.settleSetAside();
    await offline.settleSetAside();
    expect(said()).toEqual(['checking']);
    store.owner = true;
    await offline.settleSetAside();
    expect(asides()).toEqual([]);
    expect(await outbox()).toEqual(['Waiting']);
  });

  it('goes on with what another window brought back in the meantime', async () => {
    record(null);
    store.owner = false;
    const client = await whileTimePasses(async () => {
      const signing = signIn();
      // As the other window writes it: this one hears of it only later.
      setTimeout(() => {
        const [id] = asides()[0];
        void store.moveKey(id, ALICE);
        localStorage.setItem(state.OFFLINE_ACCOUNTS_KEY, JSON.stringify([ALICE]));
        localStorage.removeItem(state.OFFLINE_SET_ASIDE_KEY);
      }, 500);
      return signing;
    });
    expect(enabled()).toEqual([ALICE]);
    expect(client.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('is refused while the store may still be open under the id, and the next one closes it first', async () => {
    record({ jmap: 'before' });
    const close = vi.spyOn(store, 'close').mockRejectedValueOnce(new Error('No answer'));
    await expect(signIn({ jmap: OTHER })).rejects.toThrow(state.STORE_NOT_CLEARED);
    expect(enabled()).toEqual([]);
    expect(state.storeOwner(ALICE)?.jmap).toBe('before');
    close.mockClear();
    await signIn({ jmap: OTHER });
    expect(close).toHaveBeenCalledWith(ALICE);
    await offline.settleSetAside();
    expect(asides()).toEqual([[expect.any(String), expect.objectContaining({ count: 1 })]]);
  });

  it('is closed for its owner too, who signs in after somebody was refused, and has it back', async () => {
    const close = vi.spyOn(store, 'close').mockRejectedValueOnce(new Error('No answer'));
    await expect(signIn({ jmap: OTHER })).rejects.toThrow(state.STORE_NOT_CLEARED);
    close.mockClear();
    await signIn();
    expect(close).toHaveBeenCalledWith(ALICE);
    expect(asides()).toEqual([]);
    expect(await outbox()).toEqual(['Waiting']);
  });

  it('is refused when the store could not be moved, and it is still there for its owner', async () => {
    record({ jmap: 'before' });
    vi.spyOn(store, 'moveKey').mockRejectedValueOnce(new Error('no'));
    await expect(signIn({ jmap: OTHER })).rejects.toThrow(state.STORE_NOT_CLEARED);
    await signIn();
    await offline.settleSetAside();
    await offline.enableOffline(ALICE);
    expect(await outbox()).toEqual(['Waiting']);
  });

  it('moves it again after a try that failed, though nothing on record speaks against the next one', async () => {
    await haveStore({ key: 'k1' });
    vi.spyOn(store, 'moveKey').mockRejectedValueOnce(new Error('no'));
    await expect(signIn({ key: 'k2' })).rejects.toThrow(state.STORE_NOT_CLEARED);
    const client = await signIn({ key: 'k2' });
    await offline.settleSetAside();
    await offline.flushAll();
    expect(client.sendEmail).not.toHaveBeenCalled();
    expect(asides()).toEqual([[expect.any(String), expect.objectContaining({ count: 1 })]]);
  });

  it('goes by the list of accounts as another window left it', async () => {
    await haveStore({ key: 'k1' });
    state.writeEnabled([ALICE, BOB]);
    // A window on the sign-in page doesn't follow the others.
    state.useOfflineStore.setState({ enabled: [] });
    const client = await signIn({ key: 'k2' });
    await offline.settleSetAside();
    expect(state.readEnabled()).toEqual([BOB]);
    await offline.enableOffline(ALICE);
    await offline.flushAll();
    expect(client.sendEmail).not.toHaveBeenCalled();
    expect(state.readEnabled()).toEqual([BOB, ALICE]);
    expect(asides()).toHaveLength(1);
  });

  it('in two windows at once moves it once', async () => {
    await Promise.all([signIn({ jmap: OTHER }), signIn({ jmap: OTHER })]);
    await offline.settleSetAside();
    expect(asides()).toHaveLength(1);
    expect(await outbox(asides()[0][0])).toEqual(['Waiting']);
  });

  it('is on record before anybody can ask whose the store is', async () => {
    record({ jmap: 'before' });
    const seen: string[] = [];
    const stop = state.useOfflineStore.subscribe(({ setAside }) => { for (const { open } of Object.values(setAside)) if (!open) seen.push(state.storeOwner(ALICE)!.jmap); });
    await signIn();
    stop();
    expect(new Set(seen)).toEqual(new Set([JMAP_ACCOUNT]));
  });

  it.each(['before it goes back', 'as it goes back'])('keeps a store away that another window is about to bring back for the owner before: %s', async (when) => {
    record(null);
    store.owner = false;
    await whileTimePasses(() => signIn());
    store.owner = true;
    const [target, method] = when === 'before it goes back' ? ['area', store.area] as const : ['moveKey', store.moveKey] as const;
    const spy = vi.spyOn(store, target as 'moveKey').mockImplementationOnce((async (...args: [string, string]) => {
      const answer = await (method as typeof store.moveKey).apply(store, args);
      // Without a turn of its own: the other window has it.
      localStorage.setItem(state.OFFLINE_OWNERS_KEY, JSON.stringify({ [ALICE]: { jmap: OTHER, server: SERVER } }));
      return answer;
    }) as never);
    await offline.settleSetAside();
    spy.mockRestore();
    await offline.settleSetAside();
    expect(await outbox()).toEqual([]);
    expect(asides()).toEqual([[expect.any(String), expect.objectContaining({ count: 1 })]]);
  });

  it.each(['no store', 'a store that never synced'])('goes by the record where there is nothing to ask: %s', async (what) => {
    if (what === 'no store') await store.remove(ALICE);
    else {
      for (const row of (await queue.readQueue(ALICE)).outbox) await queue.removeOutboxEntry(row);
      const area = store.area.bind(store);
      vi.spyOn(store, 'area').mockImplementation((async (id: string, name: string, params?: unknown) => (name === 'mail.session' ? null : area(id, name, params))) as never);
    }
    useAccountTemplatesStore.setState({ personal: { [ALICE]: { ...emptyPartition(), templates: [template('kept')] } } });
    record({ jmap: 'before' });
    await signIn();
    expect(useAccountTemplatesStore.getState().personal[ALICE]).toBeUndefined();
    expect(asides()).toEqual([[expect.any(String), expect.objectContaining({ count: 0, templates: 1 })]]);
    expect(enabled()).toEqual([]);
  });
});

describe('a store that is the account\'s, with another one there by now', () => {
  /** Signed in while the store can't say, and offline mode turned on again. */
  async function withNewStore() {
    record(null);
    store.owner = false;
    const client = await whileTimePasses(() => signIn());
    await offline.enableOffline(ALICE);
    await store.ensureOpen(ALICE);
    store.owner = true;
    return client;
  }

  it('takes its place when nothing unsent is in that one', async () => {
    await withNewStore();
    await offline.settleSetAside();
    expect(asides()).toEqual([]);
    expect(await outbox()).toEqual(['Waiting']);
  });

  it('takes its place though the app reads from that one all the time, and what is asked meanwhile is answered from it', async () => {
    await withNewStore();
    const moveKey = store.moveKey.bind(store);
    const asked: Array<Promise<string[]>> = [];
    vi.spyOn(store, 'moveKey').mockImplementation(async (from, to) => {
      await moveKey(from, to);
      if (from === ALICE) asked.push(outbox());
    });
    await offline.settleSetAside();
    expect(asides()).toEqual([]);
    expect(await outbox()).toEqual(['Waiting']);
    expect(asked).toHaveLength(1);
    expect(await asked[0]).toEqual(['Waiting']);
  });

  it('waits until nothing unsent is in that one, and neither is lost', async () => {
    const client = await withNewStore();
    client.sendEmail.mockRejectedValue(new TypeError('Failed to fetch'));
    await queueOne('Newer');
    await offline.settleSetAside();
    expect(await outbox()).toEqual(['Newer']);
    expect(asides()).toEqual([[expect.any(String), expect.objectContaining({ own: true, count: null, told: 'own' })]]);
    expect(said()).toEqual(['own']);
    client.sendEmail.mockResolvedValue({ scheduled: false, emailId: 'sent', emailSubmissionId: 'sub' });
    await offline.flushAll();
    await vi.waitFor(async () => expect(asides()).toEqual([]));
    expect(await outbox()).toEqual(['Waiting']);
  });

  it('does not wait for the first sync of that one', async () => {
    const client = await withNewStore();
    client.sendEmail.mockRejectedValue(new TypeError('Failed to fetch'));
    await queueOne('Newer');
    await offline.settleSetAside();
    client.sendEmail.mockResolvedValue({ scheduled: false, emailId: 'sent', emailSubmissionId: 'sub' });
    const area = store.area.bind(store);
    vi.spyOn(store, 'area').mockImplementation(((id: string, name: string, params?: unknown) => (name === 'calendar.flush' ? new Promise(() => {}) : area(id, name, params))) as never);
    void offline.flushAll();
    await vi.waitFor(async () => expect(asides()).toEqual([]));
    expect(await outbox()).toEqual(['Waiting']);
  });

  it('waits after all when something is written there right before that one is held', async () => {
    const client = await withNewStore();
    client.sendEmail.mockRejectedValue(new TypeError('Failed to fetch'));
    const hold = store.hold.bind(store);
    vi.spyOn(store, 'hold').mockImplementationOnce(async (account) => { await queueOne('Newer'); return hold(account); });
    await offline.settleSetAside();
    expect(await outbox()).toEqual(['Newer']);
    expect(await Promise.all(asides().map(([id]) => outbox(id)))).toEqual([['Waiting']]);
    client.sendEmail.mockResolvedValue({ scheduled: false, emailId: 'sent', emailSubmissionId: 'sub' });
    await offline.flushAll();
    await vi.waitFor(async () => expect(asides()).toEqual([]));
    expect(await outbox()).toEqual(['Waiting']);
  });

  it('has what is written while the two change places', async () => {
    const client = await withNewStore();
    client.sendEmail.mockRejectedValue(new TypeError('Failed to fetch'));
    const moveKey = store.moveKey.bind(store);
    let written: Promise<unknown> | undefined;
    vi.spyOn(store, 'moveKey').mockImplementationOnce(async (from, to) => { await moveKey(from, to); written = queueOne('Newer'); });
    await offline.settleSetAside();
    await written;
    expect(asides()).toEqual([]);
    expect(await outbox()).toEqual(['Waiting', 'Newer']);
  });

  it('is a question again when somebody else signs in', async () => {
    await withNewStore();
    await queueOne('Newer');
    await offline.settleSetAside();
    expect(state.isUndecided(ALICE)).toBe(false);
    store.owner = false;
    await whileTimePasses(() => signIn({ jmap: OTHER }));
    expect(asides().map(([, { own }]) => own)).toEqual([undefined, undefined]);
    store.owner = true;
    await offline.settleSetAside();
    expect(asides().map(([, { own, unsure, count }]) => ({ own, unsure, count }))).toEqual([{ count: 1 }, { count: 1 }]);
  });
});

describe('the list of accounts as another window left it', () => {
  // This window sits on the sign-in page: it read the list before the other one changed it.
  const notHeard = () => state.useOfflineStore.setState({ enabled: [], choices: {}, health: {} });

  it('says whether anybody still keeps mail here when an account goes', async () => {
    state.writeEnabled([BOB]);
    await queueOne('Later', BOB);
    notHeard();
    await offline.wipeAccount(ALICE);
    expect(state.readEnabled()).toEqual([BOB]);
    expect(await outbox(BOB)).toEqual(['Later']);
  });

  it('says what a removal would lose, and that the account is one that waits', async () => {
    notHeard();
    expect(await offline.unsentForWipe('all')).toBe(1);
    expect(await offline.unsentCount(ALICE)).toMatchObject({ messages: 1 });
    state.clearEvicted(ALICE);
    state.markEvicted(ALICE);
    expect(state.isEvicted(ALICE)).toBe(true);
  });

  it('keeps what the other accounts chose', async () => {
    state.writeChoice(BOB, { on: true, days: 7 });
    state.writeHealth(BOB, { pending: 2 });
    notHeard();
    state.writeChoice(ALICE, { on: true });
    state.writeHealth(ALICE, { pending: 1 });
    state.forgetAccountState(ALICE);
    expect(state.readStoredChoices()).toEqual({ [BOB]: { on: true, days: 7 } });
    expect(state.readStoredHealth()).toEqual({ [BOB]: { pending: 2 } });
  });

  it('is this page\'s own while the browser would not store it', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    expect(state.writeEnabled([ALICE, BOB])).toBe(false);
    expect(state.readEnabled()).toEqual([ALICE, BOB]);
    vi.mocked(Storage.prototype.setItem).mockRestore();
    state.changeEnabled((list) => list.filter((id) => id !== ALICE));
    expect(JSON.parse(localStorage.getItem(state.OFFLINE_ACCOUNTS_KEY)!)).toEqual([BOB]);
  });
});

describe('an organisation that allows no mail on the device', () => {
  const FORBIDS = { ...DEFAULT_POLICY, organisation: { devices: { noOffline: true } } };
  /** For everyone but this domain. */
  const FORBIDS_OTHERS = { ...FORBIDS, scopes: [{ id: 'd', label: 'D', match: { domains: ['example.org'] }, policy: { organisation: { devices: { noOffline: false } } } }] };
  const policy = async (rawPolicy: object, source = 'server') => {
    const [{ usePolicyStore }, { resolvePolicy }] = [await import('@/stores/policy-store'), await import('@/lib/admin/policy-scopes')];
    usePolicyStore.setState({ rawPolicy, policy: resolvePolicy(rawPolicy as never, usePolicyStore.getState().subject).policy, source } as never);
  };
  /** The end of a sign-in: who it is, and with which groups. */
  const known = async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    (await import('@/stores/policy-store')).usePolicyStore.getState().setPolicySubject({ email: 'alice@example.org', groups: [] });
  };
  let stop = () => {};
  beforeEach(async () => {
    (await import('@/stores/policy-store')).usePolicyStore.setState({ subject: null, subjectPending: false, partial: false } as never);
    // It waits for the sign-in that comes.
    useAccountStore.setState({ accounts: [{ ...entry(ALICE, 0), serverUrl: SERVER, awaitingSignIn: true }] } as never);
    keepRescuedDraft({ composerLogin: ALICE, subject: 'Draft' } as never);
  });
  afterEach(() => stop());
  /** Offline mode starts with the app: on the sign-in page, what applies to everyone would have been carried out before. */
  const signInAndStart = async () => {
    const client = await signIn({ key: 'k1' });
    stop = offline.startOfflineMode();
    return client;
  };

  it('has the account\'s own store deleted as any other, once somebody is there to hear of it', async () => {
    await policy(FORBIDS);
    const from = Date.now();
    await signInAndStart();
    // It holds nobody up, and what lies beside it is back.
    expect(Date.now() - from).toBeLessThan(3_000);
    expect(rescuedDraftsOf(ALICE)).toBe(1);
    expect(state.isUndecided(ALICE)).toBe(false);
    expect(await outbox(asides()[0][0])).toEqual(['Waiting']);
    expect(told).toEqual([]);
    useAccountStore.setState({ accounts: [{ ...entry(ALICE, 0), serverUrl: SERVER }] } as never);
    await known();
    await vi.waitFor(() => expect(told.map(({ kind }) => kind)).toEqual(expect.arrayContaining(['forbidden', 'lost'])));
    expect(told).toContainEqual({ kind: 'lost', subjects: ['Waiting'] });
    await vi.waitFor(() => expect(store.has(ALICE)).toBe(false));
    expect(asides()).toEqual([]);
    expect(state.readEnabled()).toEqual([]);
    expect(rescuedDraftsOf(ALICE)).toBe(1);
    // The next sign-in is compared with this one.
    expect(state.storeOwner(ALICE)?.key).toBe('k1');
  });

  it('but allows it to this account, is heard before anything is deleted', async () => {
    await policy(FORBIDS_OTHERS);
    await signInAndStart();
    expect(await outbox(asides()[0][0])).toEqual(['Waiting']);
    useAccountStore.setState({ accounts: [{ ...entry(ALICE, 0), serverUrl: SERVER }] } as never);
    await known();
    await vi.waitFor(() => expect(asides()).toEqual([]));
    expect(await outbox()).toEqual(['Waiting']);
    expect(enabled()).toEqual([ALICE]);
    expect(told).toEqual([]);
  });

  it('is heard for an account that is not the one on screen as soon as its groups are known', async () => {
    const { resetAccountSubjects } = await import('@/lib/org/account-subjects');
    resetAccountSubjects();
    await policy(FORBIDS);
    let answer = (_types: object) => {};
    const groups = new Promise<object>((resolve) => { answer = resolve; });
    const client = Object.assign(clientOf({ key: 'k1' }), {
      getSharedAccounts: () => [{ id: 'g', name: 'team@example.org', isPrimary: false }], getAccountInfo: () => ({ isPersonal: false }), getPrincipalTypes: () => groups,
    });
    await state.checkStoreOwner(ALICE, client, SERVER);
    useAccountStore.setState({ accounts: [ALICE, BOB].map((id, slot) => ({ ...entry(id, slot), serverUrl: SERVER })) } as never);
    clients.set(ALICE, client as never);
    clients.set(BOB, clientOf() as never);
    useAuthStore.setState({ client: clients.get(BOB) as never, activeAccountId: BOB, isAuthenticated: true } as never);
    stop = offline.startOfflineMode();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await outbox(asides()[0][0])).toEqual(['Waiting']);
    answer({ g: 'group' });
    await vi.waitFor(() => expect(told.map(({ kind }) => kind)).toContain('forbidden'));
    await vi.waitFor(() => expect(store.has(ALICE)).toBe(false));
    expect(asides()).toEqual([]);
  });

  it('is carried out at once, also where offline mode has not started yet', async () => {
    await policy(FORBIDS);
    await signIn({ key: 'k1' });
    useAccountStore.setState({ accounts: [{ ...entry(ALICE, 0), serverUrl: SERVER }] } as never);
    await known();
    await offline.settleSetAside();
    await vi.waitFor(() => expect(store.has(ALICE)).toBe(false));
    expect(told.map(({ kind }) => kind)).toContain('forbidden');
  });

  it('is waited for while its word is not in', async () => {
    await policy(FORBIDS, 'fallback');
    await signInAndStart();
    await known();
    await offline.settleSetAside();
    expect(await outbox(asides()[0][0])).toEqual(['Waiting']);
    await policy(DEFAULT_POLICY);
    await vi.waitFor(() => expect(asides()).toEqual([]));
    expect(await outbox()).toEqual(['Waiting']);
  });

  it('and one that waits for it is deleted alone', async () => {
    await policy(FORBIDS);
    await signInAndStart();
    const drops = vi.spyOn(vault, 'dropSealed');
    await offline.dropSetAside(asides()[0][0]);
    expect(asides()).toEqual([]);
    expect([leaveDrive.mock.calls.length, drops.mock.calls.length]).toEqual([0, 0]);
    expect(rescuedDraftsOf(ALICE)).toBe(1);
  });
});

describe('turning offline mode on with a store there all the same', () => {
  // The browser lost the list and the record. A store opened under the id is handed the session of whoever is signed in.
  const loseList = () => {
    state.writeEnabled([]);
    record(null);
  };

  it.each([[OTHER, [], 1], [JMAP_ACCOUNT, ['Waiting'], 0]] as const)('goes on with it only for its owner: %s', async (jmap, waiting, left) => {
    loseList();
    await signIn({ jmap });
    await offline.enableOffline(ALICE);
    expect(await outbox()).toEqual(waiting);
    expect(asides()).toHaveLength(left);
    expect(enabled()).toEqual([ALICE]);
  });

  it('is one turn for the other windows: none asks whose the store is before it has moved', async () => {
    loseList();
    const locks = installFakeLocks();
    await haveStore({ key: 'k1' });
    const client = await signIn({ key: 'k2' });
    const move = store.moveKey.bind(store);
    let other: Promise<void> | null = null;
    vi.spyOn(store, 'moveKey').mockImplementationOnce(async (from, to) => {
      other = offline.settleSetAside();
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
      await move(from, to);
    });
    await offline.enableOffline(ALICE);
    await other;
    await offline.settleSetAside();
    await offline.flushAll();
    locks.uninstall();
    expect(client.sendEmail).not.toHaveBeenCalled();
    expect(await outbox()).toEqual([]);
    expect(asides()).toEqual([[expect.any(String), expect.objectContaining({ count: 1 })]]);
  });

  it('leaves alone what lies beside it, which is of whoever is signed in', async () => {
    loseList();
    await haveStore({ key: 'k1' });
    await signIn({ key: 'k2' });
    keepRescuedDraft({ composerLogin: ALICE, subject: 'Draft' } as never);
    useAccountTemplatesStore.setState({ personal: { [ALICE]: { ...emptyPartition(), templates: [template('mine')], serverVersions: { mine: '1' } } } });
    vi.spyOn(store, 'close').mockImplementationOnce(async () => { throw new Error('No answer'); });
    const drops = vi.spyOn(vault, 'dropSealed');
    await offline.enableOffline(ALICE);
    expect(asides()).toEqual([[expect.any(String), expect.objectContaining({ open: true, alone: true })]]);
    expect(state.isUndecided(ALICE)).toBe(false);
    // Cut short there, a start goes on with it, and it is still only the store.
    const held: boolean[] = [];
    const stop = state.useOfflineStore.subscribe(() => held.push(state.isUndecided(ALICE)));
    await state.checkStoreOwner(ALICE, clientOf({ key: 'k2' }), SERVER, { kept: true });
    stop();
    expect(held).not.toContain(true);
    await offline.settleSetAside();
    expect(asides()).toEqual([[expect.any(String), expect.objectContaining({ count: 1, templates: 0 })]]);
    expect([leaveDrive.mock.calls.length, drops.mock.calls.length]).toEqual([0, 0]);
    expect(state.loginsToForget(BOB)).toEqual([]);
    expect(rescuedDraftsOf(ALICE)).toBe(1);
    expect(useAccountTemplatesStore.getState().personal[ALICE].templates).toHaveLength(1);
  });

  it('twice at once makes one store, and sets none aside', async () => {
    await store.remove(ALICE);
    loseList();
    installFakeLocks();
    await signIn();
    const moves = vi.spyOn(store, 'moveKey');
    // The browser takes a moment to say, and the first call has made its store by then.
    const has = store.hasStore.bind(store);
    vi.spyOn(store, 'hasStore').mockImplementation(((id: string) => new Promise((resolve) => { setTimeout(() => resolve(has(id)), 20); })) as never);
    await Promise.all([offline.enableOffline(ALICE), offline.enableOffline(ALICE), offline.enableOffline(ALICE)]);
    expect(moves).not.toHaveBeenCalled();
    expect(enabled()).toEqual([ALICE]);
    Reflect.deleteProperty(navigator, 'locks');
  });

  it.each<[string, () => void]>([
    ['be put on the list', () => {
      const set = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
        if (key === state.OFFLINE_SET_ASIDE_KEY) throw new DOMException('full', 'QuotaExceededError');
        set.call(this, key, value);
      });
    }],
    ['be moved', () => vi.spyOn(store, 'moveKey').mockRejectedValue(new Error('no'))],
    ['be closed', () => vi.spyOn(store, 'close').mockImplementation(async (id) => { if (id === ALICE) throw new Error('No answer'); })],
  ])('leaves it off when the store there cannot %s, and gets there at the next start', async (_what, fail) => {
    loseList();
    const client = await signIn({ key: 'k1' });
    fail();
    await offline.enableOffline(ALICE);
    expect(enabled()).toEqual([]);
    expect(told.map(({ kind }) => kind)).toContain('store-unavailable');
    await offline.flushAll();
    expect(client.sendEmail).not.toHaveBeenCalled();
    vi.mocked(Storage.prototype.setItem).mockRestore?.();
    vi.mocked(store.moveKey).mockRestore?.();
    vi.mocked(store.close).mockRestore?.();
    await state.checkStoreOwner(ALICE, client, SERVER, { kept: true });
    await offline.settleSetAside();
    await offline.enableOffline(ALICE);
    expect(await outbox()).toEqual(['Waiting']);
    expect(asides()).toEqual([]);
  });
});

describe('a kept sign-in', () => {
  // A server that still takes it means the same account by it.
  it.each<[string, Partial<state.StoreOwner> | null, Session]>([
    ['no record, as from an older version', null, { key: 'k1' }],
    ['a server with other ids by now, such as a Legacy Proxy with a new data folder', {}, { jmap: OTHER }],
    ['another spelling of the address', {}, { server: `${SERVER}/jmap` }],
  ])('moves nothing: %s', async (_case, known, now) => {
    record(known);
    const client = clientOf(now);
    await state.checkStoreOwner(ALICE, client, now.server ?? SERVER, { kept: true });
    expect(asides()).toEqual([]);
    expect(enabled()).toEqual([ALICE]);
    expect(state.storeIsOf(ALICE, client)).toBe(true);
  });

  it('has the copies fetched anew when the server has another key, and leaves what is unsent', async () => {
    record({ key: 'k1' });
    const area = vi.spyOn(store, 'area');
    await state.checkStoreOwner(ALICE, clientOf({ key: 'k2' }), SERVER, { kept: true });
    await vi.waitFor(() => expect(state.storeOwner(ALICE)).toEqual(expect.objectContaining({ key: 'k2' })));
    await vi.waitFor(() => expect(state.storeOwner(ALICE)?.renew).toBeUndefined());
    expect(area).toHaveBeenCalledWith(ALICE, 'store.renewCopies');
    expect(await outbox()).toEqual(['Waiting']);
  });
});

describe('a client', () => {
  it('gets at the store only once it was checked, and while it is signed in as the same', async () => {
    const session: Session = { key: 'k1' };
    record({ key: 'k1' });
    const client = clientOf(session);
    clients.set(ALICE, client as never);
    expect(offline.accountForClient(client as never)).toBeNull();
    await state.checkStoreOwner(ALICE, client, SERVER);
    expect(offline.accountForClient(client as never)).toBe(ALICE);
    expect(state.storeIsOf(BOB, client)).toBe(false);
    session.key = 'k2';
    expect(offline.accountForClient(client as never)).toBeNull();
  });

  it('of a pop-out goes by what the main windows say', () => {
    record({ key: 'k1' });
    const [same, other] = [clientOf({ key: 'k1' }), clientOf({ key: 'k2' })];
    for (const client of [same, other]) state.trustClient(ALICE, client);
    expect([same, other].map((client) => state.storeIsOf(ALICE, client))).toEqual([true, false]);
    expect(state.storeOwner(ALICE)?.key).toBe('k1');
    // An older version notes no key, and doesn't look at it either.
    record({});
    expect(state.storeIsOf(ALICE, same)).toBe(false);
  });

  it('is no longer the store\'s once another window signed in as somebody else', async () => {
    const client = await signIn();
    record({ jmap: OTHER });
    await offline.flushAll();
    expect(client.sendEmail).not.toHaveBeenCalled();
  });

  it('goes by what this page checked when the browser would not store it', async () => {
    record({ jmap: 'before' });
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key: string) => { if (key === state.OFFLINE_OWNERS_KEY) throw new DOMException('full', 'QuotaExceededError'); });
    const client = clientOf();
    await state.checkStoreOwner(ALICE, client, SERVER, { kept: true });
    expect(state.storeIsOf(ALICE, client)).toBe(true);
    full.mockRestore();
    state.forgetStoreOwners(() => true);
  });

  it('sends what waits when the store is its own', async () => {
    const client = await signIn();
    await offline.flushAll();
    expect(client.sendEmail).toHaveBeenCalledTimes(1);
  });
});

const template = (id: string) => ({ id, name: id, subject: '', body: '', category: '', isFavorite: false, createdAt: '1', updatedAt: '1' });

describe('what is kept beside the store', () => {
  let pluginKey: (account: string) => string;
  const bell = { id: 'b1', time: 1, level: 'info' as const, title: 'A file', body: '', read: false };

  beforeEach(async () => {
    const { pluginStoragePrefix } = await import('@/lib/plugin-sandbox/storage-scope');
    pluginKey = (account) => `${pluginStoragePrefix('x', account)}color`;
    useAccountTemplatesStore.setState({ personal: { [ALICE]: { ...emptyPartition(), templates: [template('kept'), template('sent')], serverVersions: { sent: '1' } } } });
    localStorage.setItem(pluginKey(ALICE), '1');
    localStorage.setItem('files-favorites-by-login', JSON.stringify({ [ALICE]: ['Plans'] }));
    localStorage.setItem('bulwark.trashOrigin.v2', JSON.stringify([[ALICE, 'a', 'm1', 'f1']]));
    sessionStorage.setItem('bulwark.heldAnswers', JSON.stringify([{ key: 'h', sendAt: '', answer: {}, sent: { emailId: 'e', login: ALICE } }]));
    keepRescuedDraft({ composerLogin: ALICE, subject: 'Draft' } as never);
    useProTabStore.getState().openEmailTab({ emailId: 'm1', clientAccountId: ALICE, title: 'Letter' } as never);
    useNotificationCenterStore.setState({ entries: [bell] });
  });
  const seen = () => ({
    templates: useAccountTemplatesStore.getState().personal[ALICE]?.templates.length ?? 0,
    drafts: rescuedDraftsOf(ALICE),
    plugin: localStorage.getItem(pluginKey(ALICE)),
    starred: JSON.parse(localStorage.getItem('files-favorites-by-login') ?? '{}')[ALICE],
    trash: (JSON.parse(localStorage.getItem('bulwark.trashOrigin.v2') ?? '[]') as string[][]).filter(([login]) => login === ALICE).length,
    answers: (JSON.parse(sessionStorage.getItem('bulwark.heldAnswers') ?? '[]') as Array<{ sent: { login: string } }>).filter(({ sent }) => sent.login === ALICE).length,
    tabs: useProTabStore.getState().tabs.filter((tab) => tab.kind === 'email').length,
    bell: useNotificationCenterStore.getState().entries.length,
  });
  const NOTHING = { templates: 0, drafts: 0, plugin: null, starred: undefined, trash: 0, answers: 0, tabs: 0, bell: 0 };

  it('is out of sight while nobody can say whose it is, and comes back with the store', async () => {
    const before = seen();
    expect(before).toEqual({ templates: 2, drafts: 1, plugin: '1', starred: ['Plans'], trash: 1, answers: 1, tabs: 1, bell: 1 });
    record(null);
    store.owner = false;
    await whileTimePasses(() => signIn());
    expect(seen()).toEqual(NOTHING);
    expect(state.isUndecided(ALICE)).toBe(true);
    store.owner = true;
    await offline.settleSetAside();
    expect(seen()).toEqual(before);
    expect(state.isUndecided(ALICE)).toBe(false);
    expect(leaveDrive).not.toHaveBeenCalled();
  });

  it('of another owner goes, but for what is unsent, and takes nothing of who is signed in', async () => {
    record(null);
    store.owner = false;
    await whileTimePasses(() => signIn({ jmap: OTHER }));
    localStorage.setItem(pluginKey(ALICE), '2');
    store.owner = true;
    await offline.settleSetAside();
    expect(seen()).toEqual({ ...NOTHING, plugin: '2' });
    const [id] = asides()[0];
    expect(localStorage.getItem(pluginKey(id))).toBeNull();
    expect(useAccountTemplatesStore.getState().personal[id].templates.map((entry) => entry.id)).toEqual(['kept']);
    expect(offline.waitingSetAside(asides())).toEqual({ messages: 2, changes: 1 });
    expect(leaveDrive).toHaveBeenCalledWith(ALICE);
    await offline.dropSetAside(id);
    expect(useAccountTemplatesStore.getState().personal).toEqual({});
    expect(rescuedDraftsOf(id)).toBe(0);
  });

  it('of another server\'s owner is held until it is cleared, also with a store that does not open', async () => {
    record({ key: 'k1' });
    store.failArea = () => true;
    let undecided: boolean | null = null;
    leaveDrive.mockImplementationOnce(async () => { undecided = state.isUndecided(ALICE); });
    await signIn({ key: 'k2' });
    expect(undecided).toBe(true);
    expect(state.isUndecided(ALICE)).toBe(false);
    expect(state.loginsToForget(BOB)).toEqual([ALICE]);
    expect(seen()).toEqual(NOTHING);
    // Once: by the next look it is the new owner's.
    localStorage.setItem(pluginKey(ALICE), '2');
    await offline.settleSetAside();
    expect(leaveDrive).toHaveBeenCalledTimes(1);
    expect(asides()).toEqual([[expect.any(String), expect.objectContaining({ count: null })]]);
    store.failArea = null;
    await offline.settleSetAside();
    expect(asides()).toEqual([[expect.any(String), expect.objectContaining({ count: 1 })]]);
  });

  it('is gone too where only a list names it: whose groups were confirmed, and the tabs another window keeps', async () => {
    localStorage.setItem('bulwark-confirmed-groups-v1', JSON.stringify([[ALICE, 'group@example.org', true, 1], [BOB, 'group@example.org', true, 1]]));
    const tab = (id: string, login: string) => ({ id, kind: 'email', labelKey: '', title: '', closeable: true, paneId: 'main', emailData: { emailId: id, clientAccountId: login } });
    localStorage.setItem('pro-tabs', JSON.stringify({ state: { tabs: [tab('m2', ALICE), tab('m3', BOB)] }, version: 5 }));
    useProTabStore.getState().closeLoginTabs(ALICE);
    localStorage.setItem('pro-tabs', JSON.stringify({ state: { tabs: [tab('m2', ALICE), tab('m3', BOB)] }, version: 5 }));
    record(null);
    store.owner = false;
    await whileTimePasses(() => signIn());
    expect(JSON.parse(localStorage.getItem('bulwark-confirmed-groups-v1')!)).toEqual([[BOB, 'group@example.org', true, 1]]);
    expect((JSON.parse(localStorage.getItem('pro-tabs')!) as { state: { tabs: Array<{ id: string }> } }).state.tabs.map(({ id }) => id)).toEqual(['m3']);
    store.owner = true;
    await offline.settleSetAside();
    expect(useProTabStore.getState().tabs.map(({ id }) => id)).toContain('m2');
  });

  it.each([
    ['its own', ALICE, 0, 2],
    ["another login's", BOB, 1, 1],
  ])('has a reply typed on a notification that no page took: %s', async (_whose, login, left, drafts) => {
    const { pendingReplyKey } = await import('@/lib/pwa-notify/worker-state');
    const { loginFingerprint } = await import('@/lib/pwa-notify/login-fingerprint');
    const named = await loginFingerprint(SERVER, login.split('@mail')[0]);
    const cached = new Map([[pendingReplyKey(window.location.origin), JSON.stringify({ emailId: 'e1', text: 'On my way', login: named, at: Date.now() })]]);
    vi.stubGlobal('caches', { delete: async () => true, open: async () => ({ match: async (key: string) => (cached.has(key) ? new Response(cached.get(key)) : undefined), delete: async (key: string) => cached.delete(key) }) });
    await signIn({ jmap: OTHER });
    await offline.settleSetAside();
    expect(cached.size).toBe(left);
    expect(rescuedDraftsOf(asides()[0][0])).toBe(drafts);
  });
});

describe('a full browser storage', () => {
  const used = () => Object.keys(localStorage).reduce((sum, key) => sum + key.length + localStorage.getItem(key)!.length, 0);
  /** Takes `room` characters more than there are now. */
  const fillUp = (room: number) => {
    const limit = used() + room;
    const set = Storage.prototype.setItem;
    return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      const before = this.getItem(key);
      if (this === localStorage && used() + value.length - (before === null ? -key.length : before.length) > limit) throw new DOMException('full', 'QuotaExceededError');
      set.call(this, key, value);
    });
  };
  let pluginKey: string;
  beforeEach(async () => {
    const { pluginStoragePrefix } = await import('@/lib/plugin-sandbox/storage-scope');
    pluginKey = `${pluginStoragePrefix('x', ALICE)}notes`;
    await haveStore({ key: 'k1' });
    localStorage.setItem(pluginKey, 'n'.repeat(3_000));
    useAccountTemplatesStore.setState({ personal: { [ALICE]: { ...emptyPartition(), templates: [template('kept')] } } });
  });

  it('gives up what the app gets again by itself, and the account has everything back', async () => {
    localStorage.setItem('email-snapshot', JSON.stringify({ account: BOB, list: 'x'.repeat(2_000) }));
    fillUp(20);
    await signIn({ key: 'k1' });
    expect(localStorage.getItem('email-snapshot')).toBeNull();
    expect(enabled()).toEqual([ALICE]);
    expect(await outbox()).toEqual(['Waiting']);
    expect(asides()).toEqual([]);
    expect(localStorage.getItem(pluginKey)).toHaveLength(3_000);
    expect(useAccountTemplatesStore.getState().personal[ALICE].templates).toHaveLength(1);
  });

  /** No room for anything that goes under the id of what is set aside. */
  const refuse = (what: RegExp) => {
    const set = Storage.prototype.setItem;
    return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (this === localStorage && what.test(key) && `${key}${value}`.includes('aside')) throw new DOMException('full', 'QuotaExceededError');
      set.call(this, key, value);
    });
  };

  it.each<[string, () => { mockRestore: () => void }]>([
    ['the list', () => fillUp(20)], ['a plugin\'s values', () => refuse(/^plugin:/)], ['a list by login', () => refuse(/^files-/)], ['templates', () => refuse(/templates/)],
  ])('with nothing to give up says so, keeps everything, and goes on once there is room: %s', async (_what, fill) => {
    localStorage.setItem('files-favorites-by-login', JSON.stringify({ [ALICE]: ['Plans'] }));
    const full = fill();
    await expect(signIn({ key: 'k1' })).rejects.toThrow(state.STORAGE_FULL);
    expect(state.storeOwner(ALICE)?.key).toBeUndefined();
    full.mockRestore();
    await signIn({ key: 'k1' });
    expect(await outbox()).toEqual(['Waiting']);
    expect(asides()).toEqual([]);
    expect(localStorage.getItem(pluginKey)).toHaveLength(3_000);
    expect(JSON.parse(localStorage.getItem('files-favorites-by-login')!)).toEqual({ [ALICE]: ['Plans'] });
    expect(useAccountTemplatesStore.getState().personal[ALICE].templates).toHaveLength(1);
  });

  it('that does not take the list of accounts leaves a store that came back to be found at the next start', async () => {
    const set = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === state.OFFLINE_ACCOUNTS_KEY) throw new DOMException('full', 'QuotaExceededError');
      set.call(this, key, value);
    });
    await whileTimePasses(() => signIn({ key: 'k1' }));
    expect(asides()).toEqual([[expect.any(String), expect.objectContaining({ open: true })]]);
    full.mockRestore();
    // The next page only knows what is stored.
    state.writeEnabled([]);
    await state.checkStoreOwner(ALICE, clientOf({ key: 'k1' }), SERVER, { kept: true });
    await offline.settleSetAside();
    expect(state.readEnabled()).toEqual([ALICE]);
    expect(await outbox()).toEqual(['Waiting']);
    expect(asides()).toEqual([]);
  });

  it('holds nobody up for lists alone, and leaves none of them to somebody else', async () => {
    await store.remove(ALICE);
    state.writeEnabled([]);
    useAccountTemplatesStore.setState({ personal: {} });
    localStorage.setItem('files-favorites-by-login', JSON.stringify({ [ALICE]: ['Plans'], [BOB]: ['Trips'] }));
    refuse(/^files-|set-aside/);
    await signIn({ jmap: OTHER });
    expect(JSON.parse(localStorage.getItem('files-favorites-by-login')!)).toEqual({ [BOB]: ['Trips'] });
    expect(localStorage.getItem(pluginKey)).toBeNull();
    expect(asides()).toEqual([]);
    expect(state.useOfflineStore.getState().setAside).toEqual({});
  });
});

describe('the stores of the other accounts', () => {
  it('do not hold a sign-in up, and remove nothing through it until they have forgotten its old drafts', async () => {
    state.writeEnabled([ALICE, BOB]);
    localStorage.setItem(state.OFFLINE_OWNERS_KEY, JSON.stringify({ [ALICE]: { jmap: JMAP_ACCOUNT, server: SERVER }, [BOB]: { jmap: JMAP_ACCOUNT, server: SERVER } }));
    await signIn({}, BOB);
    const noteOld = () => store.area(BOB, 'drafts.noteElsewhere', { localId: 'gone', login: ALICE, id: 'old' });
    await noteOld();
    const area = store.area.bind(store);
    const stuck = vi.spyOn(store, 'area').mockImplementation(((id: string, name: string, params?: unknown) => (id === BOB ? new Promise(() => {}) : area(id, name, params))) as never);
    const client = await signIn({ jmap: OTHER });
    await offline.settleSetAside();
    expect(asides()).toEqual([[expect.any(String), expect.objectContaining({ count: 1 })]]);
    stuck.mockRestore();
    store.failArea = (name) => name === 'drafts.forgetElsewhere';
    await offline.flushAll();
    expect(state.loginsToForget(BOB)).toEqual([ALICE]);
    store.failArea = null;
    await offline.flushAll();
    expect(client.requestNetworkOnly).not.toHaveBeenCalled();
    expect(state.loginsToForget(BOB)).toEqual([]);
    // One noted since then is the new owner's.
    await noteOld();
    await offline.flushAll();
    expect(client.requestNetworkOnly).toHaveBeenCalled();
  });
});

describe('what was set aside', () => {
  it.each([['the same login', ALICE], ['another login of theirs', BOB]])('comes back to its owner at their next sign-in, with %s', async (_what, account) => {
    await signIn({ jmap: OTHER });
    expect(asides()).toHaveLength(1);
    expect(await outbox()).toEqual([]);
    await state.checkStoreOwner(account, clientOf({}, true), SERVER);
    expect(asides()).toEqual([]);
    expect(await outbox(account)).toEqual(['Waiting']);
    expect(enabled()).toEqual([account]);
  });

  it('comes back after more than one other sign-in', async () => {
    await signIn({ jmap: OTHER });
    await signIn({ jmap: 'yy' });
    await signIn();
    expect(asides()).toEqual([]);
    expect(await outbox()).toEqual(['Waiting']);
  });

  it('stays away from another login with the same id where the server names no owner', async () => {
    await signIn({ jmap: OTHER });
    await state.checkStoreOwner(BOB, clientOf(), SERVER);
    expect(asides()).toMatchObject([[expect.any(String), { account: ALICE, count: 1 }]]);
    expect(await outbox(BOB)).toEqual([]);
  });

  it('stays away from the same id on another server', async () => {
    await signIn({ jmap: OTHER });
    await state.checkStoreOwner(BOB, clientOf({ server: 'https://other.example.org' }, true), 'https://other.example.org');
    expect(asides()).toMatchObject([[expect.any(String), { account: ALICE, count: 1 }]]);
  });

  it('and is the account\'s own is deleted alone', async () => {
    record(null);
    store.owner = false;
    await whileTimePasses(() => signIn());
    state.writeEnabled([ALICE]);
    await queueOne('Newer');
    store.owner = true;
    await offline.settleSetAside();
    expect(asides()).toEqual([[expect.any(String), expect.objectContaining({ own: true })]]);
    const drops = vi.spyOn(vault, 'dropSealed');
    await offline.dropSetAside(asides()[0][0]);
    expect(asides()).toEqual([]);
    expect([leaveDrive.mock.calls.length, drops.mock.calls.length]).toEqual([0, 0]);
    expect(await outbox()).toEqual(['Newer']);
  });

  it('and is deleted while it is still looked at lets go of the drive first', async () => {
    record({ key: 'k1' });
    store.failArea = (name) => name === 'mail.session';
    await whileTimePasses(() => signIn({ jmap: OTHER, key: 'k1' }));
    expect(state.isUndecided(ALICE)).toBe(true);
    leaveDrive.mockImplementationOnce(async () => { expect(state.isUndecided(ALICE)).toBe(true); });
    await offline.dropSetAside(asides()[0][0]);
    expect(leaveDrive).toHaveBeenCalledWith(ALICE);
    expect(asides()).toEqual([]);
  });

  const setAside = async () => {
    await signIn({ jmap: OTHER });
    await offline.settleSetAside();
    return asides()[0]?.[0];
  };

  it('is told once, by number only', async () => {
    await setAside();
    await offline.settleSetAside();
    expect(told.filter((notice) => notice.kind === 'set-aside')).toEqual([{ kind: 'set-aside', state: 'kept', waiting: { messages: 1, changes: 0 } }]);
  });

  it('stays for calendar and contact edits alone, and counts them', async () => {
    for (const row of (await queue.readQueue(ALICE)).outbox) await queue.removeOutboxEntry(row);
    const db = store.dbs.get(ALICE)!;
    db.run("INSERT INTO calendar_pending (jmap, record_id, kind, patch, queued_at) VALUES (?, 'e1', 'update', '{}', 0)", [JMAP_ACCOUNT]);
    db.run("INSERT INTO contact_pending (jmap, id, op, queued_at) VALUES (?, 'c1', 'destroy', 0)", [JMAP_ACCOUNT]);
    await setAside();
    expect(offline.waitingSetAside(asides())).toEqual({ messages: 0, changes: 2 });
    expect(db.all('SELECT id FROM contact_pending')).toHaveLength(1);
  });

  it('goes without a word when nothing unsent is in it', async () => {
    for (const row of (await queue.readQueue(ALICE)).outbox) await queue.removeOutboxEntry(row);
    await setAside();
    expect(said()).toEqual([]);
    expect(asides()).toEqual([]);
    expect(store.removed).toEqual([expect.stringMatching(/^aside:/)]);
  });

  it('is not all a sign-out leaves: the drafts of an account that waits for a sign-in stay with its store', () => {
    for (const login of [ALICE, BOB]) keepRescuedDraft({ composerLogin: login, subject: 'Draft' } as never);
    clearRescuedDrafts({ keepSetAside: true });
    expect([ALICE, BOB].map(rescuedDraftsOf)).toEqual([1, 0]);
    clearRescuedDrafts();
    expect(rescuedDraftsOf(ALICE)).toBe(0);
  });

  it('outlives a sign-out of the account, with the drafts no page could save', async () => {
    keepRescuedDraft({ composerLogin: ALICE } as never);
    const id = await setAside();
    const { purgeSignedOutData } = await import('@/lib/sign-out-cleanup');
    await offline.wipeAccount(ALICE);
    purgeSignedOutData({ keepLocalStore: state.storeHasWaiting() });
    expect(asides().map(([aside]) => aside)).toEqual([id]);
    expect(await outbox(id)).toEqual(['Waiting']);
    expect(rescuedDraftsOf(id)).toBe(1);
  });

  it('has the messages and drafts, and nothing the server has', async () => {
    const db = store.dbs.get(ALICE)!;
    db.run("INSERT INTO sync_state (jmap, type, updated_at) VALUES (?, 'Email', 0)", [JMAP_ACCOUNT]);
    db.run("INSERT INTO outbox_patch (jmap, type, record_id, op, patch, seq, queued_at) VALUES (?, 'Email', 'm1', 'update', '{}', 1, 0)", [JMAP_ACCOUNT]);
    const id = await setAside();
    expect(db.all('SELECT * FROM sync_state')).toEqual([]);
    expect(db.all('SELECT * FROM outbox_patch')).toEqual([]);
    expect(await outbox(id)).toEqual(['Waiting']);
  });
});
