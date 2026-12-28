import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../client';
import { SERVER, echo, problem as problemDocument, session } from './helpers/login-server';

// A 401 after a fresh try at signing in is the one signal a password login has
// that its credentials are over. So what else looks like one must not count.

const problem = () => problemDocument({ type: 'about:blank', status: 401, title: 'Unauthorized', detail: 'You have to authenticate first.' }, 401);
const html401 = () => new Response('<html>Sign in to the proxy</html>', { status: 401, headers: { 'Content-Type': 'text/html' } });

let answers: { api: () => Response; session: () => Response };

function stubServer(): void {
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => (String(input).includes('/.well-known/jmap') ? answers.session() : answers.api())));
}

const connectedBasic = () => connected(new JMAPClient(SERVER, 'alice', 'secret'));
/** Nothing can renew it, and the session isn't asked about it: its refusal has to last to count. */
const connectedToken = () => connected(JMAPClient.withBearer(SERVER, 'pasted', 'alice'));

async function connected(client: JMAPClient): Promise<{ client: JMAPClient; refused: number[]; doubts: unknown[] }> {
  answers = { session, api: echo };
  await client.connect();
  const refused: number[] = [];
  const doubts: unknown[] = [];
  client.onCredentialsRefused((ms, _header, inDoubt) => {
    refused.push(ms);
    if (inDoubt) doubts.push(inDoubt);
  });
  return { client, refused, doubts };
}

beforeEach(() => {
  vi.useRealTimers();
  stubServer();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a password login', () => {
  it('counts when the session URL refuses too', async () => {
    const { client, refused } = await connectedBasic();
    answers = { api: problem, session: problem };
    await client.ping().catch(() => {});
    expect(refused).toHaveLength(1);
    client.disconnect();
  });

  it('counts when the session answers and the retry is refused', async () => {
    const { client, refused } = await connectedBasic();
    answers = { api: problem, session };
    await client.ping().catch(() => {});
    expect(refused).toHaveLength(1);
    client.disconnect();
  });

  it('only stops in doubt when the session URL gives a 500: that says nothing about the password', async () => {
    const { client, doubts } = await connectedBasic();
    answers = { api: problem, session: () => new Response('oops', { status: 500 }) };
    await client.ping().catch(() => {});
    // The app waits and asks again: nobody is signed out for it.
    expect(doubts).toEqual([{ retryAfterMs: undefined }]);
    client.disconnect();
  });

  it('only stops in doubt when the network breaks on the way', async () => {
    const { client, doubts } = await connectedBasic();
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      if (String(input).includes('/.well-known/jmap')) throw new TypeError('Failed to fetch');
      return problem();
    }));
    await client.ping().catch(() => {});
    expect(doubts).toEqual([{ retryAfterMs: undefined }]);
    client.disconnect();
  });

  it('doesn\'t count a proxy\'s page', async () => {
    const { client, refused } = await connectedBasic();
    answers = { api: html401, session: html401 };
    await client.ping().catch(() => {});
    expect(refused).toEqual([]);
    client.disconnect();
  });

  it('doesn\'t count a plain 500, or a 403', async () => {
    const { client, refused } = await connectedBasic();
    answers = { api: () => new Response('nope', { status: 500 }), session };
    await client.ping().catch(() => {});
    answers = { api: () => new Response(JSON.stringify({ status: 403 }), { status: 403 }), session };
    await client.ping().catch(() => {});
    expect(refused).toEqual([]);
    client.disconnect();
  });

  it('counts at connect, so a restore can tell', async () => {
    answers = { api: echo, session: problem };
    const client = new JMAPClient(SERVER, 'alice', 'secret');
    const refused: number[] = [];
    client.onCredentialsRefused((ms) => refused.push(ms));
    await expect(client.connect()).rejects.toThrow('Invalid username or password');
    expect(refused).toHaveLength(1);
  });
});

