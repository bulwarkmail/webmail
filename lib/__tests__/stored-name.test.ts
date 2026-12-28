// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cookieJar } from './helpers/mail-admin-rig';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';

// The name settings, connected accounts, the account list and devices are filed
// under, through the real routes and files; only the mail server is made up.

vi.mock('@/lib/auth/session-secret', () => ({ getSessionSecret: () => 's'.repeat(64), hasSessionSecret: () => true }));
const warned = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/logger', () => ({ logger: { warn: (text: string) => { warned.push(text); }, error: () => {}, info: () => {}, debug: () => {} } }));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => {},
    get: (key: string, fallback: unknown) => ({ settingsSyncEnabled: true, meetingPollsEnabled: true, jmapServerUrl: 'https://mail.example.org' } as Record<string, unknown>)[key] ?? fallback,
    getPolicy: () => ({ restrictions: {}, features: { pluginsEnabled: true, accountArchiveEnabled: true, calendarEnabled: true } }),
  },
}));
vi.mock('@/lib/admin/plugin-registry', async (original) => ({ ...(await original<object>()), getPlugin: async (id: string) => (id === 'cloud' ? { id, name: 'Cloud', enabled: true, credentials: { c: { scope: 'user', inject: { type: 'basic' } } } } : null) }));
vi.mock('@/lib/auth/instance-details', () => ({ mayUseOrganisation: async () => true, isInstanceServer: async () => true }));
// Its own question to the mail server; here every login still works.
vi.mock('@/lib/stalwart/credential-liveness', async (original) => ({ ...(await original<object>()), storedCredentialLiveness: async () => 'valid' }));
vi.mock('@/lib/impersonation/master-config', () => ({ readImpersonationConfig: () => ({ masterPassword: 'master' }) }));
const jar = new Map<string, string>();
vi.mock('next/headers', () => ({ cookies: async () => cookieJar(jar) }));

vi.setConfig({ testTimeout: 60_000 });

