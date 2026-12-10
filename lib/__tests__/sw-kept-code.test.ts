import { describe, expect, it, vi } from 'vitest';
import { FakeCaches, loadWorker } from './sw-harness';

// Chunks a page asks the service worker to keep (app lock's sealing code,
// lib/app-lock/vault.ts): kept with offline mode off too, answered from the
// cache first, so a page that starts offline still has them.

const ORIGIN = 'https://mail.example.com';
const CHUNK = `${ORIGIN}/_next/static/chunks/6845.cef3e7f8849d042c.js`;

function sameOrigin(body: string) {
  const res = new Response(body, { status: 200, headers: { 'Content-Type': 'text/javascript' } });
  Object.defineProperty(res, 'type', { value: 'basic' });
  return res;
}

const settle = () => new Promise((r) => setTimeout(r, 0));

async function offlineModeOff(caches: FakeCaches) {
  const cache = await caches.open('bulwark-sw-state-v1');
  await cache.put('/__bulwark/offline-shell', new Response(JSON.stringify({ on: false })));
}

describe('kept code', () => {
  it('is fetched once when a page names it, and answered from the cache while offline, with offline mode off', async () => {
    const caches = new FakeCaches();
    await offlineModeOff(caches);
    let online = true;
    const fetchMock = vi.fn(async () => {
      if (!online) throw new TypeError('offline');
      return sameOrigin('sealing code');
    });
    const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: fetchMock });
    await settle();
    // Before the page asks: offline mode is off, so the worker stays out of the way.
    expect(await worker.request({ url: CHUNK })).toBeNull();

    await worker.dispatch('message', { data: { type: 'keep-code', urls: [CHUNK, `${ORIGIN}/api/config`, 'https://elsewhere.example/x.js'] } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    online = false;
    const answer = await worker.request({ url: CHUNK });
    expect(await answer?.text()).toBe('sealing code');

    // Named again: not fetched again.
    online = true;
    await worker.dispatch('message', { data: { type: 'keep-code', urls: [CHUNK] } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('survives the worker starting again', async () => {
    const caches = new FakeCaches();
    await offlineModeOff(caches);
    const first = loadWorker({ buildId: 'a', caches, clients: [], fetch: vi.fn(async () => sameOrigin('sealing code')) });
    await settle();
    await first.dispatch('message', { data: { type: 'keep-code', urls: [CHUNK] } });
    const second = loadWorker({ buildId: 'a', caches, clients: [], fetch: vi.fn(async () => { throw new TypeError('offline'); }) });
    await settle();
    expect(await (await second.request({ url: CHUNK }))?.text()).toBe('sealing code');
  });
});
