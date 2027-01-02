// Encrypted JMAP push subscription negotiation for servers that require
// RFC 8291 keys (Fastmail), through lib/jmap/core/push-subscriptions.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { JmapMethodCall, JmapMethodResponse } from '@/lib/jmap/core/protocol';
import type { JmapTransport, SessionLimits } from '@/lib/jmap/core/transport';
import {
  createPushSubscription,
  destroyPushSubscription,
  listPushSubscriptions,
  updatePushSubscription,
  verifyPushSubscription,
} from '@/lib/jmap/core/push-subscriptions';
import {
  disableWebPush,
  dropAllWebPushRegistrations,
  dropWebPushRegistrationForLogin,
  enableWebPush,
  endWebPushForSignOut,
  resetWebPushResyncState,
  resyncWebPush,
} from '@/lib/web-push';
import { webPushErrorKey } from '@/lib/web-push-errors';

const RELAY_NEW = 'https://relay-new.example';
const RELAY_OLD = 'https://relay-old.example';

const KEYS_A = {
  p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
};
const KEYS_B = {
  p256dh: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  auth: 'DGv6ra1nlYgDCS1FRnbzlw',
};

const FASTMAIL_LOGIN = 'alice@fastmail.example@https://api.fastmail.com';
const STALWART_LOGIN = 'bob@stalwart.example@https://mail.stalwart.example';
const SHARED_JMAP_ID = 'a';

interface FakeSub {
  id: string;
  deviceClientId: string;
  url: string;
  keys: { p256dh: string; auth: string } | null;
  expires: string;
  types: string[];
  verified: boolean;
}

const LIMITS: SessionLimits = {
  maxCallsInRequest: 16,
  maxObjectsInGet: 500,
  maxObjectsInSet: 500,
  maxSizeUpload: 50_000_000,
  maxConcurrentRequests: 4,
};