const SERVER = 'https://mail.example.org';
const HEADERS = { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const password = (user: string) => `Basic ${Buffer.from(`${user}:pw`).toString('base64')}`;
const mail = { up: true, user: undefined as string | undefined, addresses: [] as string[], asked: 0 };
let dir: string;
let turn = 0;
let token: string;

const request = (url: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) => new NextRequest(`https://webmail.example${url}`, {
  method: init.method ?? 'GET', headers: { ...HEADERS, ...init.headers }, ...(init.body ? { body: JSON.stringify(init.body) } : {}),
});

/** A cookie as 1.26.1 wrote it: the claimed name, and nothing of what the server calls the user. */
async function oldCookie(username: string, authHeader = token, accountName?: string) {
  jar.clear();
  const { setStalwartAuthContextInStore } = await import('@/lib/stalwart/auth-context');
  setStalwartAuthContextInStore(cookieJar(jar) as never, 0, { serverUrl: SERVER, username, authHeader, address: '', ...(accountName ? { accountName } : {}) });
}
async function signIn(username: string, authHeader = token): Promise<number> {
  jar.clear();
  const { POST } = await import('@/app/api/auth/stalwart-context/route');
  return (await POST(request('/api/auth/stalwart-context', { method: 'POST', body: { serverUrl: SERVER, username, authHeader, slot: 0 } }))).status;
}
async function settings(username: string, server = SERVER) {
  const { GET } = await import('@/app/api/settings/route');
  const res = await GET(request('/api/settings', { headers: { 'x-settings-username': username, 'x-settings-server': server } }));
  return { status: res.status, settings: (await res.json()).settings };
}
async function saveSettings(username: string, value: object) {
  const { POST } = await import('@/app/api/settings/route');
  return (await POST(request('/api/settings', { method: 'POST', body: { username, serverUrl: SERVER, settings: value } }))).status;
}
async function accounts() {
  const { GET } = await import('@/app/api/plugin-secrets/route');
  const res = await GET(request('/api/plugin-secrets'));
  const body = await res.json();
  return { status: res.status, labels: body.credentials?.map((c: { label: string }) => c.label), renamed: body.renamed };
}
/** The plugin proxy's own answer: what it says before it calls the plugin's server. */
async function proxied() {
  const { POST } = await import('@/app/api/plugin-proxy/route');
  const res = await POST(request('/api/plugin-proxy?plugin=cloud&credential=c&url=https%3A%2F%2Felsewhere.example%2F', { method: 'POST' }));
  return [res.status, (await res.json()).code];
}
async function register() {
  const { POST } = await import('@/app/api/devices/route');
  const res = await POST(request('/api/devices', { method: 'POST', body: { platform: 'Chrome', appVersion: '1' } }));
  return { status: res.status, ...(await res.json()) };
}
async function archive(username: string) {
  const { GET } = await import('@/app/api/account-archive/route');
  const res = await GET(request('/api/account-archive', { headers: { 'x-archive-username': username, 'x-archive-server': SERVER } }));
  return { status: res.status, ...(await res.json()) };
}

/** Whose booking pages and polls the sign-in gets. */
async function pollOwner() {
  const { schedulingRequest } = await import('@/lib/calendar/scheduling-request');
  const res = await schedulingRequest(request('/api/meeting-polls', { method: 'POST', headers: { 'x-jmap-cookie-slot': '0' }, body: { action: 'list' } }), 'meetingPollsEnabled', 'polls', async () => ({}));
  return res.status === 200 ? (await res.json()).owner : res.status;
}
const ownerOf = (name: string) => createHash('sha256').update(JSON.stringify([SERVER, name])).digest('hex');

const ENVELOPE = { version: 1 as const, iterations: 600_000 as const, salt: Buffer.alloc(16).toString('base64'), iv: Buffer.alloc(12).toString('base64'), ciphertext: Buffer.alloc(32).toString('base64') };
/** What a person has under `name`, marked with it. */
async function keep(name: string) {
  const { updateUserSettings } = await import('@/lib/settings-sync');
  const { putUserCredential } = await import('@/lib/plugin-secrets/vault');
  await updateUserSettings(name, SERVER, () => ({ of: name }));
  await putUserCredential({ username: name, serverUrl: SERVER }, 'cloud', 'c', { origin: 'https://cloud.example', inject: { type: 'basic' }, label: `of ${name}`, secret: 'x' });
}
async function under(name: string) {
  const { loadUserSettings } = await import('@/lib/settings-sync');
  const { listUserCredentials } = await import('@/lib/plugin-secrets/vault');
  return {
    settings: (await loadUserSettings(name, SERVER))?.of,
    account: (await listUserCredentials({ username: name, serverUrl: SERVER }))[0]?.label,
  };
}
const of = (name: string) => ({ settings: name, account: `of ${name}` });
const NOTHING = { settings: undefined, account: undefined };

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'bw-stored-name-'));
  vi.stubEnv('SETTINGS_DATA_DIR', path.join(dir, 'settings'));
  vi.stubEnv('PLUGIN_SECRETS_DIR', path.join(dir, 'vault'));
  vi.stubEnv('ADMIN_STATE_DIR', path.join(dir, 'state'));
  resetLocalStoreForTests();
  jar.clear();
  // Answers are kept per credential: each test signs in with one of its own.
  token = `Bearer t${++turn}`;
  Object.assign(mail, { up: true, user: undefined, addresses: [], asked: 0 });
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (!mail.up) throw new TypeError('fetch failed');
    if (init?.method === 'POST') return Response.json({ methodResponses: [['Identity/get', { list: mail.addresses.map((email) => ({ email })) }, '0']] });
    mail.asked++;
    return Response.json({ apiUrl: `${SERVER}/jmap/`, ...(mail.user ? { username: mail.user } : {}), primaryAccounts: { 'urn:ietf:params:jmap:mail': 'a' }, accounts: { a: { name: 'Mailbox' } } });
  }));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

