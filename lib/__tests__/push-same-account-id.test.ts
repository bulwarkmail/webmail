import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { EmailPushConfig, PushSubscription as JmapPushSubscription } from '@/lib/jmap/core/push-subscriptions';
import { jmapSetError } from '@/lib/jmap/core/errors';
import {
  disableWebPush,
  dropAllWebPushRegistrations,
  dropWebPushRegistrationForLogin,
  enableWebPush,
  endWebPushForSignOut,
  flushPendingRelayDeletes,
  hasStoredPushSubscription,
  isWebPushEnabled,
  listPushDevices,
  PENDING_RELAY_DELETES_KEY,
  resetWebPushResyncState,
  resyncWebPush,
} from '@/lib/web-push';
import {
  keepRelayRegistration,
  readRelayRegistrations,
  relayRegistrationsKey,
} from '@/lib/pwa-notify/worker-state';
import { purgeSignedOutData } from '@/lib/sign-out-cleanup';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { holdClient } from '@/stores/auth/connected-clients';
import { FakeCaches, loadWorker } from './sw-harness';

// Two logins on two servers that both assign the bare JMAP account id "a"
// (normal on Stalwart, where small sequential ids start at "a").

const RELAY = 'https://relay.example';
const SERVER_ONE = 'https://one.example';
const SERVER_TWO = 'https://two.example';
const LOGIN_A = 'alice@one.example@one.example';
const LOGIN_B = 'bob@two.example@two.example';
const SHARED_JMAP_ID = 'a';
const VAPID_KEY = Buffer.from(new Uint8Array(65).fill(7)).toString('base64url');
const EMAIL_PUSH_CAP = 'urn:ietf:params:jmap:emailpush';

interface ServerSub extends JmapPushSubscription {
  verified: boolean;
}

class FakeJmapServer {
  subs = new Map<string, ServerSub>();
  private nextId = 1;
  down = false;
  failCreate = false;
  failDestroyOnce = false;
  failDestroy = false;
  createCount = 0;
  readonly mailboxes: Array<{ id: string; originalId?: string; accountId: string; role?: string }>;

  constructor(
    readonly serverUrl: string,
    readonly username: string,
    readonly accountId = SHARED_JMAP_ID,
    mailboxes?: Array<{ id: string; originalId?: string; accountId: string; role?: string }>,
  ) {
    this.mailboxes = mailboxes ?? [
      { id: 'mb-inbox', accountId, role: 'inbox' },
      { id: 'mb-junk', accountId, role: 'junk' },
      { id: 'mb-news', accountId },
    ];
  }

  client(): IJMAPClient {
    return {
      getAccountId: () => this.accountId,
      getUsername: () => this.username,
      getServerUrl: () => this.serverUrl,
      getCapabilities: () => ({ [EMAIL_PUSH_CAP]: {} }),
      hasAccountCapability: () => true,
      getAllMailboxes: vi.fn(async () => {
        if (this.down) throw new Error('server down');
        return this.mailboxes;
      }),
      listPushSubscriptions: vi.fn(async () => {
        if (this.down) throw new Error('server down');
        return [...this.subs.values()].map(({ verified: _v, ...rest }) => ({ ...rest }));
      }),
      createPushSubscription: vi.fn(async (params: {
        deviceClientId: string;
        url: string;
        types: string[] | null;
        expires?: string;
        emailPush?: Record<string, EmailPushConfig>;
      }) => {
        if (this.down || this.failCreate) throw new Error('create failed');
        this.createCount++;
        let id = `sub-${this.nextId++}`;
        while (this.subs.has(id)) id = `sub-${this.nextId++}`;
        this.subs.set(id, {
          id,
          deviceClientId: params.deviceClientId,
          url: params.url,
          keys: null,
          types: params.types,
          expires: params.expires ?? null,
          emailPush: params.emailPush ?? null,
          verified: false,
        });
        return id;
      }),
      verifyPushSubscription: vi.fn(async (id: string) => {
        if (this.down) throw new Error('server down');
        const record = this.subs.get(id);
        if (record) record.verified = true;
      }),
      updatePushSubscription: vi.fn(async (id: string, patch: {
        expires?: string;
        types?: string[];
        emailPush?: Record<string, EmailPushConfig>;
      }) => {
        if (this.down) throw new Error('server down');
        const record = this.subs.get(id);
        if (!record) throw new Error('notFound');
        if (patch.expires !== undefined) record.expires = patch.expires;
        if (patch.types !== undefined) record.types = patch.types;
        if (patch.emailPush !== undefined) record.emailPush = patch.emailPush;
      }),
      destroyPushSubscription: vi.fn(async (id: string) => {
        if (this.down || this.failDestroy || this.failDestroyOnce) {
          this.failDestroyOnce = false;
          throw new Error('destroy failed');
        }
        this.subs.delete(id);
      }),
      disconnect: vi.fn(),
    } as unknown as IJMAPClient;
  }
}

class FakeRelay {
  readonly records = new Map<string, { endpoint: string; accountLabel?: string }>();
  readonly deleted: string[] = [];
  failAll = false;
  failDeleteOnce = false;
  failDelete = false;
  vapidCalls = 0;

  install(): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (this.failAll) {
        if (url === `${RELAY}/api/push/vapid-public-key`) this.vapidCalls++;
        return new Response('down', { status: 503 });
      }
      if (url === `${RELAY}/api/push/vapid-public-key`) {
        this.vapidCalls++;
        return new Response(JSON.stringify({ publicKey: VAPID_KEY }), { status: 200 });
      }
      if (url === `${RELAY}/api/push/register/web` && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          subscriptionId: string;
          subscription: { endpoint: string };
          accountLabel?: string;
        };
        this.records.set(body.subscriptionId, { endpoint: body.subscription.endpoint, accountLabel: body.accountLabel });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.startsWith(`${RELAY}/api/push/verify/`)) {
        const deviceId = decodeURIComponent(url.slice(`${RELAY}/api/push/verify/`.length));
        return new Response(JSON.stringify({ verificationCode: `code-${deviceId}` }), { status: 200 });
      }
      if (url.startsWith(`${RELAY}/api/push/active/`)) {
        const deviceId = decodeURIComponent(url.slice(`${RELAY}/api/push/active/`.length));
        return this.records.has(deviceId)
          ? new Response(JSON.stringify({ active: true }), { status: 200 })
          : new Response(JSON.stringify({ error: 'Unknown subscription' }), { status: 404 });
      }
      if (url.startsWith(`${RELAY}/api/push/register/`) && method === 'DELETE') {
        if (this.failDelete || this.failDeleteOnce) {
          this.failDeleteOnce = false;
          return new Response('delete failed', { status: 503 });
        }
        const deviceId = decodeURIComponent(url.slice(`${RELAY}/api/push/register/`.length));
        this.records.delete(deviceId);
        this.deleted.push(deviceId);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }
}

function installBrowserPush(permission: NotificationPermission = 'granted') {
  const keyBytes = new Uint8Array(65).fill(7);
  const browserSub = {
    endpoint: 'https://push.browser.example/sub-1',
    options: { applicationServerKey: keyBytes.buffer },
    getKey: (name: string) => new Uint8Array(name === 'p256dh' ? 65 : 16).fill(name === 'p256dh' ? 1 : 2).buffer,
    unsubscribe: vi.fn(async () => true),
  };
  let currentSub: typeof browserSub | null = browserSub;
  const registration = {
    pushManager: {
      getSubscription: vi.fn(async () => currentSub),
      subscribe: vi.fn(async () => {
        currentSub = browserSub;
        return browserSub;
      }),
    },
  };
  const requestPermission = vi.fn(async () => permission);
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', { permission, requestPermission });
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      getRegistration: vi.fn(async () => registration),
      register: vi.fn(async () => registration),
      ready: Promise.resolve(registration),
    },
  });
  return { browserSub, registration, requestPermission };
}

function setTwoLogins(clientA?: IJMAPClient, clientB?: IJMAPClient) {
  useAccountStore.setState({
    accounts: [
      { id: LOGIN_A, username: 'alice@one.example', serverUrl: SERVER_ONE, cookieSlot: 0, isConnected: !!clientA },
      { id: LOGIN_B, username: 'bob@two.example', serverUrl: SERVER_TWO, cookieSlot: 1, isConnected: !!clientB },
    ] as never,
    activeAccountId: LOGIN_A,
  });
  const connected = new Map<string, IJMAPClient>();
  if (clientA) {
    connected.set(LOGIN_A, clientA);
    holdClient(LOGIN_A, clientA as never);
  }
  if (clientB) {
    connected.set(LOGIN_B, clientB);
    holdClient(LOGIN_B, clientB as never);
  }
  useAuthStore.setState({
    activeAccountId: LOGIN_A,
    isAuthenticated: true,
    client: (clientA ?? null) as never,
    isDemoMode: false,
    getAllConnectedClients: () => new Map(connected) as never,
    getClientForAccount: (id: string) => (connected.get(id) ?? null) as never,
  });
}

let cacheStore: FakeCaches;

beforeEach(() => {
  localStorage.clear();
  resetWebPushResyncState();
  cacheStore = new FakeCaches();
  vi.stubGlobal('caches', cacheStore);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  useAccountStore.setState({ accounts: [], activeAccountId: null });
  useAuthStore.setState({ activeAccountId: null, isAuthenticated: false, client: null });
});

