import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// A password changed at the mail server while two tabs are open on it (#2550).
// Each tab is its own copy of the stores, and both share the storage, the
// cookies and the BroadcastChannel, as in a browser. The clients are real, so
// what leaves for the mail server is counted there.

vi.mock('@/lib/stalwart/principal', () => ({ fetchPrincipalDisplayName: async () => null, isStalwartJmapPassthroughEnabled: () => false }));

const SERVER = 'https://mail.example.test';
/** Another mail server on the same host, where Alice has an account of the same name. */
const SECOND = `${SERVER}/second`;
const SECOND_PASSWORD = 'at the second one';
const ALICE = 'alice@example.test@mail.example.test';
const BOB = 'bob@example.test@mail.example.test';
const LOGIN_REFUSED = 'bulwark:login-refused';

let passwords: Record<string, string>;
/** What an account is called at the mail server when it was renamed there, by the name it signs in with, which it keeps as an address. */
let renamed: Record<string, string>;
/** The remembered sign-in of each cookie slot. */
let slots: Map<number, { serverUrl: string; username: string; password: string }>;
/** Logins the mail server saw, right or wrong. */
let logins: Array<{ user: string; password: string; ok: boolean; path?: string }>;
/** Alice's failed logins, for a mail server that takes ten in 15 minutes like the Legacy Proxy; null for one without a limit. */
let failures: number[] | null;
/** Alice's session address answers 503, and only that. */
let flapping: boolean;
let sessionTries: number;
const LIMIT = 10;
const LIMIT_WINDOW_MS = 15 * 60_000;
let messages: string[];
let details: Array<{ account: string; ended: boolean; draftsUnsaved: boolean }>;
const tabs: Array<{ close(): void }> = [];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function mailServer(url: string, init?: RequestInit): Response {
  const [user, password] = atob((new Headers(init?.headers).get('Authorization') ?? '').replace('Basic ', '')).split(':');
  const base = url.startsWith(SECOND) ? SECOND : SERVER;
  const ok = (base === SECOND ? SECOND_PASSWORD : passwords[user]) === password;
  if (flapping && user === 'alice@example.test' && url.includes('/.well-known/jmap')) {
    sessionTries += 1;
    return new Response('', { status: 503 });
  }
  if (failures && user === 'alice@example.test') {
    failures = failures.filter((at) => at > Date.now() - LIMIT_WINDOW_MS);
    // Held: it doesn't look at the password.
    if (failures.length >= LIMIT) {
      const wait = Math.ceil((failures[0] + LIMIT_WINDOW_MS - Date.now()) / 1000);
      return new Response(JSON.stringify({ error: 'too many failed logins' }), { status: 429, headers: { 'Retry-After': String(wait) } });
    }
    if (!ok) failures.push(Date.now());
  }
  logins.push({ user, password, ok, path: url.replace(SERVER, '') });
  if (!ok) return json({ error: 'unauthorized' }, 401);
  if (url.includes('/.well-known/jmap')) {
    // The mailbox and its owner stay the same through a rename.
    const mailbox = Object.keys(renamed).find((old) => renamed[old] === user) ?? user;
    return json({
      apiUrl: `${base}/jmap`, downloadUrl: `${base}/d/{accountId}/{blobId}/{name}`, uploadUrl: `${base}/u/{accountId}`, username: renamed[user] ?? user,
      capabilities: { 'urn:ietf:params:jmap:core': {} }, primaryAccounts: { 'urn:ietf:params:jmap:mail': mailbox },
      accounts: { [mailbox]: { name: renamed[user] ?? user, isPersonal: true, accountCapabilities: { 'urn:ietf:params:jmap:mail': {}, 'urn:ietf:params:jmap:principals:owner': { accountIdForPrincipal: mailbox, principalId: mailbox } } } },
    });
  }
  const { methodCalls = [] } = JSON.parse(String(init?.body ?? '{}')) as { methodCalls?: [string, Record<string, unknown>, string][] };
  return json({
    sessionState: 's',
    methodResponses: methodCalls.map(([name, , id]) => [name, name === 'Identity/get' ? { list: [renamed[user] ?? user, ...Object.keys(renamed).filter((old) => renamed[old] === (renamed[user] ?? user))].map((email, i) => ({ id: `i${i}`, name: email, email })), state: 's' } : { list: [], ids: [], state: 's', queryState: 's' }, id]),
  });
}

function ownServer(url: string, init?: RequestInit): Response {
  const slot = Number(new URL(url, SERVER).searchParams.get('slot') ?? 0);
  if (url.includes('/api/config')) return json(createConfig());
  if (url.includes('/api/auth/verify')) return json({ result: 'inconclusive' });
  if (url.includes('/api/auth/session')) {
    if (init?.method === 'DELETE') { if (url.includes('all=true')) slots.clear(); else slots.delete(slot); }
    if (init?.method === 'POST') slots.set(slot, JSON.parse(String(init.body)));
    if (init?.method === 'PUT') return slots.has(slot) ? json(slots.get(slot)) : json({ error: 'No session' }, 401);
  }
  return json({});
}