describe('a token sign-in under one of the account\'s addresses', () => {
  beforeEach(() => Object.assign(mail, { user: 'asmith', addresses: ['team@example.org', 'alice@example.org'] }));

  it('files under the mail server\'s name, and leaves what lies under the address', async () => {
    await keep('team@example.org');
    expect(await signIn('team@example.org')).toBe(200);
    expect(await settings('team@example.org')).toEqual({ status: 200, settings: null });
    expect(await accounts()).toEqual({ status: 200, labels: [], renamed: true });
    expect(await archive('team@example.org')).toEqual({ status: 200, envelope: null, renamed: true });
    expect(await saveSettings('team@example.org', { of: 'asmith' })).toBe(200);
    expect((await under('asmith')).settings).toBe('asmith');
    expect(await under('team@example.org')).toEqual(of('team@example.org'));
  });

  it('keeps the name in the sign-in, so an outage later costs nothing', async () => {
    await keep('asmith');
    await signIn('team@example.org');
    mail.up = false;
    expect((await settings('team@example.org')).settings).toEqual({ of: 'asmith' });
  });
});

describe('the plugin proxy', () => {
  // Another server than the connected account's: refused for that, so an account was found.
  const FOUND = [403, 'wrong_origin'];

  it('uses the account under the server\'s name, and moves a password sign-in\'s there', async () => {
    mail.user = 'alice@example.org';
    await keep('alice');
    await signIn('alice', password('alice'));
    expect(await proxied()).toEqual(FOUND);
    expect((await under('alice@example.org')).account).toBe('of alice');
  });

  it('finds none under an address a token names, nor when the server names nobody', async () => {
    Object.assign(mail, { user: 'asmith', addresses: ['team@example.org'] });
    await keep('team@example.org');
    await signIn('team@example.org');
    const none = await proxied();
    expect(none).not.toEqual(FOUND);
    mail.user = undefined;
    await signIn('team@example.org', `${token}n`);
    expect(await proxied()).toEqual(none);
  });

  it('says that it can\'t answer now while the mail server or the store is away', async () => {
    await keep('team@example.org');
    await oldCookie('team@example.org');
    mail.up = false;
    expect(await proxied()).toEqual([503, 'unavailable']);
    mail.up = true;
    mail.user = 'alice@example.org';
    await signIn('alice', password('alice'));
    const vault = await import('@/lib/plugin-secrets/vault');
    const { StoreUnavailableError } = await import('@/lib/shared-store/types');
    vi.spyOn(vault, 'takeOverCredentials').mockRejectedValue(new StoreUnavailableError());
    expect(await proxied()).toEqual([503, 'store_unavailable']);
  });
});

describe('a cookie from before the update', () => {
  it('gets the name from the mail server at the next request', async () => {
    mail.user = 'asmith';
    await keep('asmith');
    await keep('team@example.org');
    await oldCookie('team@example.org');
    expect((await settings('team@example.org')).settings).toEqual({ of: 'asmith' });
    expect((await accounts()).labels).toEqual(['of asmith']);
    // Asked once, and remembered for this credential only.
    expect(mail.asked).toBe(1);
    mail.user = 'other';
    await oldCookie('team@example.org', `${token}x`);
    expect((await settings('team@example.org')).settings).toBeNull();
  });

  it('reads and writes nothing while the mail server can\'t be asked', async () => {
    await keep('team@example.org');
    await oldCookie('team@example.org');
    mail.up = false;
    expect((await settings('team@example.org')).status).toBe(503);
    expect(await saveSettings('team@example.org', { of: 'new' })).toBe(503);
    expect(await accounts()).toEqual({ status: 503, labels: undefined, renamed: undefined });
    expect((await register()).status).toBe(503);
    expect(await under('team@example.org')).toEqual(of('team@example.org'));
  });
});