describe('two logins on two servers with the same JMAP account id', () => {
  it('subscribes, renews and keeps separate choices on each server without interfering', async () => {
    installBrowserPush();
    const relay = new FakeRelay();
    relay.install();
    const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
    const serverTwo = new FakeJmapServer(SERVER_TWO, 'bob@two.example');
    const clientA = serverOne.client();
    const clientB = serverTwo.client();
    setTwoLogins(clientA, clientB);

    const aResult = await enableWebPush({
      client: clientA,
      loginId: LOGIN_A,
      relayBaseUrl: RELAY,
      accountLabel: 'alice@one.example',
      inboxOnly: true,
      mutes: { accounts: [], mailboxes: {} },
    });
    const bResult = await enableWebPush({
      client: clientB,
      loginId: LOGIN_B,
      relayBaseUrl: RELAY,
      accountLabel: 'bob@two.example',
      inboxOnly: false,
      mutes: { accounts: [], mailboxes: { 'a/mb-news': true } },
    });

    // Each server holds its own subscription with its own deviceClientId and filter.
    expect(serverOne.subs.size).toBe(1);
    expect(serverTwo.subs.size).toBe(1);
    const subA = serverOne.subs.get(aResult.subscriptionId)!;
    const subB = serverTwo.subs.get(bResult.subscriptionId)!;
    expect(subA.deviceClientId).not.toBe(subB.deviceClientId);
    expect(subA.emailPush?.a.filter).toEqual({
      operator: 'AND',
      conditions: [{ notKeyword: '$junk' }, { notKeyword: '$bulwark-note' }, { inMailbox: 'mb-inbox' }],
    });
    expect(subB.emailPush?.a.filter).toEqual({
      operator: 'AND',
      conditions: [{ notKeyword: '$junk' }, { notKeyword: '$bulwark-note' }, { inMailboxOtherThan: ['mb-junk', 'mb-news'] }],
    });

    // Both relay records exist under distinct deviceClientIds and carry each login's own label.
    expect(relay.records.get(subA.deviceClientId)?.accountLabel).toBe('alice@one.example');
    expect(relay.records.get(subB.deviceClientId)?.accountLabel).toBe('bob@two.example');
    const workerEntries = await readRelayRegistrations();
    expect(Object.keys(workerEntries).sort()).toEqual([LOGIN_A, LOGIN_B]);

    // Status and device list distinguish the two logins.
    expect(await isWebPushEnabled(LOGIN_A, SHARED_JMAP_ID)).toBe(true);
    expect(await isWebPushEnabled(LOGIN_B, SHARED_JMAP_ID)).toBe(true);
    const devicesA = await listPushDevices({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY });
    const devicesB = await listPushDevices({ client: clientB, loginId: LOGIN_B, relayBaseUrl: RELAY });
    expect(devicesA).toHaveLength(1);
    expect(devicesA[0]).toMatchObject({ id: aResult.subscriptionId, isThisDevice: true });
    expect(devicesB).toHaveLength(1);
    expect(devicesB[0]).toMatchObject({ id: bResult.subscriptionId, isThisDevice: true });

    // Renewing A does not consume B's daily renewal slot, and each keeps its own filter.
    expect(await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: true })).toBe(true);
    expect(await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: true })).toBe(false);
    expect(await resyncWebPush({ client: clientB, loginId: LOGIN_B, relayBaseUrl: RELAY, accountLabel: 'bob@two.example', inboxOnly: false, mutes: { accounts: [], mailboxes: { 'a/mb-news': true } } })).toBe(true);
    expect(serverOne.subs.get(aResult.subscriptionId)?.emailPush?.a.filter).toMatchObject({
      conditions: expect.arrayContaining([{ inMailbox: 'mb-inbox' }]),
    });
    expect(serverTwo.subs.get(bResult.subscriptionId)?.emailPush?.a.filter).toMatchObject({
      conditions: expect.arrayContaining([{ inMailboxOtherThan: ['mb-junk', 'mb-news'] }]),
    });
  });

  it('signing out or removing one ends only its own subscription and keeps the other active', async () => {
    const { browserSub } = installBrowserPush();
    const relay = new FakeRelay();
    relay.install();
    const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
    const serverTwo = new FakeJmapServer(SERVER_TWO, 'bob@two.example');
    const clientA = serverOne.client();
    const clientB = serverTwo.client();
    setTwoLogins(clientA, clientB);

    await enableWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: true });
    const bRes = await enableWebPush({ client: clientB, loginId: LOGIN_B, relayBaseUrl: RELAY, accountLabel: 'bob@two.example', inboxOnly: false });
    const deviceA = localStorage.getItem(`bulwark.push.deviceClientId.v2.${LOGIN_A}`)!;
    const deviceB = localStorage.getItem(`bulwark.push.deviceClientId.v2.${LOGIN_B}`)!;

    // Sign out Alice: Server 1 loses its subscription and relay loses deviceA;
    // Server 2, deviceB and the shared browser PushSubscription stay intact.
    await endWebPushForSignOut(clientA, LOGIN_A);

    expect(serverOne.subs.size).toBe(0);
    expect(serverTwo.subs.size).toBe(1);
    expect(serverTwo.subs.get(bRes.subscriptionId)?.deviceClientId).toBe(deviceB);
    expect(relay.records.has(deviceA)).toBe(false);
    expect(relay.records.has(deviceB)).toBe(true);
    expect(browserSub.unsubscribe).not.toHaveBeenCalled();
    expect(await isWebPushEnabled(LOGIN_A, SHARED_JMAP_ID)).toBe(false);
    expect(await isWebPushEnabled(LOGIN_B, SHARED_JMAP_ID)).toBe(true);
    expect(Object.keys(await readRelayRegistrations())).toEqual([LOGIN_B]);

    // Removing the last login offline (no live client) drops only its relay record and unsubscribes the browser.
    await dropWebPushRegistrationForLogin(LOGIN_B);
    expect(relay.records.has(deviceB)).toBe(false);
    expect(localStorage.getItem(`bulwark.push.subscriptionId.v2.${LOGIN_B}`)).toBeNull();
    expect(browserSub.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('wiping one offline login drops only its registration and keeps the other login intact', async () => {
    const { browserSub } = installBrowserPush();
    const relay = new FakeRelay();
    relay.install();
    const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
    const serverTwo = new FakeJmapServer(SERVER_TWO, 'bob@two.example');
    const clientA = serverOne.client();
    const clientB = serverTwo.client();
    setTwoLogins(clientA, clientB);

    await enableWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false });
    await enableWebPush({ client: clientB, loginId: LOGIN_B, relayBaseUrl: RELAY, accountLabel: 'bob@two.example', inboxOnly: false });
    const deviceA = localStorage.getItem(`bulwark.push.deviceClientId.v2.${LOGIN_A}`)!;
    const deviceB = localStorage.getItem(`bulwark.push.deviceClientId.v2.${LOGIN_B}`)!;

    await dropWebPushRegistrationForLogin(LOGIN_A);

    expect(relay.records.has(deviceA)).toBe(false);
    expect(relay.records.has(deviceB)).toBe(true);
    expect(localStorage.getItem(`bulwark.push.subscriptionId.v2.${LOGIN_A}`)).toBeNull();
    expect(localStorage.getItem(`bulwark.push.subscriptionId.v2.${LOGIN_B}`)).not.toBeNull();
    expect(Object.keys(await readRelayRegistrations())).toEqual([LOGIN_B]);
    expect(browserSub.unsubscribe).not.toHaveBeenCalled();
  });

  describe('moving pre-v2 bare-account entries', () => {
    it('moves a legacy entry once when only one server holds it', async () => {
      const { requestPermission } = installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const serverTwo = new FakeJmapServer(SERVER_TWO, 'bob@two.example');
      const legacyDevice = '11112222333344445555666677778888';
      serverOne.subs.set('old-sub-a', {
        id: 'old-sub-a',
        deviceClientId: legacyDevice,
        url: `${RELAY}/api/push/jmap/${legacyDevice}`,
        keys: null,
        expires: new Date(Date.now() + 60 * 86400_000).toISOString(),
        types: [],
        emailPush: {
          a: { filter: { operator: 'AND', conditions: [{ notKeyword: '$junk' }, { notKeyword: '$bulwark-note' }, { inMailbox: 'mb-inbox' }] }, properties: ['id', 'threadId'], urgency: 'high' },
        },
        verified: true,
      });
      relay.records.set(legacyDevice, { endpoint: 'https://push.browser.example/sub-1', accountLabel: 'alice@one.example' });
      localStorage.setItem('bulwark.push.deviceClientId.v1.a', legacyDevice);
      localStorage.setItem('bulwark.push.subscriptionId.v1.a', 'old-sub-a');
      localStorage.setItem('bulwark.push.relayBase.v1.a', RELAY);
      await keepRelayRegistration('a', { relay: RELAY, subscriptionId: legacyDevice, accountLabel: 'alice@one.example' }, VAPID_KEY);

      const clientA = serverOne.client();
      const clientB = serverTwo.client();
      setTwoLogins(clientA, clientB);

      // Before migration, multi-server v1 status is unknown (null) so onboarding does not flash.
      expect(hasStoredPushSubscription(LOGIN_A, SHARED_JMAP_ID)).toBeNull();

      expect(await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: true })).toBe(true);
      expect(await resyncWebPush({ client: clientB, loginId: LOGIN_B, relayBaseUrl: RELAY, accountLabel: 'bob@two.example', inboxOnly: false })).toBe(false);

      // Moved to Alice's own v2 subscription and relay record; Bob stays off; no permission prompt; legacy v1 keys and old device retired.
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.a')).toBeNull();
      expect(localStorage.getItem(`bulwark.push.subscriptionId.v2.${LOGIN_A}`)).not.toBeNull();
      expect(localStorage.getItem(`bulwark.push.deviceClientId.v2.${LOGIN_A}`)).not.toBe(legacyDevice);
      expect(localStorage.getItem(`bulwark.push.subscriptionId.v2.${LOGIN_B}`)).toBeNull();
      expect(serverOne.subs.has('old-sub-a')).toBe(false);
      expect(serverOne.subs.size).toBe(1);
      expect(relay.deleted).toContain(legacyDevice);
      expect(serverTwo.subs.size).toBe(0);
      expect(requestPermission).not.toHaveBeenCalled();
    });

    it('ends a colliding legacy entry held by both servers and recreates separate subscriptions without prompting', async () => {
      const { requestPermission } = installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const serverTwo = new FakeJmapServer(SERVER_TWO, 'bob@two.example');
      const collidingDevice = 'aaaabbbbccccddddeeeeffff00001111';
      for (const server of [serverOne, serverTwo]) {
        server.subs.set('colliding-sub', {
          id: 'colliding-sub',
          deviceClientId: collidingDevice,
          url: `${RELAY}/api/push/jmap/${collidingDevice}`,
          keys: null,
          expires: new Date(Date.now() + 60 * 86400_000).toISOString(),
          types: [],
          emailPush: null,
          verified: true,
        });
      }
      relay.records.set(collidingDevice, { endpoint: 'https://push.browser.example/sub-1', accountLabel: 'bob@two.example' });
      localStorage.setItem('bulwark.push.deviceClientId.v1.a', collidingDevice);
      localStorage.setItem('bulwark.push.subscriptionId.v1.a', 'colliding-sub');
      localStorage.setItem('bulwark.push.relayBase.v1.a', RELAY);
      await keepRelayRegistration('a', { relay: RELAY, subscriptionId: collidingDevice, accountLabel: 'bob@two.example' }, VAPID_KEY);

      const clientA = serverOne.client();
      const clientB = serverTwo.client();
      setTwoLogins(clientA, clientB);

      expect(await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: true })).toBe(true);
      expect(await resyncWebPush({ client: clientB, loginId: LOGIN_B, relayBaseUrl: RELAY, accountLabel: 'bob@two.example', inboxOnly: false })).toBe(true);

      // Old shared subscription and relay record are gone.
      expect(serverOne.subs.has('colliding-sub')).toBe(false);
      expect(serverTwo.subs.has('colliding-sub')).toBe(false);
      expect(relay.deleted).toContain(collidingDevice);
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.a')).toBeNull();

      // Both logins now have brand-new, distinct per-login subscriptions without any permission prompt.
      expect(serverOne.subs.size).toBe(1);
      expect(serverTwo.subs.size).toBe(1);
      const [subA] = [...serverOne.subs.values()];
      const [subB] = [...serverTwo.subs.values()];
      expect(subA.deviceClientId).not.toBe(collidingDevice);
      expect(subB.deviceClientId).not.toBe(collidingDevice);
      expect(subA.deviceClientId).not.toBe(subB.deviceClientId);
      expect(relay.records.get(subA.deviceClientId)?.accountLabel).toBe('alice@one.example');
      expect(relay.records.get(subB.deviceClientId)?.accountLabel).toBe('bob@two.example');
      expect(requestPermission).not.toHaveBeenCalled();
    });

    it('reaps the colliding legacy subscription from a server that connects later and recreates it without prompting', async () => {
      const { requestPermission } = installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const serverTwo = new FakeJmapServer(SERVER_TWO, 'bob@two.example');
      const collidingDevice = '99998888777766665555444433332222';
      for (const server of [serverOne, serverTwo]) {
        server.subs.set('old-sub', {
          id: 'old-sub',
          deviceClientId: collidingDevice,
          url: `${RELAY}/api/push/jmap/${collidingDevice}`,
          keys: null,
          expires: new Date(Date.now() + 60 * 86400_000).toISOString(),
          types: [],
          emailPush: null,
          verified: true,
        });
      }
      localStorage.setItem('bulwark.push.deviceClientId.v1.a', collidingDevice);
      localStorage.setItem('bulwark.push.subscriptionId.v1.a', 'old-sub');
      localStorage.setItem('bulwark.push.relayBase.v1.a', RELAY);

      const clientA = serverOne.client();
      const clientB = serverTwo.client();
      // Only Alice is connected at first; Bob is offline.
      setTwoLogins(clientA, undefined);

      expect(await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false })).toBe(true);
      expect(serverOne.subs.has('old-sub')).toBe(false);
      expect(serverOne.subs.size).toBe(1);
      // Old keys and Server 2's subscription stay intact while Bob is offline.
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.a')).toBe('old-sub');
      expect(serverTwo.subs.has('old-sub')).toBe(true);

      // Later Bob connects: Bob creates its own v2 subscription, destroys old-sub on Server 2, and retires v1.
      setTwoLogins(clientA, clientB);
      expect(await resyncWebPush({ client: clientB, loginId: LOGIN_B, relayBaseUrl: RELAY, accountLabel: 'bob@two.example', inboxOnly: false })).toBe(true);
      expect(serverTwo.subs.has('old-sub')).toBe(false);
      expect(serverTwo.subs.size).toBe(1);
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.a')).toBeNull();
      expect(requestPermission).not.toHaveBeenCalled();
    });
  });

  describe('a tab that stays open over the update', () => {
    it('picks up per-login keys after another tab migrated v1 -> v2 without creating duplicates', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const clientA = serverOne.client();
      useAccountStore.setState({
        accounts: [{ id: LOGIN_A, username: 'alice@one.example', serverUrl: SERVER_ONE, cookieSlot: 0, isConnected: true }] as never,
        activeAccountId: LOGIN_A,
      });

      // Tab 1 ran before the update and left v1 keys; Tab 2 migrates v1 -> v2.
      const device = '12341234123412341234123412341234';
      serverOne.subs.set('old-sub-1', {
        id: 'old-sub-1',
        deviceClientId: device,
        url: `${RELAY}/api/push/jmap/${device}`,
        keys: null,
        expires: new Date(Date.now() + 60 * 86400_000).toISOString(),
        types: [],
        emailPush: {
          a: { filter: { operator: 'AND', conditions: [{ notKeyword: '$junk' }, { notKeyword: '$bulwark-note' }, { inMailboxOtherThan: ['mb-junk'] }] }, properties: ['id', 'threadId'], urgency: 'high' },
        },
        verified: true,
      });
      localStorage.setItem('bulwark.push.deviceClientId.v1.a', device);
      localStorage.setItem('bulwark.push.subscriptionId.v1.a', 'old-sub-1');
      localStorage.setItem('bulwark.push.relayBase.v1.a', RELAY);

      // Tab 2 runs first (creates v2 sub, destroys old-sub-1, retires v1).
      expect(await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false })).toBe(true);
      expect(serverOne.subs.size).toBe(1);
      expect(serverOne.subs.has('old-sub-1')).toBe(false);
      const [migratedId] = [...serverOne.subs.keys()];

      // Tab 1 (whose in-memory resync map was empty) runs next: sees v2, does not duplicate.
      resetWebPushResyncState();
      expect(await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false })).toBe(true);
      expect(serverOne.subs.size).toBe(1);
      expect(serverOne.subs.has(migratedId)).toBe(true);
      await disableWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY });
      expect(serverOne.subs.size).toBe(0);
    });

    it('service worker shows no wrong account name on a 409 from an unmigrated push, and keeps two logins apart once migrated', async () => {
      const origin = 'https://mail.example.com';
      const swCache = new FakeCaches();
      const previewUrls: string[] = [];

      // Unmigrated worker (one legacy entry without perLogin flag): preview is called without scope=login and returns 409.
      await (await swCache.open('bulwark-push-state-v1')).put(
        relayRegistrationsKey(origin),
        new Response(JSON.stringify({
          applicationServerKey: VAPID_KEY,
          entries: {
            a: { relay: RELAY, subscriptionId: 'd-old', accountLabel: 'bob@two.example' },
          },
        })),
      );
      const unmigratedFetch = vi.fn(async (input: unknown) => {
        previewUrls.push(String(input));
        return new Response(JSON.stringify({ error: 'Account is in more than one signed-in login' }), { status: 409 });
      });
      const swOld = loadWorker({ buildId: 'b', caches: swCache, clients: [], fetch: unmigratedFetch });
      await swOld.dispatch('push', {
        data: { json: () => ({ kind: 'jmap-email-push', accountId: 'a', emailIds: ['m1'], accountLabel: 'bob@two.example' }) },
      });
      expect(previewUrls[0]).not.toContain('scope=login');
      expect(swOld.shown).toHaveLength(1);
      expect(swOld.shown[0].title).toBe('New mail');
      expect(swOld.shown[0].options.data).toEqual({ kind: 'mail-list' });

      // Migrated worker (perLogin: true on each entry): passes scope=login and keeps
      // notifications for alice@one.example and bob@two.example (both accountId "a" and emailId "m1") separate.
      const migratedCache = new FakeCaches();
      await (await migratedCache.open('bulwark-push-state-v1')).put(
        relayRegistrationsKey(origin),
        new Response(JSON.stringify({
          applicationServerKey: VAPID_KEY,
          legacyLeft: false,
          entries: {
            [LOGIN_A]: { relay: RELAY, subscriptionId: 'd-a', accountLabel: 'alice@one.example', perLogin: true },
            [LOGIN_B]: { relay: RELAY, subscriptionId: 'd-b', accountLabel: 'bob@two.example', perLogin: true },
          },
        })),
      );
      const migratedUrls: string[] = [];
      const migratedFetch = vi.fn(async (input: unknown) => {
        migratedUrls.push(String(input));
        const url = new URL(String(input), origin);
        const login = url.searchParams.get('login');
        return login === 'alice@one.example'
          ? new Response(JSON.stringify({ unreadTotal: 1, slot: 0, login: 'fp-a', email: { id: 'm1', threadId: 't1', from: [{ name: 'Sender One' }], subject: 'For Alice' } }), { status: 200 })
          : new Response(JSON.stringify({ unreadTotal: 1, slot: 1, login: 'fp-b', email: { id: 'm1', threadId: 't1', from: [{ name: 'Sender Two' }], subject: 'For Bob' } }), { status: 200 });
      });
      const swNew = loadWorker({ buildId: 'b', caches: migratedCache, clients: [], fetch: migratedFetch });
      await swNew.dispatch('push', {
        data: { json: () => ({ kind: 'jmap-email-push', accountId: 'a', emailIds: ['m1'], accountLabel: 'alice@one.example' }) },
      });
      await swNew.dispatch('push', {
        data: { json: () => ({ kind: 'jmap-email-push', accountId: 'a', emailIds: ['m1'], accountLabel: 'bob@two.example' }) },
      });
      expect(migratedUrls.every((u) => u.includes('scope=login'))).toBe(true);
      expect(swNew.shown).toHaveLength(2);
      expect(swNew.shown[0].title).toBe('Sender One (alice@one.example)');
      expect(swNew.shown[0].options.tag).not.toBe(swNew.shown[1].options.tag);
      expect(swNew.shown[0].options.data).toMatchObject({ slot: 0, login: 'fp-a', emailId: 'm1' });
      expect(swNew.shown[1].title).toBe('Sender Two (bob@two.example)');
      expect(swNew.shown[1].options.data).toMatchObject({ slot: 1, login: 'fp-b', emailId: 'm1' });
    });
  });

  describe('per-login move, rollback, backoff, sign-out and wipe', () => {
    async function seedLegacyRelayEntry(accountId: string, deviceId: string, accountLabel: string) {
      const cache = await cacheStore.open('bulwark-push-state-v1');
      const key = relayRegistrationsKey(window.location.origin);
      const existing = (await (await cache.match(key))?.json().catch(() => null)) as { entries?: Record<string, unknown> } | null;
      await cache.put(key, new Response(JSON.stringify({
        applicationServerKey: VAPID_KEY,
        entries: {
          ...(existing?.entries ?? {}),
          [accountId]: { relay: RELAY, subscriptionId: deviceId, accountLabel },
        },
      }), { headers: { 'Content-Type': 'application/json' } }));
    }

    it('awaitingSignIn login keeps its legacy registration untouched when another login with push off renews', async () => {
      const { requestPermission } = installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const serverTwo = new FakeJmapServer(SERVER_TWO, 'bob@two.example');
      const bobDevice = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      serverTwo.subs.set('bob-sub', {
        id: 'bob-sub',
        deviceClientId: bobDevice,
        url: `${RELAY}/api/push/jmap/${bobDevice}`,
        keys: null,
        types: [],
        expires: new Date(Date.now() + 30 * 86400_000).toISOString(),
        emailPush: null,
        verified: true,
      });
      relay.records.set(bobDevice, { endpoint: 'https://push.browser.example/sub-1', accountLabel: 'bob@two.example' });
      localStorage.setItem('bulwark.push.deviceClientId.v1.a', bobDevice);
      localStorage.setItem('bulwark.push.subscriptionId.v1.a', 'bob-sub');
      localStorage.setItem('bulwark.push.relayBase.v1.a', RELAY);
      await seedLegacyRelayEntry('a', bobDevice, 'bob@two.example');

      const clientA = serverOne.client();
      const clientB = serverTwo.client();
      useAccountStore.setState({
        accounts: [
          { id: LOGIN_A, username: 'alice@one.example', serverUrl: SERVER_ONE, cookieSlot: 0, isConnected: true },
          { id: LOGIN_B, username: 'bob@two.example', serverUrl: SERVER_TWO, cookieSlot: 1, isConnected: false, awaitingSignIn: true },
        ] as never,
        activeAccountId: LOGIN_A,
      });
      const connected = new Map<string, IJMAPClient>([[LOGIN_A, clientA]]);
      holdClient(LOGIN_A, clientA as never);
      useAuthStore.setState({
        activeAccountId: LOGIN_A,
        isAuthenticated: true,
        client: clientA as never,
        getAllConnectedClients: () => new Map(connected) as never,
        getClientForAccount: (id: string) => (connected.get(id) ?? null) as never,
      });

      // Alice had push OFF: stays off, does not touch Bob's v1 keys or relay record.
      expect(await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false })).toBe(false);
      expect(serverOne.subs.size).toBe(0);
      expect(localStorage.getItem(`bulwark.push.subscriptionId.v2.${LOGIN_A}`)).toBeNull();
      expect(relay.records.get(bobDevice)?.accountLabel).toBe('bob@two.example');
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.a')).toBe('bob-sub');

      // Bob signs back in and renews: moves to its own v2 sub, destroys bob-sub, retires v1.
      connected.set(LOGIN_B, clientB);
      useAccountStore.setState({
        accounts: [
          { id: LOGIN_A, username: 'alice@one.example', serverUrl: SERVER_ONE, cookieSlot: 0, isConnected: true },
          { id: LOGIN_B, username: 'bob@two.example', serverUrl: SERVER_TWO, cookieSlot: 1, isConnected: true, awaitingSignIn: false },
        ] as never,
      });
      expect(await resyncWebPush({ client: clientB, loginId: LOGIN_B, relayBaseUrl: RELAY, accountLabel: 'bob@two.example', inboxOnly: false })).toBe(true);
      expect(serverOne.subs.size).toBe(0);
      expect(serverTwo.subs.size).toBe(1);
      expect(serverTwo.subs.has('bob-sub')).toBe(false);
      expect(relay.records.has(bobDevice)).toBe(false);
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.a')).toBeNull();
      expect(requestPermission).not.toHaveBeenCalled();
    });

    it('offline second server keeps its live relay record and recovers when its JMAP subscription expired while offline', async () => {
      const { requestPermission } = installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const serverTwo = new FakeJmapServer(SERVER_TWO, 'bob@two.example');
      const bobDevice = '22222222222222222222222222222222';
      // Bob's subscription expired on Server 2 during the outage (serverTwo.subs is empty).
      relay.records.set(bobDevice, { endpoint: 'https://push.browser.example/sub-1', accountLabel: 'bob@two.example' });
      localStorage.setItem('bulwark.push.deviceClientId.v1.a', bobDevice);
      localStorage.setItem('bulwark.push.subscriptionId.v1.a', 'bob-sub');
      localStorage.setItem('bulwark.push.relayBase.v1.a', RELAY);
      await seedLegacyRelayEntry('a', bobDevice, 'bob@two.example');

      const clientA = serverOne.client();
      const clientB = serverTwo.client();
      setTwoLogins(clientA, undefined);

      expect(await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false })).toBe(false);
      // Bob's relay record and v1 keys stay untouched while Bob is offline.
      expect(relay.records.has(bobDevice)).toBe(true);
      expect(relay.deleted).not.toContain(bobDevice);
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.a')).toBe('bob-sub');

      // Bob reconnects later: recovers push without prompting and retires v1.
      setTwoLogins(clientA, clientB);
      expect(await resyncWebPush({ client: clientB, loginId: LOGIN_B, relayBaseUrl: RELAY, accountLabel: 'bob@two.example', inboxOnly: false })).toBe(true);
      expect(serverTwo.subs.size).toBe(1);
      expect(await isWebPushEnabled(LOGIN_B, SHARED_JMAP_ID)).toBe(true);
      expect(relay.deleted).toContain(bobDevice);
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.a')).toBeNull();
      expect(requestPermission).not.toHaveBeenCalled();
    });

    it('recovers an expired v1 subscription on a single-server browser without cached relay entries, but stays off when two same-username servers are ambiguous', async () => {
      const { requestPermission } = installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@example.org');
      const dev = '33333333333333333333333333333333';
      relay.records.set(dev, { endpoint: 'https://push.browser.example/sub-1', accountLabel: 'alice@example.org' });
      localStorage.setItem('bulwark.push.deviceClientId.v1.a', dev);
      localStorage.setItem('bulwark.push.subscriptionId.v1.a', 'expired-sub');
      localStorage.setItem('bulwark.push.relayBase.v1.a', RELAY);

      const sameA = 'alice@example.org@one.example';
      const clientA = serverOne.client();
      useAccountStore.setState({
        accounts: [
          { id: sameA, username: 'alice@example.org', serverUrl: SERVER_ONE, cookieSlot: 0, isConnected: true },
        ] as never,
        activeAccountId: sameA,
      });
      useAuthStore.setState({
        activeAccountId: sameA,
        isAuthenticated: true,
        client: clientA as never,
        getAllConnectedClients: () => new Map([[sameA, clientA]]) as never,
        getClientForAccount: (id: string) => (id === sameA ? clientA : null) as never,
      });

      // Single-server ownership is certain even without Cache API entries: recovers without prompting.
      expect(await resyncWebPush({ client: clientA, loginId: sameA, relayBaseUrl: RELAY, accountLabel: 'alice@example.org', inboxOnly: false })).toBe(true);
      expect(serverOne.subs.size).toBe(1);
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.a')).toBeNull();
      expect(relay.deleted).toContain(dev);
      expect(requestPermission).not.toHaveBeenCalled();

      // Two servers sharing the same username with an expired v1 subscription: ownership is uncertain,
      // so neither server turns notifications on by guess.
      localStorage.clear();
      resetWebPushResyncState();
      serverOne.subs.clear();
      const sameB = 'alice@example.org@two.example';
      const serverTwo = new FakeJmapServer(SERVER_TWO, 'alice@example.org');
      const clientB = serverTwo.client();
      localStorage.setItem('bulwark.push.deviceClientId.v1.a', dev);
      localStorage.setItem('bulwark.push.subscriptionId.v1.a', 'expired-sub');
      localStorage.setItem('bulwark.push.relayBase.v1.a', RELAY);
      await seedLegacyRelayEntry('a', dev, 'alice@example.org');
      useAccountStore.setState({
        accounts: [
          { id: sameA, username: 'alice@example.org', serverUrl: SERVER_ONE, cookieSlot: 0, isConnected: true },
          { id: sameB, username: 'alice@example.org', serverUrl: SERVER_TWO, cookieSlot: 1, isConnected: true },
        ] as never,
        activeAccountId: sameA,
      });
      const connected = new Map<string, IJMAPClient>([[sameA, clientA], [sameB, clientB]]);
      useAuthStore.setState({
        activeAccountId: sameA,
        isAuthenticated: true,
        client: clientA as never,
        getAllConnectedClients: () => new Map(connected) as never,
        getClientForAccount: (id: string) => (connected.get(id) ?? null) as never,
      });

      expect(await resyncWebPush({ client: clientA, loginId: sameA, relayBaseUrl: RELAY, accountLabel: 'alice@example.org', inboxOnly: false })).toBe(false);
      expect(await resyncWebPush({ client: clientB, loginId: sameB, relayBaseUrl: RELAY, accountLabel: 'alice@example.org', inboxOnly: false })).toBe(false);
      expect(serverOne.subs.size).toBe(0);
      expect(serverTwo.subs.size).toBe(0);
    });

    it('service worker omits scope=login while any legacy registration remains or legacyLeft is missing', async () => {
      const origin = 'https://mail.example.com';
      const swCache = new FakeCaches();
      const cache = await swCache.open('bulwark-push-state-v1');
      await cache.put(
        relayRegistrationsKey(origin),
        new Response(JSON.stringify({
          applicationServerKey: VAPID_KEY,
          legacyLeft: true,
          entries: {
            'carol@three.example@three.example': { relay: RELAY, subscriptionId: 'dev-c', accountLabel: 'carol@three.example', perLogin: true },
            [LOGIN_B]: { relay: RELAY, subscriptionId: 'dev-b', accountLabel: 'bob@two.example', perLogin: true },
            a: { relay: RELAY, subscriptionId: 'colliding-dev', accountLabel: 'bob@two.example' },
          },
        })),
      );
      const urls: string[] = [];
      const fetchMock = vi.fn(async (input: unknown) => {
        urls.push(String(input));
        return new Response(JSON.stringify({ error: 'ambiguous' }), { status: 409 });
      });
      const sw = loadWorker({ buildId: 'b', caches: swCache, clients: [], fetch: fetchMock });

      // Two entries share bob@two.example: worker shows a plain notification without asking /api/push/preview.
      await sw.dispatch('push', {
        data: { json: () => ({ kind: 'jmap-email-push', accountId: 'a', emailIds: ['m1'], accountLabel: 'bob@two.example' }) },
      });
      expect(urls).toHaveLength(0);

      // Carol has one entry, and legacyLeft is true: preview is called without scope=login.
      await sw.dispatch('push', {
        data: { json: () => ({ kind: 'jmap-email-push', accountId: 'c', emailIds: ['m2'], accountLabel: 'carol@three.example' }) },
      });
      expect(urls[0]).not.toContain('scope=login');

      // Missing legacyLeft (older build or half-evicted cache) also falls to the safe side.
      await cache.put(
        relayRegistrationsKey(origin),
        new Response(JSON.stringify({
          applicationServerKey: VAPID_KEY,
          entries: {
            'carol@three.example@three.example': { relay: RELAY, subscriptionId: 'dev-c', accountLabel: 'carol@three.example', perLogin: true },
          },
        })),
      );
      await sw.dispatch('push', {
        data: { json: () => ({ kind: 'jmap-email-push', accountId: 'c', emailIds: ['m3'], accountLabel: 'carol@three.example' }) },
      });
      expect(urls[1]).not.toContain('scope=login');

      // Even if a rollback to 1.26.4 left legacyLeft: false alongside an unflagged entry, block scope=login.
      await cache.put(
        relayRegistrationsKey(origin),
        new Response(JSON.stringify({
          applicationServerKey: VAPID_KEY,
          legacyLeft: false,
          entries: {
            'carol@three.example@three.example': { relay: RELAY, subscriptionId: 'dev-c', accountLabel: 'carol@three.example', perLogin: true },
            a: { relay: RELAY, subscriptionId: 'dev-1264', accountLabel: 'bob@two.example' },
          },
        })),
      );
      await sw.dispatch('push', {
        data: { json: () => ({ kind: 'jmap-email-push', accountId: 'c', emailIds: ['m4'], accountLabel: 'carol@three.example' }) },
      });
      expect(urls[2]).not.toContain('scope=login');

      // Once legacyLeft is false and every entry is perLogin: true, scope=login is sent.
      await cache.put(
        relayRegistrationsKey(origin),
        new Response(JSON.stringify({
          applicationServerKey: VAPID_KEY,
          legacyLeft: false,
          entries: {
            'carol@three.example@three.example': { relay: RELAY, subscriptionId: 'dev-c', accountLabel: 'carol@three.example', perLogin: true },
          },
        })),
      );
      await sw.dispatch('push', {
        data: { json: () => ({ kind: 'jmap-email-push', accountId: 'c', emailIds: ['m5'], accountLabel: 'carol@three.example' }) },
      });
      expect(urls[3]).toContain('scope=login');
    });

    it('rollback to 1.26.4 and upgrade again destroys the old subscription and relay record', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const clientA = serverOne.client();
      useAccountStore.setState({
        accounts: [
          { id: LOGIN_A, username: 'alice@one.example', serverUrl: SERVER_ONE, cookieSlot: 0, isConnected: true },
          { id: 'carol@one.example@one.example', username: 'carol@one.example', serverUrl: SERVER_ONE, cookieSlot: 1, isConnected: true },
        ] as never,
        activeAccountId: LOGIN_A,
      });

      await enableWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false });
      const d1 = localStorage.getItem(`bulwark.push.deviceClientId.v2.${LOGIN_A}`)!;
      localStorage.setItem('bulwark.push.subscriptionId.v2.carol@one.example@one.example', 'sub-carol');

      // Simulate rollback to 1.26.4 where user re-enabled push -> created d2 / sub-1264 + v1 keys.
      const d2 = 'dddddddddddddddddddddddddddddddd';
      serverOne.subs.set('sub-1264', {
        id: 'sub-1264',
        deviceClientId: d2,
        url: `${RELAY}/api/push/jmap/${d2}`,
        keys: null,
        types: [],
        expires: new Date(Date.now() + 60 * 86400_000).toISOString(),
        emailPush: null,
        verified: true,
      });
      relay.records.set(d2, { endpoint: 'https://push.browser.example/sub-1', accountLabel: 'alice@one.example' });
      localStorage.setItem('bulwark.push.deviceClientId.v1.a', d2);
      localStorage.setItem('bulwark.push.subscriptionId.v1.a', 'sub-1264');
      localStorage.setItem('bulwark.push.relayBase.v1.a', RELAY);
      await seedLegacyRelayEntry('a', d2, 'alice@one.example');

      // Forward again: refreshes d1, destroys sub-1264 and d2, retires v1.
      resetWebPushResyncState();
      expect(await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false })).toBe(true);
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.a')).toBeNull();
      expect(serverOne.subs.has('sub-1264')).toBe(false);
      expect(relay.records.has(d2)).toBe(false);

      // Disabling Login A leaves zero subscriptions on Server 1 and zero relay records for Alice.
      await disableWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY });
      expect(serverOne.subs.size).toBe(0);
      expect(relay.records.has(d1)).toBe(false);
      expect(relay.records.has(d2)).toBe(false);
    });

    it('failing to create the new subscription leaves the legacy one untouched and obeys the 15-minute backoff', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.failAll = true;
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const clientA = serverOne.client();
      const oldDev = '77777777777777777777777777777777';
      serverOne.subs.set('old-sub', {
        id: 'old-sub',
        deviceClientId: oldDev,
        url: `${RELAY}/api/push/jmap/${oldDev}`,
        keys: null,
        types: [],
        expires: new Date(Date.now() + 30 * 86400_000).toISOString(),
        emailPush: null,
        verified: true,
      });
      relay.records.set(oldDev, { endpoint: 'https://push.browser.example/sub-1', accountLabel: 'alice@one.example' });
      localStorage.setItem('bulwark.push.deviceClientId.v1.a', oldDev);
      localStorage.setItem('bulwark.push.subscriptionId.v1.a', 'old-sub');
      localStorage.setItem('bulwark.push.relayBase.v1.a', RELAY);
      useAccountStore.setState({
        accounts: [{ id: LOGIN_A, username: 'alice@one.example', serverUrl: SERVER_ONE, cookieSlot: 0, isConnected: true }] as never,
        activeAccountId: LOGIN_A,
      });

      // Three back-to-back resyncs while relay is down: only the first tries; old sub and v1 keys stay untouched.
      expect(await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false })).toBe(false);
      expect(await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false })).toBe(false);
      expect(await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false })).toBe(false);
      expect(relay.vapidCalls).toBe(1);
      expect(serverOne.subs.has('old-sub')).toBe(true);
      expect(relay.records.has(oldDev)).toBe(true);
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.a')).toBe('old-sub');
    });

    it('signing out leaves no bulwark.push.* key with an address in localStorage', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const clientA = serverOne.client();
      useAccountStore.setState({
        accounts: [{ id: LOGIN_A, username: 'alice@one.example', serverUrl: SERVER_ONE, cookieSlot: 0, isConnected: true }] as never,
        activeAccountId: LOGIN_A,
      });

      await enableWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false });
      localStorage.setItem(`bulwark.push.onboarding.dismissed.v2.${LOGIN_A}`, '1');

      await endWebPushForSignOut(clientA, LOGIN_A);
      await dropAllWebPushRegistrations();
      purgeSignedOutData();

      const leftovers = Object.keys(localStorage).filter((k) => k.startsWith('bulwark.push.') || k.includes('alice@one.example'));
      expect(leftovers).toEqual([]);
    });

    it('single-account wipe does not stall on a held Web Lock and still drops the wiped login', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const serverTwo = new FakeJmapServer(SERVER_TWO, 'bob@two.example');
      const clientA = serverOne.client();
      const clientB = serverTwo.client();
      setTwoLogins(clientA, clientB);

      await enableWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false });
      await enableWebPush({ client: clientB, loginId: LOGIN_B, relayBaseUrl: RELAY, accountLabel: 'bob@two.example', inboxOnly: false });
      const devA = localStorage.getItem(`bulwark.push.deviceClientId.v2.${LOGIN_A}`)!;
      const devB = localStorage.getItem(`bulwark.push.deviceClientId.v2.${LOGIN_B}`)!;

      // Simulate another tab holding 'bulwark-web-push' forever.
      Object.defineProperty(navigator, 'locks', {
        configurable: true,
        value: { request: vi.fn(() => new Promise(() => {})) },
      });
      try {
        const started = Date.now();
        await dropWebPushRegistrationForLogin(LOGIN_A, { lockTimeoutMs: 30 });
        expect(Date.now() - started).toBeLessThan(1000);
        expect(localStorage.getItem(`bulwark.push.subscriptionId.v2.${LOGIN_A}`)).toBeNull();
        expect(localStorage.getItem(`bulwark.push.deviceClientId.v2.${LOGIN_A}`)).toBeNull();
        expect(relay.records.has(devA)).toBe(false);
        expect(localStorage.getItem(`bulwark.push.subscriptionId.v2.${LOGIN_B}`)).not.toBeNull();
        expect(relay.records.has(devB)).toBe(true);
      } finally {
        delete (navigator as { locks?: unknown }).locks;
      }
    });

    it('failed destroyPushSubscription during legacy move retries after 15 minutes without creating a second subscription', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const serverTwo = new FakeJmapServer(SERVER_TWO, 'bob@two.example');
      const clientA = serverOne.client();
      const oldDev = '44444444444444444444444444444444';
      for (const srv of [serverOne, serverTwo]) {
        srv.subs.set('old-ab', {
          id: 'old-ab', deviceClientId: oldDev, url: `${RELAY}/api/push/jmap/${oldDev}`,
          keys: null, types: [], expires: new Date(Date.now() + 30 * 86400_000).toISOString(), emailPush: null, verified: true,
        });
      }
      relay.records.set(oldDev, { endpoint: 'https://push.browser.example/sub-1', accountLabel: 'bob@two.example' });
      localStorage.setItem('bulwark.push.deviceClientId.v1.a', oldDev);
      localStorage.setItem('bulwark.push.subscriptionId.v1.a', 'old-ab');
      localStorage.setItem('bulwark.push.relayBase.v1.a', RELAY);
      setTwoLogins(clientA, undefined);

      let now = Date.now();
      const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
      try {
        // First attempt creates Alice's v2 sub, then destroy of old-ab fails transiently.
        serverOne.failDestroyOnce = true;
        expect(await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false })).toBe(false);
        expect(serverOne.createCount).toBe(1);
        expect(serverOne.subs.has('old-ab')).toBe(true);
        expect(serverOne.subs.size).toBe(2);

        // Inside the 15-minute retry window, an unforced resync waits.
        now += 5 * 60 * 1000;
        expect(await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false })).toBe(false);
        expect(serverOne.subs.has('old-ab')).toBe(true);

        // After 15 minutes (not 24 hours), resync retries on the refresh path using the server's
        // present list, destroys old-ab, and creates no new v2 subscription.
        now += 11 * 60 * 1000;
        expect(await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false })).toBe(true);
        expect(serverOne.createCount).toBe(1);
        expect(serverOne.subs.size).toBe(1);
        expect(serverOne.subs.has('old-ab')).toBe(false);
        // Bob's Server 2 sub and v1.a stay intact while Bob is still offline.
        expect(serverTwo.subs.has('old-ab')).toBe(true);
        expect(relay.records.has(oldDev)).toBe(true);
      } finally {
        nowSpy.mockRestore();
      }
    });

    it('failed relay DELETE during legacy retirement keeps legacy keys and retries on later resync after 15 minutes', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example', 'c');
      const clientA = serverOne.client();
      const oldDev = '55555555555555555555555555555555';
      serverOne.subs.set('old-1', {
        id: 'old-1', deviceClientId: oldDev, url: `${RELAY}/api/push/jmap/${oldDev}`,
        keys: null, types: [], expires: new Date(Date.now() + 30 * 86400_000).toISOString(), emailPush: null, verified: true,
      });
      relay.records.set(oldDev, { endpoint: 'https://push.browser.example/sub-1', accountLabel: 'alice@one.example' });
      localStorage.setItem('bulwark.push.deviceClientId.v1.c', oldDev);
      localStorage.setItem('bulwark.push.subscriptionId.v1.c', 'old-1');
      localStorage.setItem('bulwark.push.relayBase.v1.c', RELAY);
      await seedLegacyRelayEntry('c', oldDev, 'alice@one.example');
      useAccountStore.setState({
        accounts: [{ id: LOGIN_A, username: 'alice@one.example', serverUrl: SERVER_ONE, cookieSlot: 0, isConnected: true }] as never,
        activeAccountId: LOGIN_A,
      });

      let now = Date.now();
      const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
      try {
        // Destroy succeeds (so Alice is recorded as moved), but relay DELETE fails transiently.
        relay.failDeleteOnce = true;
        expect(await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false })).toBe(false);
        expect(serverOne.subs.size).toBe(1);
        expect(serverOne.subs.has('old-1')).toBe(false);
        // v1 keys and relay record stay intact for retry.
        expect(localStorage.getItem('bulwark.push.subscriptionId.v1.c')).toBe('old-1');
        expect(relay.records.has(oldDev)).toBe(true);
        expect((await readRelayRegistrations()).c).toBeDefined();

        // After the 15-minute retry window, even though Alice is already recorded as moved,
        // resync runs retireAllDoneLegacy and finishes deleting the relay record and v1 keys.
        now += 16 * 60 * 1000;
        expect(await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false })).toBe(true);
        expect(serverOne.createCount).toBe(1);
        expect(localStorage.getItem('bulwark.push.subscriptionId.v1.c')).toBeNull();
        expect(relay.records.has(oldDev)).toBe(false);
        expect((await readRelayRegistrations()).c).toBeUndefined();
      } finally {
        nowSpy.mockRestore();
      }
    });

    it('missing Cache API legacy entry still omits scope=login while any legacy key remains in localStorage', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const serverTwo = new FakeJmapServer(SERVER_TWO, 'bob@two.example');
      const clientA = serverOne.client();
      const oldDev = '66666666666666666666666666666666';
      for (const srv of [serverOne, serverTwo]) {
        srv.subs.set('old-ab', {
          id: 'old-ab', deviceClientId: oldDev, url: `${RELAY}/api/push/jmap/${oldDev}`,
          keys: null, types: [], expires: new Date(Date.now() + 30 * 86400_000).toISOString(), emailPush: null, verified: true,
        });
      }
      // Cache API was evicted (no entries["a"]), while v1.a remains in localStorage for offline Bob.
      relay.records.set(oldDev, { endpoint: 'https://push.browser.example/sub-1', accountLabel: 'alice@one.example' });
      localStorage.setItem('bulwark.push.deviceClientId.v1.a', oldDev);
      localStorage.setItem('bulwark.push.subscriptionId.v1.a', 'old-ab');
      localStorage.setItem('bulwark.push.relayBase.v1.a', RELAY);
      setTwoLogins(clientA, undefined);

      await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false });
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.a')).toBe('old-ab');

      const swOrigin = 'https://mail.example.com';
      const jsdomCache = await cacheStore.open('bulwark-push-state-v1');
      const written = await jsdomCache.match(relayRegistrationsKey(window.location.origin));
      expect(written).toBeDefined();
      await jsdomCache.put(relayRegistrationsKey(swOrigin), written!.clone());

      const urls: string[] = [];
      const sw = loadWorker({
        buildId: 'new',
        caches: cacheStore,
        clients: [],
        fetch: vi.fn(async (input: unknown) => {
          urls.push(String(input));
          return new Response(JSON.stringify({ error: 'ambiguous' }), { status: 409 });
        }),
      });
      await sw.dispatch('push', {
        data: { json: () => ({ kind: 'jmap-email-push', accountId: 'a', emailIds: ['m1'], accountLabel: 'alice@one.example' }) },
      });
      expect(urls[0]).not.toContain('scope=login');
      expect(sw.shown[0].title).toBe('New mail');
      expect(sw.shown[0].options.data).toEqual({ kind: 'mail-list' });
    });

    it('blocks scope=login for a group account push through an old v1 record until all v1 keys are retired', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const serverTwo = new FakeJmapServer(SERVER_TWO, 'bob@two.example');
      const clientA = serverOne.client();
      const clientB = serverTwo.client();
      const oldDev = '88888888888888888888888888888888';
      for (const srv of [serverOne, serverTwo]) {
        srv.subs.set('old-ab', {
          id: 'old-ab', deviceClientId: oldDev, url: `${RELAY}/api/push/jmap/${oldDev}`,
          keys: null, types: [], expires: new Date(Date.now() + 30 * 86400_000).toISOString(), emailPush: null, verified: true,
        });
      }
      relay.records.set(oldDev, { endpoint: 'https://push.browser.example/sub-1', accountLabel: 'alice@one.example' });
      localStorage.setItem('bulwark.push.deviceClientId.v1.a', oldDev);
      localStorage.setItem('bulwark.push.subscriptionId.v1.a', 'old-ab');
      localStorage.setItem('bulwark.push.relayBase.v1.a', RELAY);
      setTwoLogins(clientA, undefined);

      // Alice moves while Bob is offline: v1.a remains in localStorage (note: group account "team" has NO v1.team key).
      await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false });

      const swOrigin = 'https://mail.example.com';
      const jsdomCache = await cacheStore.open('bulwark-push-state-v1');
      const syncToSwOrigin = async () => {
        const written = await jsdomCache.match(relayRegistrationsKey(window.location.origin));
        expect(written).toBeDefined();
        await jsdomCache.put(relayRegistrationsKey(swOrigin), written!.clone());
      };
      await syncToSwOrigin();

      const urlsBefore: string[] = [];
      const swBefore = loadWorker({
        buildId: 'new',
        caches: cacheStore,
        clients: [],
        fetch: vi.fn(async (input: unknown) => {
          urlsBefore.push(String(input));
          return new Response(JSON.stringify({ error: 'ambiguous' }), { status: 409 });
        }),
      });
      // Group account "team" push arrives through Bob's old v1 record carrying Alice's label.
      await swBefore.dispatch('push', {
        data: { json: () => ({ kind: 'jmap-email-push', accountId: 'team', emailIds: ['m-team-1'], accountLabel: 'alice@one.example' }) },
      });
      expect(urlsBefore[0]).not.toContain('scope=login');

      // Once Bob connects and retires the last v1 key, legacyLeft becomes false and scope=login is sent.
      setTwoLogins(clientA, clientB);
      await resyncWebPush({ client: clientB, loginId: LOGIN_B, relayBaseUrl: RELAY, accountLabel: 'bob@two.example', inboxOnly: false });
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.a')).toBeNull();
      await syncToSwOrigin();

      const urlsAfter: string[] = [];
      const swAfter = loadWorker({
        buildId: 'new',
        caches: cacheStore,
        clients: [],
        fetch: vi.fn(async (input: unknown) => {
          urlsAfter.push(String(input));
          return new Response(JSON.stringify({
            unreadTotal: 1, slot: 0, login: 'fp-a',
            email: { id: 'm-team-2', threadId: 't2', from: [{ name: 'Teammate' }], subject: 'Update' },
          }), { status: 200 });
        }),
      });
      await swAfter.dispatch('push', {
        data: { json: () => ({ kind: 'jmap-email-push', accountId: 'team', emailIds: ['m-team-2'], accountLabel: 'alice@one.example' }) },
      });
      expect(urlsAfter[0]).toContain('scope=login');
    });

    it('retires an unrelated v1.b entry as soon as the last offline login connects with account a', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const loginC = 'carol@one.example@one.example';
      const serverOneA = new FakeJmapServer(SERVER_ONE, 'alice@one.example', 'a');
      const serverOneC = new FakeJmapServer(SERVER_ONE, 'carol@one.example', 'b');
      const serverTwoB = new FakeJmapServer(SERVER_TWO, 'bob@two.example', 'a');
      const clientA = serverOneA.client();
      const clientC = serverOneC.client();
      const clientB = serverTwoB.client();
      const devAB = '11111111111111111111111111111111';
      const devC = '22222222222222222222222222222222';
      for (const srv of [serverOneA, serverTwoB]) {
        srv.subs.set('old-ab', {
          id: 'old-ab', deviceClientId: devAB, url: `${RELAY}/api/push/jmap/${devAB}`,
          keys: null, types: [], expires: new Date(Date.now() + 30 * 86400_000).toISOString(), emailPush: null, verified: true,
        });
      }
      serverOneC.subs.set('old-c', {
        id: 'old-c', deviceClientId: devC, url: `${RELAY}/api/push/jmap/${devC}`,
        keys: null, types: [], expires: new Date(Date.now() + 30 * 86400_000).toISOString(), emailPush: null, verified: true,
      });
      relay.records.set(devAB, { endpoint: 'https://push.browser.example/sub-1', accountLabel: 'bob@two.example' });
      relay.records.set(devC, { endpoint: 'https://push.browser.example/sub-1', accountLabel: 'carol@one.example' });
      localStorage.setItem('bulwark.push.deviceClientId.v1.a', devAB);
      localStorage.setItem('bulwark.push.subscriptionId.v1.a', 'old-ab');
      localStorage.setItem('bulwark.push.relayBase.v1.a', RELAY);
      localStorage.setItem('bulwark.push.deviceClientId.v1.b', devC);
      localStorage.setItem('bulwark.push.subscriptionId.v1.b', 'old-c');
      localStorage.setItem('bulwark.push.relayBase.v1.b', RELAY);

      const connected = new Map<string, IJMAPClient>([[LOGIN_A, clientA], [loginC, clientC]]);
      const setThree = (bobOnline: boolean, carolExpired: boolean) => {
        useAccountStore.setState({
          accounts: [
            { id: LOGIN_A, username: 'alice@one.example', serverUrl: SERVER_ONE, cookieSlot: 0, isConnected: true },
            { id: LOGIN_B, username: 'bob@two.example', serverUrl: SERVER_TWO, cookieSlot: 1, isConnected: bobOnline },
            { id: loginC, username: 'carol@one.example', serverUrl: SERVER_ONE, cookieSlot: 2, isConnected: !carolExpired, awaitingSignIn: carolExpired },
          ] as never,
          activeAccountId: LOGIN_A,
        });
        useAuthStore.setState({
          activeAccountId: LOGIN_A,
          isAuthenticated: true,
          client: clientA as never,
          getAllConnectedClients: () => new Map(connected) as never,
          getClientForAccount: (id: string) => (connected.get(id) ?? null) as never,
        });
      };

      // Alice and Carol move while Bob is offline: v1.b stays because Bob's accountId is unknown.
      setThree(false, false);
      await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false });
      await resyncWebPush({ client: clientC, loginId: loginC, relayBaseUrl: RELAY, accountLabel: 'carol@one.example', inboxOnly: false });
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.b')).toBe('old-c');

      // Carol expires; Bob connects with "a" and moves -> BOTH v1.a and v1.b retire immediately.
      connected.delete(loginC);
      connected.set(LOGIN_B, clientB);
      setThree(true, true);
      expect(await resyncWebPush({ client: clientB, loginId: LOGIN_B, relayBaseUrl: RELAY, accountLabel: 'bob@two.example', inboxOnly: false })).toBe(true);
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.a')).toBeNull();
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.b')).toBeNull();
      expect(relay.records.has(devAB)).toBe(false);
      expect(relay.records.has(devC)).toBe(false);
      expect(relay.records.size).toBe(3);
    });

    it('treats notFound on destroyPushSubscription as already gone during v1 move', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example', 'a');
      const clientA = serverOne.client();
      const oldDev = '99999999999999999999999999999999';
      serverOne.subs.set('old-gone', {
        id: 'old-gone', deviceClientId: oldDev, url: `${RELAY}/api/push/jmap/${oldDev}`,
        keys: null, types: [], expires: new Date(Date.now() + 30 * 86400_000).toISOString(), emailPush: null, verified: true,
      });
      relay.records.set(oldDev, { endpoint: 'https://push.browser.example/sub-1', accountLabel: 'alice@one.example' });
      localStorage.setItem('bulwark.push.deviceClientId.v1.a', oldDev);
      localStorage.setItem('bulwark.push.subscriptionId.v1.a', 'old-gone');
      localStorage.setItem('bulwark.push.relayBase.v1.a', RELAY);
      useAccountStore.setState({
        accounts: [{ id: LOGIN_A, username: 'alice@one.example', serverUrl: SERVER_ONE, cookieSlot: 0, isConnected: true }] as never,
        activeAccountId: LOGIN_A,
      });
      (clientA.destroyPushSubscription as ReturnType<typeof vi.fn>).mockImplementationOnce(async (id: string) => {
        serverOne.subs.delete(id);
        throw jmapSetError('notFound', { type: 'notFound' });
      });

      expect(await resyncWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false })).toBe(true);
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.a')).toBeNull();
      expect(relay.records.has(oldDev)).toBe(false);
    });

    it('leaves zero local push keys on sign-out and wipe even when the relay DELETE fails', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const clientA = serverOne.client();
      useAccountStore.setState({
        accounts: [{ id: LOGIN_A, username: 'alice@one.example', serverUrl: SERVER_ONE, cookieSlot: 0, isConnected: true }] as never,
        activeAccountId: LOGIN_A,
      });
      const oldDev = 'abababababababababababababababab';
      serverOne.subs.set('old-a', {
        id: 'old-a', deviceClientId: oldDev, url: `${RELAY}/api/push/jmap/${oldDev}`,
        keys: null, types: [], expires: new Date(Date.now() + 30 * 86400_000).toISOString(), emailPush: null, verified: true,
      });
      relay.records.set(oldDev, { endpoint: 'https://push.browser.example/sub-1', accountLabel: 'alice@one.example' });
      localStorage.setItem('bulwark.push.deviceClientId.v1.a', oldDev);
      localStorage.setItem('bulwark.push.subscriptionId.v1.a', 'old-a');
      localStorage.setItem('bulwark.push.relayBase.v1.a', RELAY);

      relay.failDelete = true;
      await endWebPushForSignOut(clientA, LOGIN_A);
      expect(Object.keys(localStorage).filter((k) => k.startsWith('bulwark.push.'))).toEqual([]);

      // Also offline wipe when relay DELETE fails:
      localStorage.setItem(`bulwark.push.deviceClientId.v2.${LOGIN_B}`, 'dev-b');
      localStorage.setItem(`bulwark.push.subscriptionId.v2.${LOGIN_B}`, 'sub-b');
      localStorage.setItem(`bulwark.push.relayBase.v2.${LOGIN_B}`, RELAY);
      localStorage.setItem('bulwark.push.deviceClientId.v1.a', oldDev);
      localStorage.setItem('bulwark.push.subscriptionId.v1.a', 'old-a');
      localStorage.setItem('bulwark.push.relayBase.v1.a', RELAY);
      useAccountStore.setState({
        accounts: [{ id: LOGIN_B, username: 'bob@two.example', serverUrl: SERVER_TWO, cookieSlot: 0, isConnected: false }] as never,
        activeAccountId: LOGIN_B,
      });
      await dropWebPushRegistrationForLogin(LOGIN_B);
      expect(Object.keys(localStorage).filter((k) => k.startsWith('bulwark.push.'))).toEqual([]);
    });
  });

  describe('a login that turned notifications off while another still waits to move', () => {
    const sharedDevice = 'cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd';
    const resyncA = (client: IJMAPClient) =>
      resyncWebPush({ client, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false });
    const resyncB = (client: IJMAPClient) =>
      resyncWebPush({ client, loginId: LOGIN_B, relayBaseUrl: RELAY, accountLabel: 'bob@two.example', inboxOnly: false });

    async function seedShared(relay: FakeRelay, servers: FakeJmapServer[]) {
      for (const srv of servers) {
        srv.subs.set('old-ab', {
          id: 'old-ab', deviceClientId: sharedDevice, url: `${RELAY}/api/push/jmap/${sharedDevice}`,
          keys: null, types: [], expires: new Date(Date.now() + 30 * 86400_000).toISOString(), emailPush: null, verified: true,
        });
      }
      relay.records.set(sharedDevice, { endpoint: 'https://push.browser.example/sub-1', accountLabel: 'alice@one.example' });
      localStorage.setItem('bulwark.push.deviceClientId.v1.a', sharedDevice);
      localStorage.setItem('bulwark.push.subscriptionId.v1.a', 'old-ab');
      localStorage.setItem('bulwark.push.relayBase.v1.a', RELAY);
      const cache = await cacheStore.open('bulwark-push-state-v1');
      await cache.put(relayRegistrationsKey(window.location.origin), new Response(JSON.stringify({
        applicationServerKey: VAPID_KEY,
        entries: { a: { relay: RELAY, subscriptionId: sharedDevice, accountLabel: 'alice@one.example' } },
      }), { headers: { 'Content-Type': 'application/json' } }));
    }

    it('keeps them off when the browser drops the cached relay entries', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const serverTwo = new FakeJmapServer(SERVER_TWO, 'bob@two.example');
      const clientB = serverTwo.client();
      await seedShared(relay, [serverOne, serverTwo]);
      setTwoLogins(undefined, clientB);

      await disableWebPush({ client: clientB, loginId: LOGIN_B, relayBaseUrl: RELAY });
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.a')).toBe('old-ab');
      expect(hasStoredPushSubscription(LOGIN_B, SHARED_JMAP_ID)).toBe(false);

      await cacheStore.delete('bulwark-push-state-v1');
      resetWebPushResyncState();
      await resyncB(clientB);

      expect(serverTwo.subs.size).toBe(0);
      expect(await isWebPushEnabled(LOGIN_B, SHARED_JMAP_ID)).toBe(false);
    });

    it('keeps them off when its server could not drop the old subscription at first', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const serverTwo = new FakeJmapServer(SERVER_TWO, 'bob@two.example');
      const clientA = serverOne.client();
      const clientB = serverTwo.client();
      await seedShared(relay, [serverOne, serverTwo]);
      setTwoLogins(undefined, clientB);

      serverTwo.failDestroy = true;
      await expect(disableWebPush({ client: clientB, loginId: LOGIN_B, relayBaseUrl: RELAY })).rejects.toThrow();
      serverTwo.failDestroy = false;
      expect(serverTwo.subs.size).toBe(1);

      setTwoLogins(clientA, clientB);
      await resyncA(clientA);
      resetWebPushResyncState();
      await resyncB(clientB);
      await resyncA(clientA);

      expect(serverTwo.subs.size).toBe(0);
      expect(await isWebPushEnabled(LOGIN_B, SHARED_JMAP_ID)).toBe(false);
      expect(serverOne.subs.size).toBe(1);
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.a')).toBeNull();
      expect([...relay.records.keys()]).toEqual([[...serverOne.subs.values()][0].deviceClientId]);
    });

    it('does not ask a relay it has left again and again', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const clientA = serverOne.client();
      await seedShared(relay, [serverOne]);
      localStorage.setItem('bulwark.push.relayBase.v1.a', 'https://old-relay.example');
      useAccountStore.setState({
        accounts: [{ id: LOGIN_A, username: 'alice@one.example', serverUrl: SERVER_ONE, cookieSlot: 0, isConnected: true }] as never,
        activeAccountId: LOGIN_A,
      });
      const answer = globalThis.fetch;
      const asked: string[] = [];
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).startsWith('https://old-relay.example')) {
          asked.push(String(input));
          throw new TypeError('gone');
        }
        return answer(input, init);
      }));

      await resyncA(clientA);

      expect(asked).toHaveLength(1);
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.a')).toBeNull();
      expect(serverOne.subs.size).toBe(1);
      expect([...serverOne.subs.values()][0].url).toContain(RELAY);
    });
  });

  describe('uncertain ownership, stalled sign-out and unmatched push labels', () => {
    it('keeps push off for a login with the same username on a second server when only the first server holds the old subscription', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const sameA = 'alice@example.org@one.example';
      const sameB = 'alice@example.org@two.example';
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@example.org');
      const serverTwo = new FakeJmapServer(SERVER_TWO, 'alice@example.org');
      const oldDev = '33334444555566667777888899990000';
      // Only Server 1 holds the old subscription; Server 2 had notifications off.
      serverOne.subs.set('old-on-s1', {
        id: 'old-on-s1', deviceClientId: oldDev, url: `${RELAY}/api/push/jmap/${oldDev}`,
        keys: null, types: [], expires: new Date(Date.now() + 30 * 86400_000).toISOString(), emailPush: null, verified: true,
      });
      relay.records.set(oldDev, { endpoint: 'https://push.browser.example/sub-1', accountLabel: 'alice@example.org' });
      localStorage.setItem('bulwark.push.deviceClientId.v1.a', oldDev);
      localStorage.setItem('bulwark.push.subscriptionId.v1.a', 'old-on-s1');
      localStorage.setItem('bulwark.push.relayBase.v1.a', RELAY);
      const cache = await cacheStore.open('bulwark-push-state-v1');
      await cache.put(relayRegistrationsKey(window.location.origin), new Response(JSON.stringify({
        applicationServerKey: VAPID_KEY,
        entries: { a: { relay: RELAY, subscriptionId: oldDev, accountLabel: 'alice@example.org' } },
      }), { headers: { 'Content-Type': 'application/json' } }));

      const clientA = serverOne.client();
      const clientB = serverTwo.client();
      const connected = new Map<string, IJMAPClient>([[sameA, clientA], [sameB, clientB]]);
      useAccountStore.setState({
        accounts: [
          { id: sameA, username: 'alice@example.org', serverUrl: SERVER_ONE, cookieSlot: 0, isConnected: true },
          { id: sameB, username: 'alice@example.org', serverUrl: SERVER_TWO, cookieSlot: 1, isConnected: true },
        ] as never,
        activeAccountId: sameB,
      });
      useAuthStore.setState({
        activeAccountId: sameB, isAuthenticated: true, client: clientB as never,
        getAllConnectedClients: () => new Map(connected) as never,
        getClientForAccount: (id: string) => (connected.get(id) ?? null) as never,
      });

      // Server 2 (push off) renews first: must stay off.
      expect(await resyncWebPush({ client: clientB, loginId: sameB, relayBaseUrl: RELAY, accountLabel: 'alice@example.org', inboxOnly: false })).toBe(false);
      expect(serverTwo.subs.size).toBe(0);
      expect(localStorage.getItem(`bulwark.push.subscriptionId.v2.${sameB}`)).toBeNull();

      // Server 1 (holds the old subscription) renews next: moves cleanly.
      expect(await resyncWebPush({ client: clientA, loginId: sameA, relayBaseUrl: RELAY, accountLabel: 'alice@example.org', inboxOnly: false })).toBe(true);
      expect(serverOne.subs.size).toBe(1);
      expect(serverOne.subs.has('old-on-s1')).toBe(false);
      expect(serverTwo.subs.size).toBe(0);
      expect(localStorage.getItem('bulwark.push.subscriptionId.v1.a')).toBeNull();
    });

    it('keeps push off on a multi-server browser when no cached label exists and this server does not hold the old subscription', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const serverTwo = new FakeJmapServer(SERVER_TWO, 'bob@two.example');
      const oldDev = '44445555666677778888999900001111';
      // Server 1 holds nothing (expired or moved), Server 2 had push off, Cache API has no label.
      localStorage.setItem('bulwark.push.deviceClientId.v1.a', oldDev);
      localStorage.setItem('bulwark.push.subscriptionId.v1.a', 'old-expired');
      localStorage.setItem('bulwark.push.relayBase.v1.a', RELAY);
      const clientA = serverOne.client();
      const clientB = serverTwo.client();
      setTwoLogins(clientA, clientB);

      expect(await resyncWebPush({ client: clientB, loginId: LOGIN_B, relayBaseUrl: RELAY, accountLabel: 'bob@two.example', inboxOnly: false })).toBe(false);
      expect(serverTwo.subs.size).toBe(0);
      expect(localStorage.getItem(`bulwark.push.subscriptionId.v2.${LOGIN_B}`)).toBeNull();
    });

    it('clears local keys and cached registration before waiting on a stalled network during sign-out', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const serverTwo = new FakeJmapServer(SERVER_TWO, 'bob@two.example');
      const clientA = serverOne.client();
      const clientB = serverTwo.client();
      setTwoLogins(clientA, clientB);

      await enableWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false });
      await enableWebPush({ client: clientB, loginId: LOGIN_B, relayBaseUrl: RELAY, accountLabel: 'bob@two.example', inboxOnly: false });

      // Neither the mail server nor the relay ever answers from here on, and another tab holds the Web Lock.
      const hang = () => new Promise<never>(() => {});
      (clientA.listPushSubscriptions as ReturnType<typeof vi.fn>).mockImplementation(hang);
      (clientA.destroyPushSubscription as ReturnType<typeof vi.fn>).mockImplementation(hang);
      vi.stubGlobal('fetch', vi.fn(hang));
      Object.defineProperty(navigator, 'locks', {
        configurable: true,
        value: { request: vi.fn(hang) },
      });

      try {
        await Promise.race([
          endWebPushForSignOut(clientA, LOGIN_A),
          new Promise<void>((resolve) => setTimeout(resolve, 40)),
        ]);

        // Alice's keys and cache entry are already gone; Bob's remain intact.
        expect(Object.keys(localStorage).filter((k) => k.includes(LOGIN_A))).toEqual([]);
        expect((await readRelayRegistrations())[LOGIN_A]).toBeUndefined();
        expect((await readRelayRegistrations())[LOGIN_B]).toBeDefined();

        // Full sign-out while the relay never answers clears everything locally right away.
        await Promise.race([
          dropAllWebPushRegistrations(),
          new Promise<void>((resolve) => setTimeout(resolve, 40)),
        ]);
        expect(Object.keys(localStorage).filter((k) => k.startsWith('bulwark.push.'))).toEqual([]);
        expect(await readRelayRegistrations()).toEqual({});
      } finally {
        delete (navigator as { locks?: unknown }).locks;
      }
    });

    it('does not write keys back when a sign-out happens while a renewal request is hanging', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const clientA = serverOne.client();
      useAccountStore.setState({
        accounts: [{ id: LOGIN_A, username: 'alice@one.example', serverUrl: SERVER_ONE, cookieSlot: 0, isConnected: true }] as never,
        activeAccountId: LOGIN_A,
      });

      await enableWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false });

      // Start a renewal that stalls in listPushSubscriptions.
      let releaseList!: (subs: JmapPushSubscription[]) => void;
      (clientA.listPushSubscriptions as ReturnType<typeof vi.fn>).mockImplementationOnce(
        () => new Promise<JmapPushSubscription[]>((resolve) => { releaseList = resolve; }),
      );
      const resyncPromise = resyncWebPush({
        client: clientA,
        loginId: LOGIN_A,
        relayBaseUrl: RELAY,
        accountLabel: 'alice@one.example',
        inboxOnly: true,
        force: true,
      });
      await vi.waitFor(() => expect(releaseList).toBeTypeOf('function'));

      // User signs out while that renewal is still in flight.
      await endWebPushForSignOut(clientA, LOGIN_A);
      // Now the stalled renewal resumes.
      releaseList([]);
      await resyncPromise;

      expect(Object.keys(localStorage).filter((k) => k.startsWith('bulwark.push.'))).toEqual([]);
      expect(await readRelayRegistrations()).toEqual({});
      expect(serverOne.subs.size).toBe(0);
      expect(relay.records.size).toBe(0);
    });

    it('shows a plain notification without asking the server when two registrations share a label or none matches', async () => {
      const origin = 'https://mail.example.com';
      const swCache = new FakeCaches();
      const cache = await swCache.open('bulwark-push-state-v1');

      // Two registrations carry the same label: worker must not call /api/push/preview.
      await cache.put(
        relayRegistrationsKey(origin),
        new Response(JSON.stringify({
          applicationServerKey: VAPID_KEY,
          legacyLeft: false,
          entries: {
            'alice@example.org@one.example': { relay: RELAY, subscriptionId: 'd-1', accountLabel: 'alice@example.org', perLogin: true },
            'alice@example.org@two.example': { relay: RELAY, subscriptionId: 'd-2', accountLabel: 'alice@example.org', perLogin: true },
          },
        })),
      );
      const previewFetch = vi.fn(async () => new Response(JSON.stringify({
        unreadTotal: 1, slot: 0, login: 'fp-1',
        email: { id: 'm1', threadId: 't1', from: [{ name: 'Sender' }], subject: 'Private' },
      }), { status: 200 }));
      const sw = loadWorker({ buildId: 'b', caches: swCache, clients: [], fetch: previewFetch });

      await sw.dispatch('push', {
        data: { json: () => ({ kind: 'jmap-email-push', accountId: 'a', emailIds: ['m1'], accountLabel: 'alice@example.org' }) },
      });
      expect(previewFetch).not.toHaveBeenCalled();
      expect(sw.shown).toHaveLength(1);
      expect(sw.shown[0].title).toBe('New mail');
      expect(sw.shown[0].options.data).toEqual({ kind: 'mail-list' });

      // Label matches no registration (after sign-out): no preview call and no address in title.
      await cache.delete(relayRegistrationsKey(origin));
      await sw.dispatch('push', {
        data: { json: () => ({ kind: 'jmap-email-push', accountId: 'a', emailIds: ['m2'], accountLabel: 'signedout@example.org' }) },
      });
      expect(previewFetch).not.toHaveBeenCalled();
      expect(sw.shown).toHaveLength(2);
      expect(sw.shown[1].title).toBe('New mail');
      expect(sw.shown[1].title).not.toContain('signedout@example.org');
      expect(sw.shown[1].options.data).toEqual({ kind: 'mail-list' });

      // A push without a label still asks /api/push/preview without login or scope=login.
      const seenUrls: string[] = [];
      const unlabeledFetch = vi.fn(async (input: unknown) => {
        seenUrls.push(String(input));
        return new Response(JSON.stringify({
          unreadTotal: 1, slot: 0, login: 'fp-1',
          email: { id: 'm3', threadId: 't3', from: [{ name: 'Sender' }], subject: 'Hello' },
        }), { status: 200 });
      });
      const swUnlabeled = loadWorker({ buildId: 'b', caches: swCache, clients: [], fetch: unlabeledFetch });
      await swUnlabeled.dispatch('push', {
        data: { json: () => ({ kind: 'jmap-email-push', accountId: 'a', emailIds: ['m3'] }) },
      });
      expect(seenUrls).toHaveLength(1);
      expect(seenUrls[0]).not.toContain('login=');
      expect(seenUrls[0]).not.toContain('scope=login');
      expect(swUnlabeled.shown[0].title).toBe('Sender');
    });

    it('keeps a failed relay deletion as random id and relay only, retries when signed out, and drops it after 90 days', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const serverOne = new FakeJmapServer(SERVER_ONE, 'alice@one.example');
      const clientA = serverOne.client();
      useAccountStore.setState({
        accounts: [{ id: LOGIN_A, username: 'alice@one.example', serverUrl: SERVER_ONE, cookieSlot: 0, isConnected: true }] as never,
        activeAccountId: LOGIN_A,
      });

      await enableWebPush({ client: clientA, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false });
      const devA = localStorage.getItem(`bulwark.push.deviceClientId.v2.${LOGIN_A}`)!;

      // Sign out while the relay DELETE fails: local keys and cache are gone, only id + relay stay queued.
      relay.failDelete = true;
      await endWebPushForSignOut(clientA, LOGIN_A);
      purgeSignedOutData();

      expect(Object.keys(localStorage).filter((k) => k.startsWith('bulwark.push.'))).toEqual([]);
      const rawPending = localStorage.getItem(PENDING_RELAY_DELETES_KEY);
      expect(rawPending).not.toBeNull();
      expect(rawPending).not.toContain('alice');
      expect(rawPending).not.toContain('one.example');
      expect(JSON.parse(rawPending!)).toEqual([
        { id: devA, relay: RELAY, at: expect.any(Number) },
      ]);
      expect(relay.records.has(devA)).toBe(true);

      // Next start with nobody signed in: relay recovers and flushPendingRelayDeletes clears both.
      useAccountStore.setState({ accounts: [], activeAccountId: null });
      useAuthStore.setState({ activeAccountId: null, isAuthenticated: false, client: null });
      relay.failDelete = false;
      await flushPendingRelayDeletes();
      expect(relay.records.has(devA)).toBe(false);
      expect(localStorage.getItem(PENDING_RELAY_DELETES_KEY)).toBeNull();

      // Entries older than 90 days are dropped without contacting the relay.
      const staleAt = Date.now() - 91 * 24 * 60 * 60 * 1000;
      localStorage.setItem(PENDING_RELAY_DELETES_KEY, JSON.stringify([{ id: 'expired-id', relay: RELAY, at: staleAt }]));
      relay.deleted.length = 0;
      await flushPendingRelayDeletes();
      expect(relay.deleted).toEqual([]);
      expect(localStorage.getItem(PENDING_RELAY_DELETES_KEY)).toBeNull();
    });

    it('keeps a live relay record when push is turned off during a failed relay delete, turned back on, and pending deletes are flushed', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const client = new FakeJmapServer(SERVER_ONE, 'alice@one.example').client();
      useAccountStore.setState({
        accounts: [{ id: LOGIN_A, username: 'alice@one.example', serverUrl: SERVER_ONE, cookieSlot: 0, isConnected: true }] as never,
        activeAccountId: LOGIN_A,
      });
      const params = { client, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false };

      await enableWebPush(params);
      relay.failDelete = true;
      await disableWebPush({ client, loginId: LOGIN_A, relayBaseUrl: RELAY }).catch(() => undefined);
      expect(localStorage.getItem(PENDING_RELAY_DELETES_KEY)).toContain(RELAY);

      relay.failDelete = false;
      await enableWebPush(params);
      const dev = localStorage.getItem(`bulwark.push.deviceClientId.v2.${LOGIN_A}`)!;
      expect(localStorage.getItem(PENDING_RELAY_DELETES_KEY)).toBeNull();
      expect(relay.records.has(dev)).toBe(true);

      await flushPendingRelayDeletes();
      expect(await isWebPushEnabled(LOGIN_A)).toBe(true);
      expect(relay.records.has(dev)).toBe(true);
    });

    it('keeps a live relay record when switching to another relay during a failed delete, switching back, and flushing pending deletes', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const baseFetch = globalThis.fetch;
      const otherRelay = 'https://relay2.example';
      vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith(otherRelay) && init?.method === 'DELETE') {
          return Promise.resolve(new Response('{}', { status: 200 }));
        }
        return baseFetch(url.replace(otherRelay, RELAY), init);
      }));
      const client = new FakeJmapServer(SERVER_ONE, 'alice@one.example').client();
      useAccountStore.setState({
        accounts: [{ id: LOGIN_A, username: 'alice@one.example', serverUrl: SERVER_ONE, cookieSlot: 0, isConnected: true }] as never,
        activeAccountId: LOGIN_A,
      });
      const params = { client, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false };

      await enableWebPush(params);
      relay.failDelete = true;
      await enableWebPush({ ...params, relayBaseUrl: otherRelay });
      relay.failDelete = false;
      await enableWebPush(params);
      const dev = localStorage.getItem(`bulwark.push.deviceClientId.v2.${LOGIN_A}`)!;
      expect(localStorage.getItem(PENDING_RELAY_DELETES_KEY)).toBeNull();
      expect(relay.records.has(dev)).toBe(true);

      await flushPendingRelayDeletes();
      expect(await isWebPushEnabled(LOGIN_A)).toBe(true);
      expect(relay.records.has(dev)).toBe(true);
    });

    it('acquires the push lock, re-reads pending deletes before each request, and skips any id currently in use at that relay', async () => {
      installBrowserPush();
      const relay = new FakeRelay();
      relay.install();
      const baseFetch = globalThis.fetch;
      const client = new FakeJmapServer(SERVER_ONE, 'alice@one.example').client();
      useAccountStore.setState({
        accounts: [{ id: LOGIN_A, username: 'alice@one.example', serverUrl: SERVER_ONE, cookieSlot: 0, isConnected: true }] as never,
        activeAccountId: LOGIN_A,
      });
      await enableWebPush({ client, loginId: LOGIN_A, relayBaseUrl: RELAY, accountLabel: 'alice@one.example', inboxOnly: false });
      const liveDev = localStorage.getItem(`bulwark.push.deviceClientId.v2.${LOGIN_A}`)!;

      const staleId = '11111111111111111111111111111111';
      const reRegisteredInOtherTab = '22222222222222222222222222222222';
      relay.records.set(staleId, { endpoint: 'https://push.browser.example/old' });
      relay.records.set(reRegisteredInOtherTab, { endpoint: 'https://push.browser.example/other-tab' });
      // Seed pending list with: (1) a stale id, (2) an id that another tab unqueues while (1) is in flight,
      // and (3) the currently active login's live id (simulating a leftover entry from an earlier build).
      localStorage.setItem(PENDING_RELAY_DELETES_KEY, JSON.stringify([
        { id: staleId, relay: RELAY, at: Date.now() },
        { id: reRegisteredInOtherTab, relay: RELAY, at: Date.now() },
        { id: liveDev, relay: RELAY, at: Date.now() },
      ]));

      const lockRequests: string[] = [];
      let releaseFirstDelete!: () => void;
      let firstDeleteStarted!: () => void;
      const firstStarted = new Promise<void>((r) => { firstDeleteStarted = r; });

      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'DELETE' && url.endsWith(`/${staleId}`)) {
          firstDeleteStarted();
          await new Promise<void>((r) => { releaseFirstDelete = r; });
        }
        return baseFetch(input, init);
      }));

      Object.defineProperty(navigator, 'locks', {
        configurable: true,
        value: {
          request: async (name: string, cb: () => Promise<unknown>) => {
            lockRequests.push(name);
            return await cb();
          },
        },
      });
      try {
        const flushing = flushPendingRelayDeletes();
        await firstStarted;
        // Another tab unqueues reRegisteredInOtherTab while staleId's DELETE is in flight.
        const current = JSON.parse(localStorage.getItem(PENDING_RELAY_DELETES_KEY) ?? '[]') as Array<{ id: string }>;
        localStorage.setItem(
          PENDING_RELAY_DELETES_KEY,
          JSON.stringify(current.filter((e) => e.id !== reRegisteredInOtherTab)),
        );
        releaseFirstDelete();
        await flushing;
      } finally {
        delete (navigator as { locks?: unknown }).locks;
      }

      expect(lockRequests).toEqual(['bulwark-web-push']);
      expect(relay.records.has(staleId)).toBe(false);
      expect(relay.records.has(reRegisteredInOtherTab)).toBe(true);
      expect(relay.records.has(liveDev)).toBe(true);
      expect(localStorage.getItem(PENDING_RELAY_DELETES_KEY)).toBeNull();
    });
  });

  describe('randomized simulation across logins, outages, cleanup failures, sign-outs and 1.26.4 rollbacks', () => {
    it('settles with exact invariants across 2,000 randomized sequences including destroy and relay DELETE failures', async () => {
      const SEQUENCES = 2000;
      const keyBytes = new Uint8Array(65).fill(7);
      const makeBrowserSub = () => ({
        endpoint: 'https://push.browser.example/sub-1',
        options: { applicationServerKey: keyBytes.buffer },
        getKey: (name: string) => new Uint8Array(name === 'p256dh' ? 65 : 16).fill(name === 'p256dh' ? 1 : 2).buffer,
        unsubscribe: async () => true,
      });
      const browserSub = makeBrowserSub();
      let currentSub: typeof browserSub | null = browserSub;
      const registration = {
        pushManager: {
          getSubscription: async () => currentSub,
          subscribe: async () => {
            currentSub = browserSub;
            return browserSub;
          },
        },
      };
      let permissionRequests = 0;
      vi.stubGlobal('PushManager', class {});
      vi.stubGlobal('Notification', {
        permission: 'granted',
        requestPermission: async () => {
          permissionRequests++;
          return 'granted' as NotificationPermission;
        },
      });
      Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true,
        value: {
          getRegistration: async () => registration,
          register: async () => registration,
          ready: Promise.resolve(registration),
        },
      });

      const relayRecords = new Map<string, { endpoint: string; accountLabel?: string }>();
      let relayFailAll = false;
      let relayFailDeleteOnce = false;
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (relayFailAll) return new Response('down', { status: 503 });
        if (url === `${RELAY}/api/push/vapid-public-key`) {
          return new Response(JSON.stringify({ publicKey: VAPID_KEY }), { status: 200 });
        }
        if (url === `${RELAY}/api/push/register/web` && method === 'POST') {
          const body = JSON.parse(String(init?.body ?? '{}')) as {
            subscriptionId: string;
            subscription: { endpoint: string };
            accountLabel?: string;
          };
          relayRecords.set(body.subscriptionId, { endpoint: body.subscription.endpoint, accountLabel: body.accountLabel });
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (url.startsWith(`${RELAY}/api/push/verify/`)) {
          const deviceId = decodeURIComponent(url.slice(`${RELAY}/api/push/verify/`.length));
          return new Response(JSON.stringify({ verificationCode: `code-${deviceId}` }), { status: 200 });
        }
        if (url.startsWith(`${RELAY}/api/push/active/`)) {
          const deviceId = decodeURIComponent(url.slice(`${RELAY}/api/push/active/`.length));
          return relayRecords.has(deviceId)
            ? new Response(JSON.stringify({ active: true }), { status: 200 })
            : new Response(JSON.stringify({ error: 'Unknown subscription' }), { status: 404 });
        }
        if (url.startsWith(`${RELAY}/api/push/register/`) && method === 'DELETE') {
          if (relayFailDeleteOnce) {
            relayFailDeleteOnce = false;
            return new Response('delete failed', { status: 503 });
          }
          const deviceId = decodeURIComponent(url.slice(`${RELAY}/api/push/register/`.length));
          relayRecords.delete(deviceId);
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response('{}', { status: 404 });
      });

      const makeFastServer = (serverUrl: string, username: string, accountId: string) => {
        const subs = new Map<string, ServerSub>();
        let nextId = 1;
        const mailboxes = [
          { id: 'mb-inbox', accountId, role: 'inbox' },
          { id: 'mb-junk', accountId, role: 'junk' },
        ];
        const srv = {
          subs,
          down: false,
          failDestroyOnce: false,
          holdNextList: false,
          onListEntered: null as (() => void) | null,
          releaseList: null as (() => void) | null,
          client: null as unknown as IJMAPClient,
        };
        srv.client = {
          getAccountId: () => accountId,
          getUsername: () => username,
          getServerUrl: () => serverUrl,
          getCapabilities: () => ({ [EMAIL_PUSH_CAP]: {} }),
          hasAccountCapability: () => true,
          getAllMailboxes: async () => {
            if (srv.down) throw new Error('server down');
            return mailboxes;
          },
          listPushSubscriptions: async () => {
            if (srv.holdNextList) {
              srv.holdNextList = false;
              const entered = srv.onListEntered;
              srv.onListEntered = null;
              await new Promise<void>((resolve) => {
                srv.releaseList = resolve;
                entered?.();
              });
            }
            if (srv.down) throw new Error('server down');
            return [...subs.values()].map(({ verified: _v, ...rest }) => ({ ...rest }));
          },
          createPushSubscription: async (params: {
            deviceClientId: string;
            url: string;
            types: string[] | null;
            expires?: string;
            emailPush?: Record<string, EmailPushConfig>;
          }) => {
            if (srv.down) throw new Error('create failed');
            let id = `sub-${nextId++}`;
            while (subs.has(id)) id = `sub-${nextId++}`;
            subs.set(id, {
              id,
              deviceClientId: params.deviceClientId,
              url: params.url,
              keys: null,
              types: params.types,
              expires: params.expires ?? null,
              emailPush: params.emailPush ?? null,
              verified: false,
            });
            return id;
          },
          verifyPushSubscription: async (id: string) => {
            if (srv.down) throw new Error('server down');
            const record = subs.get(id);
            if (record) record.verified = true;
          },
          updatePushSubscription: async (id: string, patch: {
            expires?: string;
            types?: string[];
            emailPush?: Record<string, EmailPushConfig>;
          }) => {
            if (srv.down) throw new Error('server down');
            const record = subs.get(id);
            if (!record) throw new Error('notFound');
            if (patch.expires !== undefined) record.expires = patch.expires;
            if (patch.types !== undefined) record.types = patch.types;
            if (patch.emailPush !== undefined) record.emailPush = patch.emailPush;
          },
          destroyPushSubscription: async (id: string) => {
            if (srv.down || srv.failDestroyOnce) {
              srv.failDestroyOnce = false;
              throw new Error('destroy failed');
            }
            subs.delete(id);
          },
          disconnect: () => {},
        } as unknown as IJMAPClient;
        return srv;
      };

      let now = 1_750_000_000_000;
      const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
      try {
        for (let seed = 1; seed <= SEQUENCES; seed++) {
          localStorage.clear();
          relayRecords.clear();
          relayFailAll = false;
          relayFailDeleteOnce = false;
          currentSub = browserSub;
          resetWebPushResyncState();
          cacheStore = new FakeCaches();
          vi.stubGlobal('caches', cacheStore);
          now += 60 * 60 * 1000;

          let state = (seed * 2654435761) >>> 0;
          const rand = () => {
            state = (state + 0x6D2B79F5) >>> 0;
            let t = Math.imul(state ^ (state >>> 15), 1 | state);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
          };
          const pick = <T,>(arr: T[]): T => arr[Math.floor(rand() * arr.length)];

          interface SimLogin {
            id: string;
            username: string;
            serverUrl: string;
            jmapAccountId: string;
            server: ReturnType<typeof makeFastServer>;
            present: boolean;
            online: boolean;
            awaitingSignIn: boolean;
            wantsPush: boolean;
            inboxOnly: boolean;
          }

          const s1 = makeFastServer(SERVER_ONE, 'alice@one.example', SHARED_JMAP_ID);
          const s2 = makeFastServer(SERVER_TWO, 'bob@two.example', SHARED_JMAP_ID);
          const s3 = makeFastServer(SERVER_TWO, 'carol@two.example', 'b');
          const logins: SimLogin[] = [
            { id: LOGIN_A, username: 'alice@one.example', serverUrl: SERVER_ONE, jmapAccountId: SHARED_JMAP_ID, server: s1, present: true, online: true, awaitingSignIn: false, wantsPush: rand() < 0.7, inboxOnly: rand() < 0.5 },
            { id: LOGIN_B, username: 'bob@two.example', serverUrl: SERVER_TWO, jmapAccountId: SHARED_JMAP_ID, server: s2, present: true, online: rand() < 0.6, awaitingSignIn: false, wantsPush: rand() < 0.7, inboxOnly: rand() < 0.5 },
            { id: 'carol@two.example@two.example', username: 'carol@two.example', serverUrl: SERVER_TWO, jmapAccountId: 'b', server: s3, present: rand() < 0.75, online: rand() < 0.7, awaitingSignIn: false, wantsPush: rand() < 0.5, inboxOnly: false },
          ];

          const syncStores = () => {
            const present = logins.filter((l) => l.present);
            const connected = new Map<string, IJMAPClient>();
            for (const l of present) {
              if (l.online && !l.awaitingSignIn) connected.set(l.id, l.server.client);
            }
            const active = present.find((l) => connected.has(l.id)) ?? present[0] ?? null;
            useAccountStore.setState({
              accounts: present.map((l, idx) => ({
                id: l.id,
                username: l.username,
                serverUrl: l.serverUrl,
                cookieSlot: idx,
                isConnected: connected.has(l.id),
                awaitingSignIn: l.awaitingSignIn,
              })) as never,
              activeAccountId: active?.id ?? null,
            });
            useAuthStore.setState({
              activeAccountId: active?.id ?? null,
              isAuthenticated: !!active,
              client: (active ? connected.get(active.id) ?? null : null) as never,
              getAllConnectedClients: () => new Map(connected) as never,
              getClientForAccount: (id: string) => (connected.get(id) ?? null) as never,
            });
          };

          const simulate1264Enable = async (l: SimLogin, skipCacheWrite = false) => {
            const existingDev = localStorage.getItem(`bulwark.push.deviceClientId.v1.${l.jmapAccountId}`);
            const dev = existingDev ?? `1264${Math.floor(rand() * 1e12).toString(16).padStart(28, '0').slice(0, 28)}`;
            const existingOnServer = [...l.server.subs.values()].find((s) => s.deviceClientId === dev);
            let subId: string;
            if (existingOnServer) {
              subId = existingOnServer.id;
            } else {
              subId = await l.server.client.createPushSubscription({
                deviceClientId: dev,
                url: `${RELAY}/api/push/jmap/${dev}`,
                types: [],
                expires: new Date(now + 60 * 86400_000).toISOString(),
              });
              await l.server.client.verifyPushSubscription(subId, `code-${dev}`);
            }
            relayRecords.set(dev, { endpoint: browserSub.endpoint, accountLabel: l.username });
            localStorage.setItem(`bulwark.push.deviceClientId.v1.${l.jmapAccountId}`, dev);
            localStorage.setItem(`bulwark.push.subscriptionId.v1.${l.jmapAccountId}`, subId);
            localStorage.setItem(`bulwark.push.relayBase.v1.${l.jmapAccountId}`, RELAY);
            if (!skipCacheWrite) {
              const cache = await cacheStore.open('bulwark-push-state-v1');
              const key = relayRegistrationsKey(window.location.origin);
              const existing = (await (await cache.match(key))?.json().catch(() => null)) as { entries?: Record<string, unknown> } | null;
              await cache.put(key, new Response(JSON.stringify({
                applicationServerKey: VAPID_KEY,
                entries: { ...(existing?.entries ?? {}), [l.jmapAccountId]: { relay: RELAY, subscriptionId: dev, accountLabel: l.username } },
              }), { headers: { 'Content-Type': 'application/json' } }));
            }
            l.wantsPush = true;
          };

          const trace: string[] = [];
          syncStores();
          trace.push(`init wants=${logins.map((l) => `${l.id.split('@')[0]}:${l.present ? (l.wantsPush ? 'on' : 'off') : 'out'}`).join(',')}`);
          for (const l of logins) {
            if (l.present && l.wantsPush) await simulate1264Enable(l, false);
          }

          // 14 randomized events per sequence (28,000 events across 2,000 sequences).
          for (let step = 0; step < 14; step++) {
            const l = pick(logins);
            const action = rand();
            syncStores();

            if (!l.present) {
              if (action < 0.22) {
                l.present = true;
                l.online = true;
                l.awaitingSignIn = false;
                l.wantsPush = false;
                trace.push(`s${step} rejoin ${l.id.split('@')[0]}`);
                syncStores();
              }
              continue;
            }

            if (action < 0.12) {
              if (rand() < 0.5) l.online = !l.online;
              else l.awaitingSignIn = !l.awaitingSignIn;
              trace.push(`s${step} conn ${l.id.split('@')[0]} on=${l.online} await=${l.awaitingSignIn}`);
              syncStores();
            } else if (action < 0.44) {
              // Renewal attempt with random outages, destroyPushSubscription failure, or relay DELETE failure.
              if (l.online && !l.awaitingSignIn) {
                const fault = rand();
                if (fault < 0.15) relayFailAll = true;
                else if (fault < 0.28) l.server.down = true;
                else if (fault < 0.50) l.server.failDestroyOnce = true;
                else if (fault < 0.72) relayFailDeleteOnce = true;
                else if (fault < 0.85) {
                  l.server.failDestroyOnce = true;
                  relayFailDeleteOnce = true;
                }
                trace.push(`s${step} resync ${l.id.split('@')[0]} f=${relayFailAll ? 'rAll' : l.server.down ? 'sDown' : `${l.server.failDestroyOnce ? 'd' : ''}${relayFailDeleteOnce ? 'D' : ''}`}`);
                await resyncWebPush({ client: l.server.client, loginId: l.id, relayBaseUrl: RELAY, accountLabel: l.username, inboxOnly: l.inboxOnly });
                relayFailAll = false;
                relayFailDeleteOnce = false;
                l.server.down = false;
                l.server.failDestroyOnce = false;
              }
            } else if (action < 0.58) {
              if (l.online && !l.awaitingSignIn) {
                if (!l.wantsPush) {
                  if (rand() < 0.25) l.server.failDestroyOnce = true;
                  if (rand() < 0.25) relayFailDeleteOnce = true;
                  trace.push(`s${step} enable ${l.id.split('@')[0]} d=${l.server.failDestroyOnce} D=${relayFailDeleteOnce}`);
                  await enableWebPush({ client: l.server.client, loginId: l.id, relayBaseUrl: RELAY, accountLabel: l.username, inboxOnly: l.inboxOnly });
                  l.server.failDestroyOnce = false;
                  relayFailDeleteOnce = false;
                  l.wantsPush = true;
                } else {
                  if (rand() < 0.5) relayFailDeleteOnce = true;
                  trace.push(`s${step} disable ${l.id.split('@')[0]} D=${relayFailDeleteOnce}`);
                  await disableWebPush({ client: l.server.client, loginId: l.id, relayBaseUrl: RELAY }).catch(() => undefined);
                  relayFailDeleteOnce = false;
                  l.wantsPush = false;
                }
              }
            } else if (action < 0.66) {
              // Simulated page start: flush pending relay deletes without running renewals,
              // and verify no login with a live v2 registration lost its relay record.
              trace.push(`s${step} start-flush`);
              const liveBeforeFlush: Array<{ loginId: string; dev: string }> = [];
              for (const x of logins) {
                if (!x.present || !x.wantsPush) continue;
                const dev = localStorage.getItem(`bulwark.push.deviceClientId.v2.${x.id}`);
                const sub = localStorage.getItem(`bulwark.push.subscriptionId.v2.${x.id}`);
                if (dev && sub && relayRecords.has(dev)) liveBeforeFlush.push({ loginId: x.id, dev });
              }
              resetWebPushResyncState();
              await flushPendingRelayDeletes();
              for (const { loginId, dev } of liveBeforeFlush) {
                expect(relayRecords.has(dev), `seed ${seed} flush dropped live ${loginId}\n${trace.join('\n')}`).toBe(true);
              }
            } else if (action < 0.74) {
              // Rollback to 1.26.4 and re-enable there, then come back forward.
              if (l.online && !l.awaitingSignIn && l.wantsPush) {
                trace.push(`s${step} 1264 ${l.id.split('@')[0]}`);
                await simulate1264Enable(l, false);
                now += 16 * 60 * 1000;
              }
            } else if (action < 0.81) {
              l.inboxOnly = !l.inboxOnly;
              if (l.online && !l.awaitingSignIn && l.wantsPush) {
                trace.push(`s${step} filter ${l.id.split('@')[0]}`);
                await resyncWebPush({ client: l.server.client, loginId: l.id, relayBaseUrl: RELAY, accountLabel: l.username, inboxOnly: l.inboxOnly, force: true });
              }
            } else if (action < 0.87) {
              if (rand() < 0.4) relayFailDeleteOnce = true;
              trace.push(`s${step} signout ${l.id.split('@')[0]} on=${l.online && !l.awaitingSignIn} D=${relayFailDeleteOnce}`);
              if (l.online && !l.awaitingSignIn) {
                await endWebPushForSignOut(l.server.client, l.id);
              } else {
                await dropWebPushRegistrationForLogin(l.id);
                l.server.subs.clear();
              }
              relayFailDeleteOnce = false;
              l.present = false;
              l.wantsPush = false;
              syncStores();
            } else if (action < 0.93) {
              // Sign out while a renewal request for this login is hanging in flight.
              if (l.online && !l.awaitingSignIn && l.wantsPush) {
                trace.push(`s${step} hang-signout ${l.id.split('@')[0]}`);
                l.server.holdNextList = true;
                const listEntered = new Promise<void>((resolve) => { l.server.onListEntered = resolve; });
                const inflight = resyncWebPush({
                  client: l.server.client,
                  loginId: l.id,
                  relayBaseUrl: RELAY,
                  accountLabel: l.username,
                  inboxOnly: l.inboxOnly,
                  force: true,
                });
                await Promise.race([listEntered, inflight.then(() => undefined)]);
                l.server.holdNextList = false;
                l.server.onListEntered = null;
                await endWebPushForSignOut(l.server.client, l.id);
                l.present = false;
                l.wantsPush = false;
                syncStores();
                const release = l.server.releaseList;
                l.server.releaseList = null;
                release?.();
                await inflight;
              }
            } else {
              // Advance virtual clock past the 15-minute retry window.
              now += 16 * 60 * 1000;
            }
          }

          // Settle phase: everything answers again, every present login is online,
          // and the 15-minute retry window has passed (no resetWebPushResyncState).
          relayFailAll = false;
          relayFailDeleteOnce = false;
          for (const l of logins) {
            l.server.down = false;
            l.server.failDestroyOnce = false;
            l.server.holdNextList = false;
            if (l.present) {
              l.online = true;
              l.awaitingSignIn = false;
            }
          }
          syncStores();
          now += 16 * 60 * 1000;
          await flushPendingRelayDeletes();
          // Three passes with retry-window advance between them so failed destroys,
          // then failed DELETEs, then cross-account v1 retirements all settle cleanly.
          for (let pass = 0; pass < 3; pass++) {
            for (const l of logins) {
              if (l.present) {
                await resyncWebPush({ client: l.server.client, loginId: l.id, relayBaseUrl: RELAY, accountLabel: l.username, inboxOnly: l.inboxOnly });
              }
            }
            now += 16 * 60 * 1000;
          }
          await flushPendingRelayDeletes();
          expect(localStorage.getItem(PENDING_RELAY_DELETES_KEY), `seed ${seed} pending deletes\n${trace.join('\n')}`).toBeNull();

          // Verify all invariants for this seed:
          const relayEntries = await readRelayRegistrations();
          const expectedRelayDevices = new Set<string>();
          for (const l of logins) {
            if (l.present && l.wantsPush) {
              expect(l.server.subs.size, `seed ${seed} ${l.id} subs\n${trace.join('\n')}`).toBe(1);
              const [onlySub] = [...l.server.subs.values()];
              expect(onlySub.verified, `seed ${seed} ${l.id} verified\n${trace.join('\n')}`).toBe(true);
              expect(relayRecords.get(onlySub.deviceClientId)?.accountLabel, `seed ${seed} ${l.id} relay\n${trace.join('\n')}`).toBe(l.username);
              expect(relayEntries[l.id], `seed ${seed} ${l.id} cache\n${trace.join('\n')}`).toMatchObject({
                subscriptionId: onlySub.deviceClientId,
                accountLabel: l.username,
                perLogin: true,
              });
              expectedRelayDevices.add(onlySub.deviceClientId);
            } else {
              expect(l.server.subs.size, `seed ${seed} ${l.id} off subs\n${trace.join('\n')}`).toBe(0);
              expect(relayEntries[l.id], `seed ${seed} ${l.id} off cache`).toBeUndefined();
              if (!l.present) {
                const addrKeys = Object.keys(localStorage).filter((k) => k.startsWith('bulwark.push.') && k.includes(l.id));
                expect(addrKeys, `seed ${seed} ${l.id} addr keys`).toEqual([]);
              }
            }
          }
          expect([...relayRecords.keys()].sort(), `seed ${seed} relay records\n${trace.join('\n')}`).toEqual([...expectedRelayDevices].sort());
          const legacyLeftKeys = Object.keys(localStorage).filter((k) => k.startsWith('bulwark.push.') && k.includes('.v1.'));
          expect(legacyLeftKeys, `seed ${seed} v1 keys\n${trace.join('\n')}`).toEqual([]);
          if (expectedRelayDevices.size > 0) {
            const rawCache = await (await (await cacheStore.open('bulwark-push-state-v1')).match(relayRegistrationsKey(window.location.origin)))?.json();
            expect(rawCache?.legacyLeft, `seed ${seed} legacyLeft\n${trace.join('\n')}`).toBe(false);
          }
        }
        expect(permissionRequests).toBe(0);
      } finally {
        nowSpy.mockRestore();
      }
    }, 60_000);
  });
});