async function openTab({ popout = false } = {}) {
  vi.resetModules();
  if (popout) {
    vi.doMock('@/lib/popout/window-role', async (original) => ({ ...(await original<object>()), isPopoutWindow: () => true }));
  } else vi.doUnmock('@/lib/popout/window-role');
  const [{ useAuthStore }, { useAccountStore }, nav, { clients }, { usePolicyStore }, eviction] = await Promise.all([
    import('@/stores/auth-store'), import('@/stores/account-store'), import('@/lib/browser-navigation'), import('@/stores/auth/connected-clients'), import('@/stores/policy-store'), import('@/stores/auth/account-eviction'),
  ]);
  const went = vi.spyOn(nav, 'replaceWindowLocation').mockImplementation(() => {});
  await useAuthStore.getState().checkAuth();
  await vi.waitFor(() => expect(useAuthStore.getState().getAllConnectedClients().size).toBe(Object.keys(passwords).length));
  // Known, and nothing is deleted at a sign-out. While it isn't known, a refused login waits.
  usePolicyStore.setState({ loaded: true, partial: false, missing: false });
  const tab = {
    auth: () => useAuthStore.getState(),
    account: (id: string) => useAccountStore.getState().getAccountById(id),
    client: (id: string) => useAuthStore.getState().getClientForAccount(id) as import('@/lib/jmap/client').JMAPClient,
    went,
    requireAccountSignIn: (id: string) => eviction.requireAccountSignIn(id, useAuthStore.getState().client),
    // A closed tab hears nothing of the next test's.
    close: () => {
      for (const client of clients.values()) client.disconnect();
      clients.clear();
    },
  };
  tabs.push(tab);
  return tab;
}

const wrongTries = () => logins.filter((login) => !login.ok);

function onRefused(event: Event): void {
  const { detail } = event as CustomEvent<(typeof details)[number]>;
  details.push(detail);
  if (detail.ended) messages.push(detail.account);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.pushState({}, '', '/en');
  passwords = { 'alice@example.test': 'old', 'bob@example.test': 'bob' };
  renamed = {};
  slots = new Map();
  logins = [];
  failures = null;
  flapping = false;
  sessionTries = 0;
  messages = [];
  details = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const asked = String(input);
    const url = asked.startsWith('http') ? new URL(asked).href : asked;
    return url.startsWith(SERVER) ? mailServer(url, init) : ownServer(url, init);
  }));
  const accounts = [BOB, ALICE].map((id, cookieSlot) => {
    const username = id.replace('@mail.example.test', '');
    slots.set(cookieSlot, { serverUrl: SERVER, username, password: passwords[username] });
    return {
      id, label: username, serverUrl: SERVER, username, email: username, displayName: username, authMode: 'basic', rememberMe: true,
      lastLoginAt: 1, isConnected: false, hasError: false, isDefault: cookieSlot === 0, cookieSlot, avatarColor: '#000',
      serverIdentifiers: [id], mailboxOwner: username,
    };
  });
  localStorage.setItem('account-registry', JSON.stringify({ version: 1, state: { accounts, activeAccountId: BOB, defaultAccountId: BOB } }));
  window.addEventListener(LOGIN_REFUSED, onRefused);
});

