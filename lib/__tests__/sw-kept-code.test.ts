import { describe, expect, it, vi } from 'vitest';
import { FakeCaches, loadWorker } from './sw-harness';

// Chunks a page asks the service worker to keep (app lock's sealing code,
// lib/app-lock/sealing-code.ts): kept per build with offline mode off too,
// answered from the cache first, so a page that starts offline still has them.

const ORIGIN = 'https://mail.example.com';
const CHUNK = `${ORIGIN}/_next/static/chunks/6845.cef3e7f8849d042c.js`;
const NOBLE = `${ORIGIN}/_next/static/chunks/0a1b2c3d4e5f6789.js`;

function answer(body: string, type = 'text/javascript', extra: { redirected?: boolean } = {}) {
  const res = new Response(body, { status: 200, headers: { 'Content-Type': type } });
  Object.defineProperty(res, 'type', { value: 'basic' });
  if (extra.redirected) Object.defineProperty(res, 'redirected', { value: true });
  return res;
}

const settle = () => new Promise((r) => setTimeout(r, 0));

async function offlineMode(caches: FakeCaches, on: boolean) {
  const cache = await caches.open('bulwark-sw-state-v1');
  await cache.put('/__bulwark/offline-shell', new Response(JSON.stringify({ on })));
}

const keep = (urls: string[], buildId = 'a', source: { id: string } = { id: 'tab-1' }) => ({ data: { type: 'keep-code', buildId, urls }, source });

