import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../client';
import { SERVER, echo, json, problem, session } from './helpers/login-server';

// The password was changed at the mail server while the page is open (#2550).
// Each refused request counts as a failed login there, so after the session URL
// refused it too, nothing goes out until the login has another password.

/** What the Legacy Proxy answers, and Stalwart. */
const proxy401 = () => json({ error: 'unauthorized' }, 401);
const stalwart401 = () => problem({ type: 'about:blank', status: 401, title: 'Unauthorized' }, 401);

const header = (password: string) => `Basic ${btoa(`alice:${password}`)}`;

/** The password the server takes, and what it says to any other. */
let accepted: string;
let refusal: () => Response;
/** An answer of its own for a request, before the password counts. */
let special: (url: string, authorization: string) => Response | Promise<Response> | null;
let sent: string[];

beforeEach(() => {
  vi.useFakeTimers();
  accepted = header('old');
  refusal = proxy401;
  special = () => null;
  sent = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const authorization = new Headers(init?.headers).get('Authorization') ?? '';
    sent.push(url.replace(SERVER, ''));
    const own = await special(url, authorization);
    if (own) return own;
    if (authorization !== accepted) return refusal();
    if (url.includes('/.well-known/jmap')) return session();
    return url.includes('/jmap') ? echo() : new Response('blob');
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(): Promise<{ client: JMAPClient; refused: Array<string | undefined>; doubts: unknown[] }> {
  const client = new JMAPClient(SERVER, 'alice', 'old');
  await client.connect();
  const refused: Array<string | undefined> = [];
  const doubts: unknown[] = [];
  client.onCredentialsRefused((_ms, refusedHeader, inDoubt) => {
    refused.push(refusedHeader);
    if (inDoubt) doubts.push(inDoubt);
  });
  client.onStateChange(() => {});
  // No push stream on this server: it polls every three seconds, beside the keep-alive.
  client.setupPushNotifications();
  await vi.advanceTimersByTimeAsync(6_000);
  sent = [];
  return { client, refused, doubts };
}

describe.each([
  ['the Legacy Proxy', proxy401],
  ['Stalwart', stalwart401],
])('a password %s refuses', (_name, answer) => {
  beforeEach(() => { refusal = answer; });

  it('stops every request: polls, the keep-alive, downloads and uploads', async () => {
    const { client, refused } = await open();
    accepted = header('new');

    await vi.advanceTimersByTimeAsync(60 * 60_000);
    await expect(client.ping()).rejects.toMatchObject({ name: 'CredentialsRefusedError' });
    await expect(client.fetchBlob('b1')).rejects.toMatchObject({ name: 'CredentialsRefusedError' });
    await expect(client.fetchBlobForTransfer('b1', undefined)).rejects.toMatchObject({ name: 'CredentialsRefusedError' });
    await expect(client.uploadBlob(new File(['x'], 'x.txt'))).rejects.toMatchObject({ name: 'CredentialsRefusedError' });
    await expect(client.uploadBlob(new File(['x'], 'x.txt'), { onProgress: () => {} })).rejects.toMatchObject({ name: 'CredentialsRefusedError' });
    await expect(client.reconnect()).rejects.toMatchObject({ name: 'CredentialsRefusedError' });

    // The request that was refused, and the session asked once about it.
    expect(sent).toEqual(['/jmap', '/.well-known/jmap']);
    expect(refused).toEqual([header('old')]);
    expect(client.getAuthHeader()).toBe('');
    client.disconnect();
  });
});

it('asks the session once for requests refused together, and none goes out meanwhile', async () => {
  const { client, refused } = await open();
  accepted = header('new');
  let answerSession = () => {};
  special = (url) => (url.includes('/.well-known/jmap')
    ? new Promise((resolve) => { answerSession = () => resolve(proxy401()); })
    : null);

  const together = [client.ping(), client.ping(), client.ping()].map((ping) => ping.catch((error: Error) => error.name));
  await vi.advanceTimersByTimeAsync(0);
  together.push(client.ping().catch((error: Error) => error.name));
  await vi.advanceTimersByTimeAsync(0);
  answerSession();

  expect(await Promise.all(together)).toEqual(Array(4).fill('CredentialsRefusedError'));
  expect(sent.filter((url) => url === '/jmap')).toHaveLength(3);
  expect(sent.filter((url) => url === '/.well-known/jmap')).toHaveLength(1);
  expect(refused).toHaveLength(1);
  client.disconnect();
});

it('goes on with the next password, polls included', async () => {
  const { client } = await open();
  accepted = header('new');
  await vi.advanceTimersByTimeAsync(10_000);
  expect(client.isPasswordRefused()).toBe(true);
  sent = [];

  client.updateBasicAuth('new');
  await expect(client.ping()).resolves.toBeUndefined();
  sent = [];
  await vi.advanceTimersByTimeAsync(6_000);

  expect(client.isPasswordRefused()).toBe(false);
  expect(sent.length).toBeGreaterThan(0);
  client.disconnect();
});

describe('a 401 that is not about the password', () => {
  it('from something behind the mail server, for one attachment or photo', async () => {
    const { client, refused } = await open();
    special = (url) => (url.includes('/d/') ? stalwart401() : null);

    for (let i = 0; i < 3; i++) {
      await expect(client.fetchBlob('photo')).rejects.toThrow('401');
      await vi.advanceTimersByTimeAsync(61_000);
    }

    expect(refused).toEqual([]);
    await expect(client.ping()).resolves.toBeUndefined();
    client.disconnect();
  });

  it('from something behind the mail server while the session gets 429', async () => {
    const { client, refused } = await open();
    special = (url) => {
      if (url.includes('/d/')) return stalwart401();
      return url.includes('/.well-known/jmap') ? new Response('', { status: 429, headers: { 'Retry-After': '10' } }) : null;
    };

    await expect(client.fetchBlob('photo')).rejects.toThrow('401');
    await vi.advanceTimersByTimeAsync(11_000);

    expect(refused).toEqual([]);
    expect(client.isPasswordRefused()).toBe(false);
    await expect(client.ping()).resolves.toBeUndefined();
    client.disconnect();
  });

  it('from a login page or a gateway in front of the server', async () => {
    const { client, refused } = await open();
    special = () => new Response('<html>Sign in</html>', { status: 401 });
    await client.ping().catch(() => {});
    special = () => null;

    expect(refused).toEqual([]);
    await expect(client.ping()).resolves.toBeUndefined();
    client.disconnect();
  });

  it('for a request that left with the old password while the new one came in', async () => {
    const { client, refused } = await open();
    let answerOld = () => {};
    special = (url, authorization) => (url.endsWith('/jmap') && authorization === header('old')
      ? new Promise((resolve) => { answerOld = () => resolve(proxy401()); })
      : null);
    const ping = client.ping();
    await vi.advanceTimersByTimeAsync(0);
    accepted = header('new');
    client.updateBasicAuth('new');
    answerOld();

    await expect(ping).resolves.toBeUndefined();
    expect(sent.filter((url) => url === '/.well-known/jmap')).toEqual([]);
    expect(refused).toEqual([]);
    client.disconnect();
  });

  it('when the new password comes in while the session is asked about the old one', async () => {
    const { client, refused } = await open();
    let answerSession = () => {};
    special = (url) => (url.includes('/.well-known/jmap')
      ? new Promise((resolve) => { answerSession = () => resolve(proxy401()); })
      : null);
    accepted = header('new');
    const ping = client.ping();
    await vi.advanceTimersByTimeAsync(0);
    client.updateBasicAuth('new');
    answerSession();

    await expect(ping).resolves.toBeUndefined();
    expect(refused).toEqual([]);
    client.disconnect();
  });

  it('or may not be, when the network goes before the session answers: it stops until it is asked again', async () => {
    const { client, doubts } = await open();
    special = (url) => {
      if (url.includes('/.well-known/jmap')) throw new TypeError('Failed to fetch');
      return proxy401();
    };
    const ping = client.ping().catch(() => {});
    await vi.advanceTimersByTimeAsync(5_000);
    await ping;
    special = () => null;

    expect(doubts).toEqual([{ retryAfterMs: undefined }]);
    await expect(client.ping()).rejects.toMatchObject({ name: 'CredentialsRefusedError' });
    // What the app does once the server took the password again.
    client.goOnAfterRefusal();
    await expect(client.ping()).resolves.toBeUndefined();
    client.disconnect();
  });

  it('for an access token that ran out, which is renewed', async () => {
    accepted = 'Bearer new';
    const refused: unknown[] = [];
    const client = JMAPClient.withBearer(SERVER, 'old', 'alice', async () => 'new');
    client.onCredentialsRefused((...args) => refused.push(args));
    await client.connect();

    await expect(client.ping()).resolves.toBeUndefined();
    expect(refused).toEqual([]);
    client.disconnect();
  });
});