afterEach(() => {
  for (const tab of tabs.splice(0)) tab.close();
  window.removeEventListener(LOGIN_REFUSED, onRefused);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a password the mail server no longer takes', () => {
  it('stops that account in both tabs, says so once, and both go on after a new sign-in', async () => {
    const [first, second] = [await openTab(), await openTab()];
    passwords['alice@example.test'] = 'new';
    logins = [];

    await first.client(ALICE).ping().catch(() => {});
    await vi.waitFor(() => expect(second.client(ALICE).isPasswordRefused()).toBe(true));
    await second.client(ALICE).ping().catch(() => {});

    for (const tab of [first, second]) {
      await vi.waitFor(() => expect(tab.account(ALICE)?.awaitingSignIn).toBe(true), { timeout: 15_000 });
      // The other account, on screen here, goes on.
      expect(tab.auth().activeAccountId).toBe(BOB);
      await expect(tab.client(BOB).ping()).resolves.toBeUndefined();
    }
    expect(wrongTries()).toHaveLength(2);
    expect(messages).toEqual(['alice@example.test']);

    expect(await first.auth().signInRestoredAccount(ALICE, 'new', true)).toBe(true);
    await vi.waitFor(() => expect(second.account(ALICE)?.isConnected).toBe(true), { timeout: 15_000 });
    await expect(second.client(ALICE).ping()).resolves.toBeUndefined();
    expect(second.account(ALICE)?.awaitingSignIn).toBeFalsy();
    expect(wrongTries()).toHaveLength(2);
  }, 60_000);

  it('says so once when both tabs are refused at the same moment', async () => {
    const [first, second] = [await openTab(), await openTab()];
    passwords['alice@example.test'] = 'new';

    await Promise.all([first, second].map((tab) => tab.client(ALICE).ping().catch(() => {})));

    for (const tab of [first, second]) {
      await vi.waitFor(() => expect(tab.account(ALICE)?.awaitingSignIn).toBe(true), { timeout: 15_000 });
    }
    expect(messages).toEqual(['alice@example.test']);
  }, 60_000);

  it('says so in the main window when a pop-out was refused first', async () => {
    const [main, popout] = [await openTab(), await openTab({ popout: true })];
    passwords['alice@example.test'] = 'new';

    await popout.client(ALICE).ping().catch(() => {});

    await vi.waitFor(() => expect(main.account(ALICE)?.awaitingSignIn).toBe(true), { timeout: 15_000 });
    expect(messages).toEqual(['alice@example.test']);
  }, 60_000);

  it('says that an open message was lost when another account stays on screen', async () => {
    const tab = await openTab();
    await tab.auth().switchAccount(ALICE);
    const { registerComposeFlush } = await import('@/lib/compose-flush-registry');
    const closed = registerComposeFlush(async () => { throw new Error('not saved'); });
    passwords['alice@example.test'] = 'new';

    await tab.client(ALICE).ping().catch(() => {});

    await vi.waitFor(() => expect(details).toEqual([{ account: 'alice@example.test', ended: true, draftsUnsaved: true }]), { timeout: 15_000 });
    expect(tab.auth().activeAccountId).toBe(BOB);
    closed();
  }, 60_000);

  it('shows the other account when the refused one was on screen', async () => {
    const tab = await openTab();
    await tab.auth().switchAccount(ALICE);
    passwords['alice@example.test'] = 'new';

    await tab.client(ALICE).ping().catch(() => {});

    await vi.waitFor(() => expect(tab.auth().activeAccountId).toBe(BOB), { timeout: 15_000 });
    expect(tab.account(ALICE)?.awaitingSignIn).toBe(true);
    await expect(tab.client(BOB).ping()).resolves.toBeUndefined();
    await vi.waitFor(() => expect(messages).toEqual(['alice@example.test']));
  }, 60_000);
});

describe('an account renamed at the mail server', () => {
  const NEW_NAME = 'alice.new@example.test';

  it('stops once in every tab when the old name is refused, and goes on in both as the same account under the new one', async () => {
    const [first, second] = [await openTab(), await openTab()];
    delete passwords['alice@example.test'];
    passwords[NEW_NAME] = 'old';
    renamed = { 'alice@example.test': NEW_NAME };
    logins = [];

    await Promise.all([first, second].map((tab) => tab.client(ALICE).ping().catch(() => {})));
    for (const tab of [first, second]) {
      await vi.waitFor(() => expect(tab.account(ALICE)?.awaitingSignIn).toBe(true), { timeout: 15_000 });
      await expect(tab.client(BOB).ping()).resolves.toBeUndefined();
    }
    expect(messages).toEqual(['alice@example.test']);
    const tries = wrongTries().length;
    expect(tries).toBeLessThanOrEqual(4);

    expect(await first.auth().login(SERVER, NEW_NAME, 'old', undefined, true, ALICE)).toBe(true);
    await vi.waitFor(() => expect(second.account(ALICE)?.isConnected).toBe(true), { timeout: 15_000 });
    for (const tab of [first, second]) {
      expect(tab.account(ALICE)).toMatchObject({ username: NEW_NAME, email: NEW_NAME, label: NEW_NAME });
      expect(tab.account(`${NEW_NAME}@mail.example.test`)).toBeUndefined();
      expect(tab.client(ALICE).getUsername()).toBe(NEW_NAME);
      await expect(tab.client(ALICE).ping()).resolves.toBeUndefined();
      await expect(tab.client(BOB).ping()).resolves.toBeUndefined();
    }
    expect(wrongTries()).toHaveLength(tries);

    // What a reload starts from.
    const reloaded = await openTab();
    expect(reloaded.account(ALICE)).toMatchObject({ username: NEW_NAME, isConnected: true });
    expect(reloaded.client(ALICE).getUsername()).toBe(NEW_NAME);
    expect(wrongTries()).toHaveLength(tries);
  }, 60_000);

  it('gives a tab that still runs on the old name a client of its own when another one signs in again', async () => {
    const [first, second] = [await openTab(), await openTab()];
    const before = second.client(ALICE);
    delete passwords['alice@example.test'];
    passwords[NEW_NAME] = 'old';
    renamed = { 'alice@example.test': NEW_NAME };
    // Only the first tab has asked the server since.
    const { requireAccountSignIn } = first;
    await requireAccountSignIn(ALICE);
    logins = [];

    expect(await first.auth().login(SERVER, NEW_NAME, 'old', undefined, true, ALICE)).toBe(true);

    await vi.waitFor(() => expect(second.client(ALICE)?.getUsername()).toBe(NEW_NAME), { timeout: 15_000 });
    expect(second.client(ALICE)).not.toBe(before);
    expect(second.account(ALICE)?.username).toBe(NEW_NAME);
    expect(wrongTries()).toEqual([]);
  }, 60_000);

  it('goes on in both tabs after a new password when the server still takes the old name', async () => {
    const [first, second] = [await openTab(), await openTab()];
    renamed = { 'alice@example.test': NEW_NAME };
    passwords['alice@example.test'] = 'new';
    logins = [];

    await first.client(ALICE).ping().catch(() => {});
    for (const tab of [first, second]) await vi.waitFor(() => expect(tab.account(ALICE)?.awaitingSignIn).toBe(true), { timeout: 15_000 });

    expect(await first.auth().signInRestoredAccount(ALICE, 'new', true)).toBe(true);
    await vi.waitFor(() => expect(second.account(ALICE)?.isConnected).toBe(true), { timeout: 15_000 });
    for (const tab of [first, second]) {
      await expect(tab.client(ALICE).ping()).resolves.toBeUndefined();
      expect(tab.account(ALICE)?.awaitingSignIn).toBeFalsy();
    }
    expect(wrongTries()).toHaveLength(2);
  }, 60_000);
});