function makeFakeJmapClient(options: {
  accountId?: string;
  username?: string;
  serverUrl?: string;
  requireKeys?: boolean;
  refuseKeys?: boolean;
  emailPushCapability?: boolean;
}) {
  let seq = 0;
  const accountId = options.accountId ?? SHARED_JMAP_ID;
  const subs = new Map<string, FakeSub>();
  const requests: Array<{ method: string; args: Record<string, unknown>; using?: string[] }> = [];
  const createPayloads: Array<Record<string, unknown>> = [];
  const destroyed: string[] = [];

  const transport: JmapTransport = {
    async request(calls: JmapMethodCall[], using?: string[]) {
      const methodResponses: JmapMethodResponse[] = calls.map(([method, rawArgs, callId]) => {
        const args = (rawArgs ?? {}) as Record<string, unknown>;
        requests.push({ method, args, using });

        if (method === 'PushSubscription/get') {
          const list = [...subs.values()].map(({ id, deviceClientId, expires, types }) => ({
            id,
            deviceClientId,
            expires,
            types,
          }));
          return [method, { list }, callId];
        }

        if (method === 'PushSubscription/set') {
          const create = args.create as { new?: Record<string, unknown> } | undefined;
          if (create?.new) {
            const payload = create.new;
            createPayloads.push(payload);
            const keys = payload.keys as { p256dh?: unknown; auth?: unknown } | undefined;
            if (options.requireKeys && (!keys || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string')) {
              return [method, {
                notCreated: {
                  new: {
                    type: 'invalidProperties',
                    properties: ['keys'],
                    description: "Field 'keys' in 'pushSubscription' is not valid: keys must be present — Web Push delivery is always encrypted (RFC 8291)",
                  },
                },
              }, callId];
            }
            if (options.refuseKeys && keys) {
              return [method, {
                notCreated: {
                  new: {
                    type: 'invalidProperties',
                    properties: ['keys'],
                    description: 'keys are not supported by this server',
                  },
                },
              }, callId];
            }
            const id = `sub-${++seq}`;
            const expires = new Date(Date.now() + 7 * 86400_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
            subs.set(id, {
              id,
              deviceClientId: String(payload.deviceClientId),
              url: String(payload.url),
              keys: keys ? { p256dh: String(keys.p256dh), auth: String(keys.auth) } : null,
              expires,
              types: Array.isArray(payload.types) ? [...(payload.types as string[])] : [],
              verified: false,
            });
            return [method, { created: { new: { id, expires } } }, callId];
          }

          const update = args.update as Record<string, Record<string, unknown>> | undefined;
          if (update) {
            const updated: Record<string, null> = {};
            for (const [id, patch] of Object.entries(update)) {
              const s = subs.get(id);
              if (!s) return [method, { notUpdated: { [id]: { type: 'notFound' } } }, callId];
              if (typeof patch.verificationCode === 'string') s.verified = true;
              if (typeof patch.expires === 'string') s.expires = patch.expires;
              updated[id] = null;
            }
            return [method, { updated }, callId];
          }

          const destroy = args.destroy as string[] | undefined;
          if (destroy) {
            const done: string[] = [];
            for (const id of destroy) {
              subs.delete(id);
              destroyed.push(id);
              done.push(id);
            }
            return [method, { destroyed: done }, callId];
          }
        }

        return ['error', { type: 'unknownMethod' }, callId];
      });
      return { methodResponses };
    },
    upload: async () => new Response('{}'),
    download: async () => new Response(''),
    accountFor: () => accountId,
    account: () => undefined,
    hasCapability: (cap: string) =>
      cap === 'urn:ietf:params:jmap:emailpush' ? Boolean(options.emailPushCapability) : cap === 'urn:ietf:params:jmap:core',
    limits: () => LIMITS,
  };

  const client = {
    getAccountId: () => accountId,
    getUsername: () => options.username ?? 'user@example',
    getServerUrl: () => options.serverUrl ?? 'https://mail.example',
    getCapabilities: () => (options.emailPushCapability ? { 'urn:ietf:params:jmap:emailpush': {} } : {}),
    hasAccountCapability: (cap: string) => cap === 'urn:ietf:params:jmap:emailpush' && Boolean(options.emailPushCapability),
    getAllMailboxes: vi.fn(async () => [
      { id: 'mb-inbox', name: 'Inbox', role: 'inbox', accountId },
      { id: 'mb-junk', name: 'Junk', role: 'junk', accountId },
    ]),
    listPushSubscriptions: () => listPushSubscriptions(transport),
    createPushSubscription: (params: Parameters<typeof createPushSubscription>[1]) => createPushSubscription(transport, params),
    verifyPushSubscription: (id: string, code: string) => verifyPushSubscription(transport, id, code),
    updatePushSubscription: (id: string, patch: Parameters<typeof updatePushSubscription>[2]) =>
      updatePushSubscription(transport, id, patch),
    destroyPushSubscription: (id: string) => destroyPushSubscription(transport, id),
  } as unknown as IJMAPClient;

  return { client, subs, requests, createPayloads, destroyed };
}

function installPushBrowser() {
  const cacheEntries = new Map<string, string>();
  const fakeCache = {
    match: vi.fn(async (key: string) => {
      const body = cacheEntries.get(key);
      return body === undefined ? undefined : new Response(body, { headers: { 'content-type': 'application/json' } });
    }),
    put: vi.fn(async (key: string, res: Response) => {
      cacheEntries.set(key, await res.text());
    }),
    delete: vi.fn(async (key: string) => cacheEntries.delete(key)),
    keys: vi.fn(async () => [...cacheEntries.keys()].map((u) => new Request(`https://app.example${u}`))),
  };
  vi.stubGlobal('caches', {
    open: vi.fn(async () => fakeCache),
    delete: vi.fn(async () => {
      cacheEntries.clear();
      return true;
    }),
  });

  const browserSub = {
    endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/test',
    options: { applicationServerKey: new Uint8Array([65, 66, 67]).buffer as ArrayBuffer | null },
    getKey: () => new Uint8Array([1, 2, 3]).buffer,
    unsubscribe: vi.fn(async () => true),
  };
  const registration = {
    pushManager: {
      getSubscription: vi.fn(async () => browserSub),
      subscribe: vi.fn(async () => browserSub),
    },
  };
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      getRegistration: vi.fn(async () => registration),
      register: vi.fn(async () => registration),
      ready: Promise.resolve(registration),
    },
  });
  (window as unknown as { PushManager: unknown }).PushManager = class {};
  (window as unknown as { Notification: unknown }).Notification = { permission: 'granted' };
  (globalThis as unknown as { Notification: unknown }).Notification = { permission: 'granted' };
  return { cacheEntries };
}