describe('a password sign-in', () => {
  it.each([['an alias', 'sales@example.org'], ['a short name', 'alice'], ['another spelling', 'Alice@Example.org']])('with %s takes what lies under it to the server\'s name, once', async (_what, typed) => {
    mail.user = 'alice@example.org';
    await keep(typed);
    await signIn(typed, password(typed));
    expect((await settings(typed)).settings).toEqual({ of: typed });
    expect(await accounts()).toEqual({ status: 200, labels: [`of ${typed}`], renamed: undefined });
    expect(await under('alice@example.org')).toEqual(of(typed));
    expect(await under(typed)).toEqual(NOTHING);
  });

  it('skips what can\'t be read, and takes what lies under another name', async () => {
    mail.user = 'Alice@example.org';
    await keep('alice');
    const { getSettingsDir, settingsId } = await import('@/lib/settings-sync');
    const unreadable = path.join(getSettingsDir(), `${settingsId('Alice@example.org', SERVER)}.enc`);
    writeFileSync(unreadable, Buffer.alloc(80, 7));
    await signIn('alice', password('alice'));
    expect((await settings('alice')).settings).toEqual({ of: 'alice' });
    expect(readFileSync(unreadable)).toEqual(Buffer.alloc(80, 7));
  });

  it('moves it once when two requests come at the same moment', async () => {
    mail.user = 'alice@example.org';
    await keep('alice');
    await signIn('alice', password('alice'));
    const answers = await Promise.all([settings('alice'), settings('alice'), accounts(), accounts()]);
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
    expect(await under('alice@example.org')).toEqual(of('alice'));
    expect(await under('alice')).toEqual(NOTHING);
  });

  it('finds the settings of a server address written with a slash at its end', async () => {
    mail.user = 'alice@example.org';
    const { updateUserSettings } = await import('@/lib/settings-sync');
    await updateUserSettings('alice', `${SERVER}/`, () => ({ of: 'alice' }));
    await signIn('alice', password('alice'));
    expect((await settings('alice', `${SERVER}/`)).settings).toEqual({ of: 'alice' });
  });

  it('never overwrites what is there already, and leaves the other where it is', async () => {
    mail.user = 'alice@example.org';
    await keep('alice');
    await keep('alice@example.org');
    await signIn('alice', password('alice'));
    expect((await settings('alice')).settings).toEqual({ of: 'alice@example.org' });
    expect((await accounts()).labels).toEqual(['of alice@example.org']);
    expect(await under('alice')).toEqual(of('alice'));
  });

  it('finds its account list under the name it was typed with', async () => {
    mail.user = 'alice@example.org';
    const { saveArchive } = await import('@/lib/account-archive-storage');
    await saveArchive({ username: 'sales@example.org', serverUrl: SERVER }, ENVELOPE);
    await signIn('sales@example.org', password('sales@example.org'));
    expect(await archive('sales@example.org')).toEqual({ status: 200, envelope: ENVELOPE });
  });
});

describe('one spelling per name', () => {
  it('is one place for every spelling, and a token\'s earlier one comes along', async () => {
    mail.user = 'Alice@example.org';
    await keep('ALICE@example.org');
    await signIn('ALICE@example.org');
    expect((await settings('ALICE@example.org')).settings).toEqual({ of: 'ALICE@example.org' });
    mail.user = 'alice@example.org';
    await signIn('alice@example.org', `${token}b`);
    expect((await settings('alice@example.org')).settings).toEqual({ of: 'ALICE@example.org' });
  });

  it('takes over nothing for a token that names no domain: another john can have signed in with it', async () => {
    mail.user = 'john@b.example';
    await keep('john');
    await signIn('john');
    expect((await settings('john')).settings).toBeNull();
    expect(await under('john')).toEqual(of('john'));
  });
});