it.each([
  ['/en/login', '/en'], ['/login', '/'], ['/webmail/login', '/webmail'], ['/webmail/en/login', '/webmail/en'], ['//elsewhere/login', '/elsewhere'],
])('brings a tab back from the sign-in page at %s once another one signed in again', async (page, home) => {
  delete passwords['bob@example.test'];
  slots.delete(0);
  const stored = JSON.parse(localStorage.getItem('account-registry')!);
  stored.state = { accounts: [stored.state.accounts[1]], activeAccountId: ALICE, defaultAccountId: ALICE };
  localStorage.setItem('account-registry', JSON.stringify(stored));
  const [first, second] = [await openTab(), await openTab()];
  passwords['alice@example.test'] = 'new';
  logins = [];

  await first.client(ALICE).ping().catch(() => {});
  for (const tab of [first, second]) await vi.waitFor(() => expect(tab.auth().isAuthenticated).toBe(false), { timeout: 15_000 });
  await vi.waitFor(() => expect(slots.size).toBe(0));
  expect(wrongTries()).toHaveLength(2);

  if (page.startsWith('//')) window.history.pushState({}, '', window.location.origin + page);
  else window.history.pushState({}, '', page);
  second.went.mockClear();
  expect(await first.auth().login(SERVER, 'alice@example.test', 'new', undefined, true, ALICE)).toBe(true);

  await vi.waitFor(() => expect(second.went).toHaveBeenCalledExactlyOnceWith(home), { timeout: 15_000 });
  // What the page there starts from.
  expect(slots.get(first.account(ALICE)!.cookieSlot)?.password).toBe('new');
}, 60_000);

it('signs in on a second sign-in page too, by what the mail server says of its own password', async () => {
  delete passwords['bob@example.test'];
  slots.delete(0);
  const stored = JSON.parse(localStorage.getItem('account-registry')!);
  stored.state = { accounts: [stored.state.accounts[1]], activeAccountId: ALICE, defaultAccountId: ALICE };
  localStorage.setItem('account-registry', JSON.stringify(stored));
  const [first, second] = [await openTab(), await openTab()];
  passwords['alice@example.test'] = 'new';
  await first.client(ALICE).ping().catch(() => {});
  for (const tab of [first, second]) await vi.waitFor(() => expect(tab.auth().isAuthenticated).toBe(false), { timeout: 15_000 });
  await vi.waitFor(() => expect(slots.size).toBe(0));
  window.history.pushState({}, '', `/en/login?account=${encodeURIComponent(ALICE)}`);
  const signIn = (tab: typeof first, password: string) => tab.auth().login(SERVER, 'alice@example.test', password, undefined, true, ALICE);
  expect(await signIn(first, 'new')).toBe(true);

  expect(await signIn(second, 'guessed')).toBe(false);
  expect(second.auth()).toMatchObject({ error: 'invalid_credentials', isAuthenticated: false });
  expect(second.auth().getClientForAccount(ALICE)).toBeUndefined();

  expect(await signIn(second, 'new')).toBe(true);
  for (const tab of [first, second]) await expect(tab.client(ALICE).ping()).resolves.toBeUndefined();
  expect([...slots.values()].map(({ password }) => password)).toEqual(['new']);
}, 60_000);

it('signs nobody out when the password was changed in another tab', async () => {
  const [first, second] = [await openTab(), await openTab()];
  await first.auth().switchAccount(ALICE);
  const client = second.client(ALICE);
  passwords['alice@example.test'] = 'new';
  // Refused before it can hear of the new password.
  await client.ping().catch(() => {});
  expect(client.isPasswordRefused()).toBe(true);
  await first.auth().updateBasicPassword('new');

  await vi.waitFor(() => expect(client.isPasswordRefused()).toBe(false), { timeout: 15_000 });
  await new Promise((resolve) => setTimeout(resolve, 2_000));

  expect(second.client(ALICE)).toBe(client);
  await expect(client.ping()).resolves.toBeUndefined();
  await expect(first.client(ALICE).ping()).resolves.toBeUndefined();
  for (const tab of [first, second]) expect(tab.account(ALICE)?.awaitingSignIn).toBeFalsy();
  expect(messages).toEqual([]);
}, 60_000);