describe('kept code', () => {
  it('is fetched once when a page names it, and answered from the cache while offline, with offline mode off', async () => {
    const caches = new FakeCaches();
    await offlineMode(caches, false);
    let online = true;
    const fetchMock = vi.fn(async () => {
      if (!online) throw new TypeError('offline');
      return answer('sealing code');
    });
    const worker = loadWorker({ buildId: 'a', caches, clients: [{ id: 'tab-1' }], fetch: fetchMock });
    await settle();
    // Before the page asks: offline mode is off, so the worker stays out of the way.
    expect(await worker.request({ url: CHUNK })).toBeNull();

    await worker.dispatch('message', keep([CHUNK, `${ORIGIN}/api/config`, 'https://elsewhere.example/x.js', `${ORIGIN}/_next/static/css/app.css`]));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect([...caches.stores.keys()]).toContain('bulwark-kept-code-a');
    online = false;
    expect(await (await worker.request({ url: CHUNK }))?.text()).toBe('sealing code');

    // Named again: not fetched again.
    online = true;
    await worker.dispatch('message', keep([CHUNK]));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('is there for the first request after the worker starts again, before its keys were read', async () => {
    const caches = new FakeCaches();
    await offlineMode(caches, false);
    const first = loadWorker({ buildId: 'a', caches, clients: [{ id: 'tab-1' }], fetch: vi.fn(async () => answer('sealing code')) });
    await first.dispatch('message', keep([CHUNK]));
    const second = loadWorker({ buildId: 'a', caches, clients: [], fetch: vi.fn(async () => { throw new TypeError('offline'); }) });
    // No settle: the request comes while the worker still reads its caches.
    expect(await (await second.request({ url: CHUNK }))?.text()).toBe('sealing code');
  });

  it('a worker that started before another one kept the code takes it from the cache when named again, without the network', async () => {
    const caches = new FakeCaches();
    await offlineMode(caches, false);
    // The next build's worker reads the caches first; the one before keeps the code after.
    const next = loadWorker({ buildId: 'b', caches, clients: [{ id: 'tab-1' }], fetch: vi.fn(async () => { throw new TypeError('offline'); }) });
    await settle();
    const before = loadWorker({ buildId: 'a', caches, clients: [{ id: 'tab-1' }], fetch: vi.fn(async () => answer('sealing code')) });
    await before.dispatch('message', keep([CHUNK], 'b'));
    expect(await next.request({ url: CHUNK })).toBeNull();
    // The page names it again once the next worker controls it.
    await next.dispatch('message', keep([CHUNK], 'b'));
    expect(await (await next.request({ url: CHUNK }))?.text()).toBe('sealing code');
  });

  it('keeps only JavaScript that came straight from this origin\'s static files', async () => {
    const caches = new FakeCaches();
    await offlineMode(caches, false);
    const answers: Record<string, Response> = {
      [CHUNK]: answer('<html>proxy error</html>', 'text/html'),
      [NOBLE]: answer('moved', 'text/javascript', { redirected: true }),
    };
    const worker = loadWorker({ buildId: 'a', caches, clients: [{ id: 'tab-1' }], fetch: vi.fn(async (url: unknown) => answers[String(url)]) });
    await worker.dispatch('message', keep([CHUNK, NOBLE]));
    expect((await (await caches.open('bulwark-kept-code-a')).keys())).toEqual([]);
    expect(await worker.request({ url: CHUNK })).toBeNull();
  });

  it('keeps at most 64 chunks of what one page names, the first ones (the page names the sealing code first)', async () => {
    const caches = new FakeCaches();
    await offlineMode(caches, false);
    const urls = Array.from({ length: 80 }, (_, i) => `${ORIGIN}/_next/static/chunks/${String(i).padStart(4, '0')}.js`);
    const worker = loadWorker({ buildId: 'a', caches, clients: [{ id: 'tab-1' }], fetch: vi.fn(async () => answer('x')) });
    await worker.dispatch('message', keep(urls));
    const kept = (await (await caches.open('bulwark-kept-code-a')).keys()).map((r) => r.url);
    expect(kept).toEqual(urls.slice(0, 64));
  });

  it('is kept per build: a new build\'s worker drops an older build\'s once no tab runs it', async () => {
    const caches = new FakeCaches();
    await offlineMode(caches, false);
    const fetch = vi.fn(async () => answer('code'));
    const old = loadWorker({ buildId: 'a', caches, clients: [{ id: 'tab-1' }], fetch });
    await old.dispatch('message', keep([CHUNK], 'a'));

    // After a deploy: tab-1 still runs build a, tab-2 runs b and names b's chunks.
    const next = loadWorker({ buildId: 'b', caches, clients: [{ id: 'tab-1' }, { id: 'tab-2' }], fetch });
    await next.dispatch('activate');
    await next.dispatch('message', keep([NOBLE], 'b', { id: 'tab-2' }));
    expect([...caches.stores.keys()].filter((name) => name.startsWith('bulwark-kept-code-')).sort()).toEqual(['bulwark-kept-code-a', 'bulwark-kept-code-b']);

    // tab-1 closed: build a's kept code goes at the next keep or activation, b's stays.
    const later = loadWorker({ buildId: 'b', caches, clients: [{ id: 'tab-2' }], fetch });
    await later.dispatch('activate');
    expect([...caches.stores.keys()].filter((name) => name.startsWith('bulwark-kept-code-'))).toEqual(['bulwark-kept-code-b']);
    await settle();
    expect(await later.request({ url: CHUNK })).toBeNull();
    expect(await (await later.request({ url: NOBLE }))?.text()).toBe('code');
  });

  it('a build id that isn\'t one goes under the worker\'s own build', async () => {
    const caches = new FakeCaches();
    await offlineMode(caches, false);
    const worker = loadWorker({ buildId: 'a', caches, clients: [{ id: 'tab-1' }], fetch: vi.fn(async () => answer('code')) });
    await worker.dispatch('message', keep([CHUNK], '../../evil'));
    expect([...caches.stores.keys()].filter((name) => name.startsWith('bulwark-kept-code-'))).toEqual(['bulwark-kept-code-a']);
  });
});

describe('the offline static cache', () => {
  it('doesn\'t keep a page or a redirect answered for a static file', async () => {
    const caches = new FakeCaches();
    await offlineMode(caches, true);
    const answers: Record<string, Response> = {
      [CHUNK]: answer('<html>proxy error</html>', 'text/html; charset=utf-8'),
      [NOBLE]: answer('moved', 'text/javascript', { redirected: true }),
    };
    const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: vi.fn(async (req: unknown) => answers[(req as { url: string }).url]) });
    await settle();
    await worker.request({ url: CHUNK });
    await worker.request({ url: NOBLE });
    await settle();
    expect(await caches.match(CHUNK)).toBeUndefined();
    expect(await caches.match(NOBLE)).toBeUndefined();
  });
});
