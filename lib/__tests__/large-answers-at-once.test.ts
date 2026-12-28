// @vitest-environment node
// Routes that hold another server's whole answer, or an upload, keep to a
// budget per mailbox and in all.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const MB = 1024 * 1024;

let login = 'ann@mail.example';
const credentials = async () => ({
  serverUrl: 'https://mail.example', authHeader: 'Basic x', username: login, accountName: login, slot: 0, trusted: true, confirmed: true,
});
vi.mock('@/lib/stalwart/credentials', () => ({ getStalwartCredentials: () => credentials(), getLiveStalwartCredentials: () => credentials() }));

const publicFetch = vi.fn();
vi.mock('@/lib/security/url-guard', async (original) => ({
  ...(await original<typeof import('@/lib/security/url-guard')>()),
  fetchPublicUrl: (...args: unknown[]) => publicFetch(...args),
}));
const jmapServer = vi.fn();
vi.mock('@/lib/stalwart/server-fetch', async (original) => ({
  ...(await original<typeof import('@/lib/stalwart/server-fetch')>()),
  fetchJmapServer: (...args: unknown[]) => jmapServer(...args),
}));
const postJmap = vi.fn();
vi.mock('@/lib/stalwart/jmap-api', async (original) => ({
  ...(await original<typeof import('@/lib/stalwart/jmap-api')>()),
  postJmap: (...args: unknown[]) => postJmap(...args),
}));
vi.mock('@/lib/admin/third-party-mode', async (original) => ({
  ...(await original<typeof import('@/lib/admin/third-party-mode')>()),
  isNoThirdPartyTrafficOn: async () => false,
}));

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/** Answers of `size` bytes that arrive once `open` is called, counting how many are asked for at once. */
function upstream(size: number) {
  let open = () => {};
  const opened = new Promise<void>((resolve) => { open = resolve; });
  const state = { running: 0, most: 0, asked: 0, open };
  const answer = async () => {
    state.asked++;
    state.most = Math.max(state.most, ++state.running);
    await opened;
    state.running--;
    return new Response(new Uint8Array(size).fill(0x20));
  };
  return { state, answer };
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}) => new NextRequest(`https://webmail.example${path}`, {
  method: 'POST',
  headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
const statuses = (responses: Response[]) => responses.reduce<Record<number, number>>((all, r) => ({ ...all, [r.status]: (all[r.status] ?? 0) + 1 }), {});
const drain = (responses: Response[]) => Promise.all(responses.map((r) => r.body?.cancel()));

beforeEach(() => {
  login = 'ann@mail.example';
  vi.clearAllMocks();
});

describe('calendar subscriptions', () => {
  const load = async () => (await import('@/app/api/fetch-ical/route')).POST;
  const feed = (i: number) => post('/api/fetch-ical', { url: `https://feeds.example/${i}.ics` });

  it('fetches a few at once for one mailbox and tells the others to come back', async () => {
    const POST = await load();
    const { state, answer } = upstream(24 * MB);
    publicFetch.mockImplementation(answer);
    const all = Promise.all(Array.from({ length: 40 }, (_, i) => POST(feed(i))));
    await tick(50);
    expect(state.most).toBeLessThanOrEqual(4);
    state.open();
    const responses = await all;
    const refused = responses.filter((r) => r.status === 429 || r.status === 503);
    expect(responses.filter((r) => r.status === 200).length).toBeLessThanOrEqual(2);
    expect(refused.length).toBeGreaterThanOrEqual(38);
    expect(refused.every((r) => Number(r.headers.get('retry-after')) > 0)).toBe(true);
    await drain(responses);
  });

  it('fetches again once the ones before are done', async () => {
    const POST = await load();
    publicFetch.mockImplementation(async () => new Response(new Uint8Array(24 * MB)));
    for (let i = 0; i < 6; i++) {
      const response = await POST(feed(i));
      expect(response.status).toBe(200);
      expect((await response.arrayBuffer()).byteLength).toBe(24 * MB);
    }
  });

  it('holds only so much for all mailboxes together', async () => {
    const POST = await load();
    publicFetch.mockImplementation(async () => new Response(new Uint8Array(24 * MB)));
    const responses: Response[] = [];
    for (let i = 0; i < 12; i++) {
      login = `user${i}@mail.example`;
      responses.push(await POST(feed(i)));
    }
    expect(statuses(responses)).toEqual({ 200: 4, 503: 8 });
    await drain(responses);
    expect((await POST(feed(0))).status).toBe(200);
  });

  it('refreshes two hundred subscriptions one after the other, and says when the minute is used up', async () => {
    login = 'many@mail.example';
    const POST = await load();
    publicFetch.mockImplementation(async () => new Response('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n'));
    const responses: Response[] = [];
    for (let i = 0; i < 320; i++) responses.push(await POST(feed(i)));
    expect(statuses(responses.slice(0, 200))).toEqual({ 200: 200 });
    expect(statuses(responses)[429]).toBe(20);
    expect(Number(responses.at(-1)!.headers.get('retry-after'))).toBeLessThanOrEqual(60);
  });
});

describe('other routes that hold a whole answer', () => {
  /** Four of the largest answers for four mailboxes: two fit, and one more once those are gone. */
  async function expectBounded(ask: () => Promise<Response>) {
    const responses: Response[] = [];
    for (let i = 0; i < 4; i++) {
      login = `user${i}@mail.example`;
      responses.push(await ask());
    }
    expect(responses.map((r) => r.status)).toEqual([200, 200, 503, 503]);
    expect(responses[2].headers.get('retry-after')).toBeTruthy();
    await drain(responses);
    const next = await ask();
    expect(next.status).toBe(200);
    await drain([next]);
  }

  it('passes on JMAP answers', async () => {
    const { POST } = await import('@/app/api/account/stalwart/jmap/route');
    postJmap.mockImplementation(async () => new Response(new Uint8Array(45 * MB), { headers: { 'content-type': 'application/json' } }));
    await expectBounded(() => POST(post('/api/account/stalwart/jmap', { using: [], methodCalls: [] })));
  });

  it('passes on WebDAV listings', async () => {
    const { POST } = await import('@/app/api/webdav/route');
    jmapServer.mockImplementation(async () => new Response(new Uint8Array(45 * MB)));
    await expectBounded(() => POST(post('/api/webdav', '<propfind/>', { 'x-webdav-method': 'PROPFIND' })));
  });

  it('looks up the keys of a hundred recipients at once, and no more than fits', async () => {
    const { POST } = await import('@/app/api/wkd-lookup/route');
    const ask = () => POST(post('/api/wkd-lookup', { domain: 'rcpt.example', hash: 'y'.repeat(32), localPart: 'a', variant: 0 }));
    publicFetch.mockImplementation(async () => new Response(new Uint8Array(20_000)));
    expect(statuses(await Promise.all(Array.from({ length: 100 }, ask)))).toEqual({ 200: 100 });
    publicFetch.mockImplementation(async () => new Response(new Uint8Array(2 * MB)));
    const large = await Promise.all(Array.from({ length: 40 }, ask));
    expect(statuses(large)).toEqual({ 200: 8, 503: 32 });
    await drain(large);
  });
});