it('keeps another tab\'s renamed sign-in in the slot when an unsaved draft holds the old tab open', async () => {
  const NEW_NAME = 'alice-new@example.test';
  const [first, second] = [await openTab(), await openTab()];
  await second.auth().switchAccount(ALICE);
  const oldClient = second.client(ALICE);
  const flush = vi.spyOn(await import('@/lib/compose-flush-registry'), 'flushComposers').mockResolvedValue({ failed: 1, timedOut: false } as never);

  // Alice is renamed on the mail server; the first tab signs in under the new name.
  delete passwords['alice@example.test'];
  passwords[NEW_NAME] = 'old';
  renamed = { 'alice@example.test': NEW_NAME };
  await first.requireAccountSignIn(ALICE);
  expect(await first.auth().login(SERVER, NEW_NAME, 'old', undefined, true, ALICE)).toBe(true);
  const slot = first.account(ALICE)!.cookieSlot;
  await vi.waitFor(() => expect(flush).toHaveBeenCalled(), { timeout: 15_000 });

  // Now the second tab's old client hits the server under the old username and is refused.
  await oldClient.ping().catch(() => {});
  await vi.waitFor(() => expect(messages).toEqual(['alice@example.test']), { timeout: 15_000 });

  // The unsaved draft stays on screen and the first tab's valid sign-in stays intact.
  expect(second.auth()).toMatchObject({ isAuthenticated: true, activeAccountId: ALICE });
  expect(second.account(ALICE)?.awaitingSignIn).toBeFalsy();
  expect(slots.get(slot)).toMatchObject({ username: NEW_NAME, password: 'old' });
  expect(JSON.parse(localStorage.getItem('account-sign-ins') ?? '[]')).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: ALICE, username: NEW_NAME })]),
  );
}, 60_000);

it('gives a pop-out the password changed in the main window, before it was refused', async () => {
  const main = await openTab();
  await main.auth().switchAccount(ALICE);
  const popout = await openTab({ popout: true });
  const channel = await import('@/lib/popout/channel');
  vi.spyOn(channel, 'requestWindowSession').mockResolvedValue({
    activeAccountId: ALICE,
    sessions: [{ accountId: ALICE, serverUrl: SERVER, username: 'alice@example.test', authMode: 'basic', authHeader: `Basic ${btoa('alice@example.test:new')}` }],
  });
  logins = [];
  passwords['alice@example.test'] = 'new';
  await main.auth().updateBasicPassword('new');

  await vi.waitFor(() => expect(popout.client(ALICE).getAuthHeader()).toBe(`Basic ${btoa('alice@example.test:new')}`));
  await expect(popout.client(ALICE).ping()).resolves.toBeUndefined();
  expect(wrongTries()).toEqual([]);
}, 60_000);