describe('booking pages and meeting polls', () => {
  it.each(['alice@example.org', 'sales@example.org', 'alice', 'Alice@Example.org'])('made with a password sign-in as %s stay with their owner', async (typed) => {
    mail.user = 'alice@example.org';
    await oldCookie(typed, password(typed));
    expect(await pollOwner()).toBe(ownerOf(typed));
    await signIn(typed, password(typed));
    expect(await pollOwner()).toBe(ownerOf(typed));
  });

  it('go by the server\'s name for a token under an address, and keep the owner guests\' links have otherwise', async () => {
    mail.user = 'asmith';
    await oldCookie('team@example.org');
    expect(await pollOwner()).toBe(ownerOf('asmith'));
    mail.user = 'alice@example.org';
    await signIn('sales@example.org', password('sales@example.org'));
    expect(await pollOwner()).toBe(ownerOf('sales@example.org'));
    mail.up = false;
    await oldCookie('team@example.org', `${token}x`);
    expect(await pollOwner()).toBe(503);
  });
});

describe('devices', () => {
  it('a row from before the update still gets its wipe, a new one goes by the server\'s name', async () => {
    const { registerDevice, requestUserWipe, listDevices } = await import('@/lib/devices/registry');
    const { POST } = await import('@/app/api/devices/route');
    const old = await registerDevice('team@example.org', SERVER, { platform: 'Chrome', appVersion: '1' });
    mail.user = 'asmith';
    await oldCookie('team@example.org');
    const row = await register();
    // The device compares this with the name it signed in with.
    expect(row).toMatchObject({ status: 200, user: 'team@example.org' });
    expect((await listDevices()).devices.map((device) => device.user).sort()).toEqual(['asmith', 'team@example.org']);
    for (const { id, secret } of [old, row]) {
      await requestUserWipe(id.split('/')[0], 'admin');
      const res = await POST(request('/api/devices', { method: 'POST', body: { id, secret } }));
      expect((await res.json()).wipe).toBeTruthy();
    }
  });
});

describe('a support sign-in', () => {
  it('stays apart from what its target keeps', async () => {
    mail.user = 'alice@example.org';
    await keep('alice@example.org');
    await keep('alice@example.org%master');
    await oldCookie('alice@example.org%master', password('alice@example.org%master'));
    expect((await settings('alice@example.org%master')).settings).toEqual({ of: 'alice@example.org%master' });
    expect((await accounts()).labels).toEqual(['of alice@example.org%master']);

    // A hand-off names the mailbox; under an alias it reached nothing of the target's either.
    const { rememberSupportCredential } = await import('@/lib/impersonation/support-credential');
    const handoff = password('sales@example.org');
    await rememberSupportCredential(handoff);
    await oldCookie('sales@example.org', handoff);
    expect((await settings('sales@example.org')).settings).toBeNull();
    expect((await accounts()).labels).toEqual([]);
  });
});

describe('a mail server that names no user', () => {
  it('keeps nothing for a token, and says so once', async () => {
    mail.addresses = ['alice@example.org'];
    await signIn('alice@example.org');
    expect((await settings('alice@example.org')).status).toBe(404);
    expect(await saveSettings('alice@example.org', { of: 'x' })).toBe(404);
    expect(await accounts()).toEqual({ status: 200, labels: [], renamed: undefined });
    expect((await archive('alice@example.org')).status).toBe(404);
    expect(await register()).toEqual({ status: 200, wipe: null });
    expect(readdirSync(dir)).toEqual([]);
    expect(warned.filter((text) => text.includes('names no user'))).toHaveLength(1);
  });

  it('keeps a password sign-in\'s things under the typed name', async () => {
    await keep('alice@example.org');
    await signIn('alice@example.org', password('alice@example.org'));
    expect((await settings('alice@example.org')).settings).toEqual({ of: 'alice@example.org' });
    expect((await accounts()).labels).toEqual(['of alice@example.org']);
  });
});