describe('after a refusal that has to last to count (#1966)', () => {
  // The issue's tab: the push stream fell back to polling every 3 s, and each
  // refused poll was followed by a session request. Stalwart bans an address
  // after 30 failed logins.
  let sent: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = String(input);
      sent.push(url);
      return url.includes('/.well-known/jmap') ? answers.session() : answers.api();
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function pollFor(ms: number, client: JMAPClient): Promise<void> {
    for (let t = 0; t < ms; t += 3_000) {
      client.ping().catch(() => {});
      await vi.advanceTimersByTimeAsync(3_000);
    }
  }

  it('sends nothing for a minute, then one try that confirms it and signs out', async () => {
    const { client, refused } = await connectedToken();
    client.onCredentialsRefused((ms) => {
      refused.push(ms);
      // What the auth store does once the refusal lasted a minute.
      if (ms >= 60_000) client.disconnect();
    });
    sent = [];
    answers = { api: problem, session: problem };

    await pollFor(5 * 60_000, client);

    expect(refused).toHaveLength(2);
    expect(refused[1]).toBeGreaterThanOrEqual(60_000);
    expect(sent.length).toBeLessThanOrEqual(6);
  });

  it('fails the requests in between without sending them', async () => {
    const { client } = await connectedBasic();
    answers = { api: problem, session };
    await client.ping().catch(() => {});
    sent = [];

    await expect(client.ping()).rejects.toMatchObject({ name: 'CredentialsRefusedError' });
    await vi.advanceTimersByTimeAsync(59_000);
    await expect(client.ping()).rejects.toMatchObject({ name: 'CredentialsRefusedError' });
    expect(sent).toEqual([]);
    client.disconnect();
  });

  it('goes on as before when the login is accepted again after the minute', async () => {
    const { client, refused } = await connectedBasic();
    answers = { api: problem, session };
    await client.ping().catch(() => {});
    answers = { api: echo, session };

    await vi.advanceTimersByTimeAsync(60_000);
    await expect(client.ping()).resolves.toBeUndefined();
    expect(refused).toEqual([0]);
    client.disconnect();
  });

  // WebKit drops the Authorization header on the redirect from
  // /.well-known/jmap, Stalwart answers that request with an empty session,
  // and the client asks the final URL again with credentials.
  function redirectedTo(res: Response, url: string): Response {
    Object.defineProperty(res, 'redirected', { value: true });
    Object.defineProperty(res, 'url', { value: url });
    return res;
  }
  const emptySession = () => new Response(JSON.stringify({ accounts: {}, username: '', capabilities: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });

  function stubWebKit(resent: () => Response): void {
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = String(input);
      sent.push(url);
      if (url.includes('/.well-known/jmap')) return redirectedTo(emptySession(), `${SERVER}/jmap/session`);
      if (url.endsWith('/jmap/session')) return resent();
      return problem();
    }));
  }

  it('stops in WebKit too, where the redirected session request goes without the password', async () => {
    const { client, refused } = await connectedBasic();
    sent = [];
    stubWebKit(problem);

    await pollFor(5 * 60_000, client);

    expect(refused).toHaveLength(1);
    expect(sent).toHaveLength(3);
  });

  it('stops when the request sent again after the redirect gets 429', async () => {
    const { client } = await connectedBasic();
    stubWebKit(() => new Response('', { status: 429 }));
    await client.ping().catch(() => {});
    sent = [];

    await expect(client.ping()).rejects.toMatchObject({ name: 'CredentialsRefusedError' });
    await vi.advanceTimersByTimeAsync(59_000);
    await expect(client.ping()).rejects.toMatchObject({ name: 'CredentialsRefusedError' });
    expect(sent).toEqual([]);
    client.disconnect();
  });

  it('asks less and less often in a window that doesn\'t sign out', async () => {
    const { client } = await connectedToken();
    sent = [];
    answers = { api: problem, session: problem };

    await pollFor(60 * 60_000, client);

    // Tries at 0, 1, 3, 7, 15, 30 and 45 minutes, one request each.
    expect(sent.length).toBeLessThan(30);
    client.disconnect();
  });
});

describe('a token login', () => {
  function bearer(renewed: string | null): { client: JMAPClient; refused: number[]; renew: ReturnType<typeof vi.fn> } {
    const renew = vi.fn(async () => renewed);
    const client = JMAPClient.withBearer(SERVER, 'old', 'alice', renew);
    const refused: number[] = [];
    client.onCredentialsRefused((ms) => refused.push(ms));
    return { client, refused, renew };
  }

  it('counts when a token issued just now is refused', async () => {
    answers = { api: problem, session: problem };
    const { client, refused, renew } = bearer('new');
    await expect(client.connect()).rejects.toThrow();
    expect(renew).toHaveBeenCalled();
    expect(refused).toHaveLength(1);
  });

  it('doesn\'t count when no new token came: the renewal has its own rules', async () => {
    answers = { api: problem, session: problem };
    const { client, refused } = bearer(null);
    await expect(client.connect()).rejects.toThrow();
    expect(refused).toEqual([]);
  });

  it('measures from the first refusal, and a good answer starts it over', async () => {
    const { client, refused } = await connectedToken();
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1_000_000);
    answers = { api: problem, session: problem };
    await client.ping().catch(() => {});
    now.mockReturnValue(1_090_000);
    await client.ping().catch(() => {});
    expect(refused).toEqual([0, 90_000]);

    // After the hold of the second refusal (two minutes).
    answers = { api: echo, session };
    now.mockReturnValue(1_300_000);
    await client.ping();
    answers = { api: problem, session: problem };
    now.mockReturnValue(1_400_000);
    await client.ping().catch(() => {});
    expect(refused).toEqual([0, 90_000, 0]);
    client.disconnect();
  });

  it('counts for a pasted token, which nothing can renew', async () => {
    answers = { api: problem, session: problem };
    const client = JMAPClient.withBearer(SERVER, 'pasted', 'alice');
    const refused: number[] = [];
    client.onCredentialsRefused((ms) => refused.push(ms));
    await expect(client.connect()).rejects.toThrow();
    expect(refused).toHaveLength(1);
  });
});