describe('the same name at a second mail server on the host', () => {
  /** What was sent to the first server with the second one's password, or the other way round. */
  const mixedUp = () => logins.filter(({ path, password }) => path!.startsWith('/second') !== (password === SECOND_PASSWORD));

  it.each([['in the background', BOB], ['on screen', ALICE]])('keeps its password from the first server when another tab signs in there, with the account %s', async (_where, shown) => {
    const [first, second] = [await openTab(), await openTab()];
    if (shown === ALICE) await second.auth().switchAccount(ALICE);
    const before = second.client(ALICE);

    expect(await first.auth().login(SECOND, 'alice@example.test', SECOND_PASSWORD, undefined, true)).toBe(true);
    expect(first.account(ALICE)?.serverUrl).toBe(SECOND);

    if (shown === ALICE) await vi.waitFor(() => expect(second.went).toHaveBeenCalled(), { timeout: 15_000 });
    else {
      await vi.waitFor(() => expect(second.client(ALICE)?.getServerUrl()).toBe(SECOND), { timeout: 15_000 });
      await expect(second.client(ALICE).ping()).resolves.toBeUndefined();
    }
    await before.ping().catch(() => {});
    expect(mixedUp()).toEqual([]);
  }, 60_000);

  it('keeps a password changed here to the first server while an unsaved message holds the page', async () => {
    const [first, second] = [await openTab(), await openTab()];
    await second.auth().switchAccount(ALICE);
    const flush = vi.spyOn(await import('@/lib/compose-flush-registry'), 'flushComposers').mockResolvedValue({ failed: 1, timedOut: false } as never);

    expect(await first.auth().login(SECOND, 'alice@example.test', SECOND_PASSWORD, undefined, true)).toBe(true);
    await vi.waitFor(() => expect(flush).toHaveBeenCalled(), { timeout: 5_000 });
    passwords['alice@example.test'] = 'changed here';
    await second.auth().updateBasicPassword('changed here');

    expect(second.went).not.toHaveBeenCalled();
    expect(second.client(ALICE).getServerUrl()).toBe(SERVER);
    expect(slots.get(second.account(ALICE)!.cookieSlot)).toMatchObject({ serverUrl: SERVER, password: 'changed here' });
    expect(mixedUp()).toEqual([]);
  }, 60_000);

  it('says so when the first server refuses the password while an unsaved message holds the page', async () => {
    const [first, second] = [await openTab(), await openTab()];
    await second.auth().switchAccount(ALICE);
    const flush = vi.spyOn(await import('@/lib/compose-flush-registry'), 'flushComposers').mockResolvedValue({ failed: 1, timedOut: false } as never);
    expect(await first.auth().login(SECOND, 'alice@example.test', SECOND_PASSWORD, undefined, true)).toBe(true);
    await vi.waitFor(() => expect(flush).toHaveBeenCalled(), { timeout: 15_000 });
    passwords['alice@example.test'] = 'new';

    await second.client(ALICE).ping().catch(() => {});

    await vi.waitFor(() => expect(messages).toEqual(['alice@example.test']), { timeout: 15_000 });
    // The message is still there to copy.
    expect(second.went).not.toHaveBeenCalled();
    expect(second.auth()).toMatchObject({ isAuthenticated: true, activeAccountId: ALICE });
  }, 60_000);

  it('keeps a password changed there to that server, also after a sign-in whose record names none', async () => {
    const [first, second] = [await openTab(), await openTab()];
    expect(await first.auth().login(SECOND, 'alice@example.test', SECOND_PASSWORD, undefined, true)).toBe(true);
    // As a version before this one writes it.
    const records = JSON.parse(localStorage.getItem('account-sign-ins')!) as Array<{ serverUrl?: string }>;
    localStorage.setItem('account-sign-ins', JSON.stringify(records.map(({ serverUrl: _, ...record }) => record)));
    await vi.waitFor(() => expect(second.client(ALICE)?.getServerUrl()).toBe(SECOND), { timeout: 5_000 });

    await second.auth().switchAccount(ALICE);
    await second.auth().updateBasicPassword('changed there');

    expect(slots.get(second.account(ALICE)!.cookieSlot)).toMatchObject({ serverUrl: SECOND, password: 'changed there' });
    expect(second.account(ALICE)?.serverUrl).toBe(SECOND);
  }, 60_000);

  it('goes on with the same client when only the address is written another way', async () => {
    const [first, second] = [await openTab(), await openTab()];
    const client = second.client(ALICE);
    passwords['alice@example.test'] = 'new';

    expect(await first.auth().login('https://MAIL.example.test:443/', 'alice@example.test', 'new', undefined, true)).toBe(true);

    await vi.waitFor(() => expect(client.getBasicPassword()).toBe('new'), { timeout: 15_000 });
    expect(second.client(ALICE)).toBe(client);
  }, 60_000);

  it('gives a pop-out on the first server none of it', async () => {
    const popout = await openTab({ popout: true });
    const channel = await import('@/lib/popout/channel');
    const asked = vi.spyOn(channel, 'requestWindowSession').mockResolvedValue({
      activeAccountId: ALICE,
      sessions: [{ accountId: ALICE, serverUrl: SECOND, username: 'alice@example.test', authMode: 'basic', authHeader: `Basic ${btoa(`alice@example.test:${SECOND_PASSWORD}`)}` }],
    });
    const other = new BroadcastChannel('bulwark-login-news');
    other.postMessage({ type: 'signed-in', accountId: ALICE });

    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(3), { timeout: 10_000 });
    other.close();
    await popout.client(ALICE).ping();
    expect(mixedUp()).toEqual([]);
  }, 60_000);

  it('stops no login there when the first one refuses the same password', async () => {
    const [first, second] = [await openTab(), await openTab()];
    const { JMAPClient } = await import('@/lib/jmap/client');
    const there = new JMAPClient(SECOND, 'alice@example.test', 'old');
    const { clients } = await import('@/stores/auth/connected-clients');
    clients.get(ALICE)!.disconnect();
    clients.set(ALICE, there);
    passwords['alice@example.test'] = 'new';

    await first.client(ALICE).ping().catch(() => {});
    await vi.waitFor(() => expect(first.account(ALICE)?.awaitingSignIn).toBe(true), { timeout: 15_000 });

    expect(second.client(ALICE)).toBe(there);
    expect(there.isPasswordRefused()).toBe(false);
  }, 60_000);
});