function installRelayFetch(keysByBase: Record<string, unknown>) {
  const calls: Array<{ method: string; url: string }> = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ method, url });
    const base = Object.keys(keysByBase).find((b) => url.startsWith(b));
    const json = (body: unknown, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    }) as Response;

    if (url.endsWith('/api/push/vapid-public-key')) return json({ publicKey: 'QUJD' });
    if (url.endsWith('/api/push/register/web') && method === 'POST') {
      const jmapKeys = base ? keysByBase[base] : null;
      return json(jmapKeys ? { ok: true, jmapKeys } : { ok: true });
    }
    if (url.includes('/api/push/register/') && method === 'DELETE') return json({ ok: true });
    if (url.includes('/api/push/verify/')) return json({ verificationCode: 'FM-VERIFY-123' });
    if (url.includes('/api/push/active/')) return json({ error: 'Unknown subscription' }, 404);
    throw new Error(`unexpected fetch: ${method} ${url}`);
  }));
  return calls;
}

describe('encrypted JMAP push subscriptions (Fastmail)', () => {
  let cacheEntries: Map<string, string>;

  beforeEach(() => {
    localStorage.clear();
    resetWebPushResyncState();
    ({ cacheEntries } = installPushBrowser());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('tries keyless first on Fastmail, retries with relay keys, remembers per login, and keeps keys out of the worker cache', async () => {
    const fastmail = makeFakeJmapClient({
      username: 'alice@fastmail.example',
      serverUrl: 'https://api.fastmail.com',
      requireKeys: true,
    });
    installRelayFetch({ [RELAY_NEW]: KEYS_A });

    const first = await enableWebPush({
      client: fastmail.client,
      loginId: FASTMAIL_LOGIN,
      relayBaseUrl: RELAY_NEW,
      accountLabel: 'alice@fastmail.example',
      inboxOnly: false,
    });

    expect(fastmail.createPayloads).toHaveLength(2);
    expect(fastmail.createPayloads[0].keys).toBeUndefined();
    expect(fastmail.createPayloads[1].keys).toEqual(KEYS_A);
    // RFC 8620 §1.4: UTCDate without fractional seconds.
    expect(fastmail.createPayloads[1].expires).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(fastmail.subs.get(first.subscriptionId)?.verified).toBe(true);
    expect(localStorage.getItem(`bulwark.push.requiresKeys.v2.${FASTMAIL_LOGIN}`)).toBe('1');
    expect(JSON.parse(localStorage.getItem(`bulwark.push.subscriptionKeys.v2.${FASTMAIL_LOGIN}`)!)).toEqual(KEYS_A);
    for (const cached of cacheEntries.values()) {
      expect(cached).not.toContain(KEYS_A.p256dh);
      expect(cached).not.toContain(KEYS_A.auth);
    }

    // Reuse with matching relay keys creates nothing new.
    const reused = await enableWebPush({
      client: fastmail.client,
      loginId: FASTMAIL_LOGIN,
      relayBaseUrl: RELAY_NEW,
      inboxOnly: false,
    });
    expect(reused.subscriptionId).toBe(first.subscriptionId);
    expect(fastmail.createPayloads).toHaveLength(2);

    // Next creation sends keys on the first try without the keyless detour.
    const recreated = await enableWebPush({
      client: fastmail.client,
      loginId: FASTMAIL_LOGIN,
      relayBaseUrl: RELAY_NEW,
      forceRecreate: true,
      inboxOnly: false,
    });
    expect(recreated.subscriptionId).not.toBe(first.subscriptionId);
    expect(fastmail.createPayloads).toHaveLength(3);
    expect(fastmail.createPayloads[2].keys).toEqual(KEYS_A);
    expect(fastmail.destroyed).toContain(first.subscriptionId);
  });

  it('reports an update-relay error when the relay returns no keys and keeps any working registration untouched', async () => {
    const fastmail = makeFakeJmapClient({ requireKeys: true });
    installRelayFetch({ [RELAY_OLD]: null, [RELAY_NEW]: KEYS_A });

    const err = await enableWebPush({
      client: fastmail.client,
      loginId: FASTMAIL_LOGIN,
      relayBaseUrl: RELAY_OLD,
      inboxOnly: false,
    }).catch((e) => e);
    expect(webPushErrorKey(err)).toBe('error_relay_no_encryption');

    // A malformed key object from a relay is treated the same as no keys.
    installRelayFetch({ [RELAY_OLD]: { p256dh: 'not valid base64!', auth: 'ok' } });
    const badKeyErr = await enableWebPush({
      client: fastmail.client,
      loginId: FASTMAIL_LOGIN,
      relayBaseUrl: RELAY_OLD,
      inboxOnly: false,
    }).catch((e) => e);
    expect(webPushErrorKey(badKeyErr)).toBe('error_relay_no_encryption');

    // Moving from a working relay to an old relay fails cleanly without losing the working subscription keys.
    installRelayFetch({ [RELAY_NEW]: KEYS_A, [RELAY_OLD]: null });
    const working = await enableWebPush({
      client: fastmail.client,
      loginId: FASTMAIL_LOGIN,
      relayBaseUrl: RELAY_NEW,
      inboxOnly: false,
    });
    const moveErr = await enableWebPush({
      client: fastmail.client,
      loginId: FASTMAIL_LOGIN,
      relayBaseUrl: RELAY_OLD,
      forceRecreate: true,
      inboxOnly: false,
    }).catch((e) => e);
    expect(webPushErrorKey(moveErr)).toBe('error_relay_no_encryption');
    expect(localStorage.getItem(`bulwark.push.subscriptionId.v2.${FASTMAIL_LOGIN}`)).toBe(working.subscriptionId);
    expect(JSON.parse(localStorage.getItem(`bulwark.push.subscriptionKeys.v2.${FASTMAIL_LOGIN}`)!)).toEqual(KEYS_A);
  });

  it('replaces the subscription when the relay changes its keys', async () => {
    const fastmail = makeFakeJmapClient({ requireKeys: true });
    installRelayFetch({ [RELAY_NEW]: KEYS_A });

    const first = await enableWebPush({
      client: fastmail.client,
      loginId: FASTMAIL_LOGIN,
      relayBaseUrl: RELAY_NEW,
      inboxOnly: false,
    });
    expect(fastmail.subs.get(first.subscriptionId)?.keys).toEqual(KEYS_A);

    // Relay rotates or loses its record and returns KEYS_B: resync replaces the subscription automatically.
    installRelayFetch({ [RELAY_NEW]: KEYS_B });
    resetWebPushResyncState();
    const resynced = await resyncWebPush({
      client: fastmail.client,
      loginId: FASTMAIL_LOGIN,
      relayBaseUrl: RELAY_NEW,
      inboxOnly: false,
    });

    expect(resynced).toBe(true);
    const nextId = localStorage.getItem(`bulwark.push.subscriptionId.v2.${FASTMAIL_LOGIN}`);
    expect(nextId).toBeTruthy();
    expect(nextId).not.toBe(first.subscriptionId);
    expect(fastmail.subs.get(nextId!)?.keys).toEqual(KEYS_B);
    expect(fastmail.subs.get(nextId!)?.verified).toBe(true);
    expect(fastmail.destroyed).toContain(first.subscriptionId);
    expect(JSON.parse(localStorage.getItem(`bulwark.push.subscriptionKeys.v2.${FASTMAIL_LOGIN}`)!)).toEqual(KEYS_B);
    // Went straight with KEYS_B, no keyless detour.
    expect(fastmail.createPayloads).toHaveLength(3);
    expect(fastmail.createPayloads[2].keys).toEqual(KEYS_B);
  });

  it('forgets requiresKeys when a server later refuses keys or accepts keyless', async () => {
    const fastmail = makeFakeJmapClient({ requireKeys: true });
    installRelayFetch({ [RELAY_NEW]: KEYS_A, [RELAY_OLD]: null });
    await enableWebPush({
      client: fastmail.client,
      loginId: FASTMAIL_LOGIN,
      relayBaseUrl: RELAY_NEW,
      inboxOnly: false,
    });
    expect(localStorage.getItem(`bulwark.push.requiresKeys.v2.${FASTMAIL_LOGIN}`)).toBe('1');

    // Server now refuses keys -> forgets flag and retries keyless once.
    const refusing = makeFakeJmapClient({ refuseKeys: true });
    await enableWebPush({
      client: refusing.client,
      loginId: FASTMAIL_LOGIN,
      relayBaseUrl: RELAY_NEW,
      forceRecreate: true,
      inboxOnly: false,
    });
    expect(refusing.createPayloads).toHaveLength(2);
    expect(refusing.createPayloads[0].keys).toEqual(KEYS_A);
    expect(refusing.createPayloads[1].keys).toBeUndefined();
    expect(localStorage.getItem(`bulwark.push.requiresKeys.v2.${FASTMAIL_LOGIN}`)).toBeNull();
    expect(localStorage.getItem(`bulwark.push.subscriptionKeys.v2.${FASTMAIL_LOGIN}`)).toBeNull();

    // Server accepts keyless with an older relay -> forgets remembered requiresKeys too.
    localStorage.setItem(`bulwark.push.requiresKeys.v2.${FASTMAIL_LOGIN}`, '1');
    const plain = makeFakeJmapClient({ requireKeys: false });
    await enableWebPush({
      client: plain.client,
      loginId: FASTMAIL_LOGIN,
      relayBaseUrl: RELAY_OLD,
      forceRecreate: true,
      inboxOnly: false,
    });
    expect(plain.createPayloads).toHaveLength(1);
    expect(plain.createPayloads[0].keys).toBeUndefined();
    expect(localStorage.getItem(`bulwark.push.requiresKeys.v2.${FASTMAIL_LOGIN}`)).toBeNull();
    expect(localStorage.getItem(`bulwark.push.subscriptionKeys.v2.${FASTMAIL_LOGIN}`)).toBeNull();
  });

  it('removes stored key state when notifications are turned off and on sign-out', async () => {
    const fastmail = makeFakeJmapClient({ requireKeys: true });
    installRelayFetch({ [RELAY_NEW]: KEYS_A });

    // 1. Turning notifications off clears both keys, so re-enabling probes keyless first.
    await enableWebPush({
      client: fastmail.client,
      loginId: FASTMAIL_LOGIN,
      relayBaseUrl: RELAY_NEW,
      inboxOnly: false,
    });
    await disableWebPush({ client: fastmail.client, loginId: FASTMAIL_LOGIN, relayBaseUrl: RELAY_NEW });
    expect(localStorage.getItem(`bulwark.push.requiresKeys.v2.${FASTMAIL_LOGIN}`)).toBeNull();
    expect(localStorage.getItem(`bulwark.push.subscriptionKeys.v2.${FASTMAIL_LOGIN}`)).toBeNull();

    fastmail.createPayloads.length = 0;
    await enableWebPush({
      client: fastmail.client,
      loginId: FASTMAIL_LOGIN,
      relayBaseUrl: RELAY_NEW,
      inboxOnly: false,
    });
    expect(fastmail.createPayloads).toHaveLength(2);
    expect(fastmail.createPayloads[0].keys).toBeUndefined();
    expect(fastmail.createPayloads[1].keys).toEqual(KEYS_A);

    // 2. Single-login sign-out clears both keys.
    await endWebPushForSignOut(fastmail.client, FASTMAIL_LOGIN);
    expect(localStorage.getItem(`bulwark.push.requiresKeys.v2.${FASTMAIL_LOGIN}`)).toBeNull();
    expect(localStorage.getItem(`bulwark.push.subscriptionKeys.v2.${FASTMAIL_LOGIN}`)).toBeNull();

    // 3. Offline login drop and sign-out-all clear both keys.
    await enableWebPush({
      client: fastmail.client,
      loginId: FASTMAIL_LOGIN,
      relayBaseUrl: RELAY_NEW,
      inboxOnly: false,
    });
    await dropWebPushRegistrationForLogin(FASTMAIL_LOGIN);
    expect(localStorage.getItem(`bulwark.push.requiresKeys.v2.${FASTMAIL_LOGIN}`)).toBeNull();
    expect(localStorage.getItem(`bulwark.push.subscriptionKeys.v2.${FASTMAIL_LOGIN}`)).toBeNull();

    await enableWebPush({
      client: fastmail.client,
      loginId: FASTMAIL_LOGIN,
      relayBaseUrl: RELAY_NEW,
      inboxOnly: false,
    });
    await dropAllWebPushRegistrations();
    expect(localStorage.getItem(`bulwark.push.requiresKeys.v2.${FASTMAIL_LOGIN}`)).toBeNull();
    expect(localStorage.getItem(`bulwark.push.subscriptionKeys.v2.${FASTMAIL_LOGIN}`)).toBeNull();
  });

  it('isolates two logins with the same bare JMAP id when only one needs keys, and sends zero extra requests to Stalwart', async () => {
    const fastmail = makeFakeJmapClient({
      accountId: SHARED_JMAP_ID,
      username: 'alice@fastmail.example',
      serverUrl: 'https://api.fastmail.com',
      requireKeys: true,
    });
    const stalwart = makeFakeJmapClient({
      accountId: SHARED_JMAP_ID,
      username: 'bob@stalwart.example',
      serverUrl: 'https://mail.stalwart.example',
      requireKeys: false,
      emailPushCapability: true,
    });
    const relayCalls = installRelayFetch({ [RELAY_NEW]: KEYS_A });

    // Enable Fastmail first.
    await enableWebPush({
      client: fastmail.client,
      loginId: FASTMAIL_LOGIN,
      relayBaseUrl: RELAY_NEW,
      inboxOnly: false,
    });
    expect(localStorage.getItem(`bulwark.push.requiresKeys.v2.${FASTMAIL_LOGIN}`)).toBe('1');
    expect(localStorage.getItem(`bulwark.push.requiresKeys.v2.${STALWART_LOGIN}`)).toBeNull();

    // Now enable Stalwart (same bare JMAP account id 'a'): exact same request count as before.
    relayCalls.length = 0;
    const stalwartRes = await enableWebPush({
      client: stalwart.client,
      loginId: STALWART_LOGIN,
      relayBaseUrl: RELAY_NEW,
      inboxOnly: false,
    });

    expect(stalwart.createPayloads).toHaveLength(1);
    expect(stalwart.createPayloads[0].keys).toBeUndefined();
    expect(stalwart.subs.get(stalwartRes.subscriptionId)?.verified).toBe(true);
    expect(stalwart.requests.map((r) => r.method)).toEqual([
      'PushSubscription/get',
      'PushSubscription/set',
      'PushSubscription/set',
    ]);
    expect(relayCalls.map((c) => `${c.method} ${new URL(c.url).pathname.replace(/\/[^/]+$/, '/:id')}`)).toEqual([
      'GET /api/push/:id',
      'POST /api/push/register/:id',
      'GET /api/push/verify/:id',
    ]);
    expect(localStorage.getItem(`bulwark.push.requiresKeys.v2.${STALWART_LOGIN}`)).toBeNull();
    expect(localStorage.getItem(`bulwark.push.subscriptionKeys.v2.${STALWART_LOGIN}`)).toBeNull();
    expect(localStorage.getItem(`bulwark.push.requiresKeys.v2.${FASTMAIL_LOGIN}`)).toBe('1');
  });
});