describe('while the refusal is not certain', () => {
  const LOGIN_CHECK = 'bulwark:login-check';
  let certain: boolean[];
  let checks: Array<{ account: string; signIn: () => void; until: AbortSignal }>;
  const onCheck = (event: Event) => { checks.push((event as CustomEvent<(typeof checks)[number]>).detail); };

  /** A tab whose organisation wants the data of a refused login deleted at once, or doesn't, with Alice just refused. */
  async function refusedTab(wipes: boolean, { kept = [ALICE], used, tabs: open = 1, flapping: down = false }: { kept?: string[]; used?: number; tabs?: number; flapping?: boolean } = {}) {
    const others = open > 1 ? [await openTab()] : [];
    const tab = await openTab();
    const [{ useOfflineStore }, { usePolicyStore }, { onCredentialsRejected }] = await Promise.all([
      import('@/lib/offline/state'), import('@/stores/policy-store'), import('@/lib/offline/credentials-rejected'), import('@/lib/device-policy'),
    ]);
    useOfflineStore.setState({ enabled: kept });
    const policy = { ...usePolicyStore.getState().policy, organisation: { devices: { wipeOnForcedSignOut: wipes } } };
    usePolicyStore.setState({ policy, rawPolicy: policy, loaded: true, partial: false, missing: false } as never);
    onCredentialsRejected((_account, sure) => { certain.push(sure); });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    for (const each of [tab, ...others]) {
      each.client(ALICE).onStateChange(() => {});
      each.client(ALICE).setupPushNotifications();
    }
    await vi.advanceTimersByTimeAsync(1_000);
    passwords['alice@example.test'] = 'new';
    logins = [];
    flapping = down;
    if (used !== undefined) failures = Array.from({ length: used }, () => Date.now());
    await tab.client(ALICE).ping().catch(() => {});
    return tab;
  }

  beforeEach(() => {
    certain = [];
    checks = [];
    window.addEventListener(LOGIN_CHECK, onCheck);
  });

  afterEach(() => {
    vi.useRealTimers();
    window.removeEventListener(LOGIN_CHECK, onCheck);
  });

  it('asks once more after a minute where the data would go, and ends the login when it is refused again', async () => {
    const tab = await refusedTab(true);
    await vi.advanceTimersByTimeAsync(55_000);
    expect(tab.account(ALICE)?.awaitingSignIn).toBeFalsy();
    expect(certain).toEqual([]);
    expect(checks).toHaveLength(1);
    expect(checks[0].until.aborted).toBe(false);
    expect(wrongTries()).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(10_000);

    expect(tab.account(ALICE)?.awaitingSignIn).toBe(true);
    expect(certain).toEqual([true]);
    expect(wrongTries()).toHaveLength(3);
    expect(checks[0].until.aborted).toBe(true);
  }, 60_000);

  it('goes on when the password is taken again after the minute', async () => {
    const tab = await refusedTab(true);
    const client = tab.client(ALICE);
    await vi.advanceTimersByTimeAsync(30_000);
    passwords['alice@example.test'] = 'old';
    await vi.advanceTimersByTimeAsync(35_000);

    expect(tab.client(ALICE)).toBe(client);
    expect(tab.account(ALICE)?.awaitingSignIn).toBeFalsy();
    await expect(client.ping()).resolves.toBeUndefined();
    expect(certain).toEqual([]);
    expect(messages).toEqual([]);
    expect(checks[0].until.aborted).toBe(true);
  }, 60_000);

  it('leaves it to its own server, not to a second one on the host, whether the data goes', async () => {
    const tab = await refusedTab(true);
    await vi.advanceTimersByTimeAsync(5_000);
    const other = new BroadcastChannel('bulwark-login-news');
    const said = async (server: string) => {
      const heard = new BroadcastChannel('bulwark-login-news');
      const arrived = new Promise((resolve) => { heard.onmessage = resolve; });
      other.postMessage({ type: 'refusal-checked', accountId: ALICE, server, result: { outcome: 'refused' } });
      await arrived;
      heard.close();
      await vi.advanceTimersByTimeAsync(2_000);
    };

    await said(SECOND);
    expect(tab.account(ALICE)?.awaitingSignIn).toBeFalsy();
    expect(certain).toEqual([]);

    await said(SERVER);
    other.close();
    expect(tab.account(ALICE)?.awaitingSignIn).toBe(true);
    expect(certain).toEqual([true]);
  }, 60_000);

  it('lets the user sign in again without waiting, and keeps the data for that', async () => {
    const tab = await refusedTab(true);
    await vi.advanceTimersByTimeAsync(5_000);
    checks[0].signIn();
    await vi.advanceTimersByTimeAsync(2_000);

    expect(tab.account(ALICE)?.awaitingSignIn).toBe(true);
    expect(certain).toEqual([false]);
    expect(tab.went).toHaveBeenCalledExactlyOnceWith(`/en/login?mode=add-account&account=${encodeURIComponent(ALICE)}`);
    expect(wrongTries()).toHaveLength(2);
  }, 60_000);

  it('ends the login at the first refusal where the data stays anyway', async () => {
    const tab = await refusedTab(false);
    await vi.advanceTimersByTimeAsync(3_000);

    expect(tab.account(ALICE)?.awaitingSignIn).toBe(true);
    expect(certain).toEqual([false]);
    expect(checks).toEqual([]);
    expect(wrongTries()).toHaveLength(2);
  }, 60_000);

  it('waits for that minute too without mail kept here: templates and plugin data would go', async () => {
    const tab = await refusedTab(true, { kept: [] });
    await vi.advanceTimersByTimeAsync(55_000);
    expect(tab.account(ALICE)?.awaitingSignIn).toBeFalsy();
    expect(checks).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(10_000);

    expect(tab.account(ALICE)?.awaitingSignIn).toBe(true);
    expect(certain).toEqual([true]);
  }, 60_000);

  it('stays stopped while the session address answers 503, then goes on by itself', async () => {
    const tab = await refusedTab(false, { used: 0, flapping: true });
    const client = tab.client(ALICE);
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    // The one the API refused. The checks after it got no answer about the password.
    expect(wrongTries().map((login) => login.path)).toEqual(['/jmap']);
    expect(sessionTries).toBeLessThanOrEqual(12);
    expect(checks.some((check) => !check.until.aborted)).toBe(true);
    expect(tab.account(ALICE)?.awaitingSignIn).toBeFalsy();
    expect(certain).toEqual([]);

    flapping = false;
    passwords['alice@example.test'] = 'old';
    await vi.advanceTimersByTimeAsync(65_000);

    expect(tab.client(ALICE)).toBe(client);
    await expect(client.ping()).resolves.toBeUndefined();
    expect(tab.account(ALICE)?.awaitingSignIn).toBeFalsy();
    expect(certain).toEqual([]);
    expect(messages).toEqual([]);
    expect(checks.every((check) => check.until.aborted)).toBe(true);
  }, 60_000);

  describe('at a mail server that takes ten wrong passwords in 15 minutes', () => {
    it.each([
      // The poll, its session check, and the check once the limit is over.
      ['eight were used and the data would go', 8, true, 1, 3],
      // The session check gets 429 already.
      ['nine were used', 9, false, 1, 2],
      ['nine were used, with two tabs open', 9, false, 2, 2],
    ])('sends hardly any more within an hour when %s', async (_name, used, wipes, open, sent) => {
      const tab = await refusedTab(wipes, { used, tabs: open });
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(checks.filter((check) => !check.until.aborted).length).toBeGreaterThan(0);
      expect(tab.account(ALICE)?.awaitingSignIn).toBeFalsy();

      await vi.advanceTimersByTimeAsync(50 * 60_000);

      expect(wrongTries().filter((login) => login.user === 'alice@example.test')).toHaveLength(sent);
      expect(tab.account(ALICE)?.awaitingSignIn).toBe(true);
      expect(certain).toEqual([wipes]);
      expect(checks.every((check) => check.until.aborted)).toBe(true);
    }, 60_000);

    it('goes on by itself when the password is taken again after a 429', async () => {
      const tab = await refusedTab(false, { used: 9 });
      const client = tab.client(ALICE);
      await vi.advanceTimersByTimeAsync(60_000);
      passwords['alice@example.test'] = 'old';
      expect(client.isPasswordRefused()).toBe(true);
      await vi.advanceTimersByTimeAsync(15 * 60_000);

      expect(tab.client(ALICE)).toBe(client);
      expect(client.isPasswordRefused()).toBe(false);
      await expect(client.ping()).resolves.toBeUndefined();
      expect(tab.account(ALICE)?.awaitingSignIn).toBeFalsy();
      expect(certain).toEqual([]);
      expect(messages).toEqual([]);
      expect(checks[0].until.aborted).toBe(true);
    }, 60_000);

    it('lets the user sign in again during that wait', async () => {
      const tab = await refusedTab(false, { used: 9 });
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      checks[0].signIn();
      await vi.advanceTimersByTimeAsync(2_000);

      expect(tab.account(ALICE)?.awaitingSignIn).toBe(true);
      expect(tab.went).toHaveBeenCalledExactlyOnceWith(`/en/login?mode=add-account&account=${encodeURIComponent(ALICE)}`);
    }, 60_000);

    it('waits a minute at least, whatever the Retry-After', async () => {
      const tab = await refusedTab(false, { used: 9 });
      vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (!url.startsWith(SERVER)) return ownServer(url, init);
        if (!atob(new Headers(init?.headers).get('Authorization')!.slice(6)).startsWith('alice')) return mailServer(url, init);
        logins.push({ user: 'zero', password: '', ok: false });
        return new Response('', { status: 429, headers: { 'Retry-After': '0' } });
      }));
      logins = [];
      await vi.advanceTimersByTimeAsync(25 * 60_000);

      const asked = logins.filter((login) => login.user === 'zero').length;
      expect(asked).toBeGreaterThan(5);
      expect(asked).toBeLessThanOrEqual(11);
      expect(tab.account(ALICE)?.awaitingSignIn).toBeFalsy();
    }, 60_000);
  });
});
