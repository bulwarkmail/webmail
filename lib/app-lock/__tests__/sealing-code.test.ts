/**
 * Which chunks the page names to the service worker once the sealing code has loaded: those the
 * import loaded, whatever the build called them, and nothing that loaded before it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const BASE = 'https://mail.example.com/_next/static/chunks';

/** Resource entries as the browser reports them, to whoever observes. */
class FakeObserver {
  static all: FakeObserver[] = [];
  pending: Array<{ name: string; startTime: number }> = [];
  constructor(readonly callback: (list: { getEntries: () => unknown[] }) => void) {
    FakeObserver.all.push(this);
  }
  observe() {}
  disconnect() {
    FakeObserver.all = FakeObserver.all.filter((other) => other !== this);
  }
  takeRecords() {
    const taken = this.pending;
    this.pending = [];
    return taken;
  }
  static report(name: string, startTime: number) {
    for (const observer of FakeObserver.all) observer.pending.push({ name, startTime });
  }
}

function addScript(src: string) {
  const script = document.createElement('script');
  script.src = src;
  document.head.appendChild(script);
  return script;
}

let posted: unknown[] = [];
let serviceWorker: EventTarget & { controller: { postMessage: (message: unknown) => void } };

beforeEach(() => {
  posted = [];
  document.head.innerHTML = '';
  FakeObserver.all = [];
  vi.stubGlobal('PerformanceObserver', FakeObserver);
  serviceWorker = Object.assign(new EventTarget(), { controller: { postMessage: (message: unknown) => posted.push(message) } });
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: serviceWorker });
  vi.resetModules();
});

afterEach(() => {
  vi.doUnmock('@/lib/pqc/seal');
  vi.unstubAllGlobals();
  vi.resetModules();
  delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
});

async function load(onImport: () => void) {
  vi.doMock('@/lib/pqc/seal', async () => {
    onImport();
    return { warmUp: async () => {} };
  });
  const code = await import('../sealing-code');
  const { currentBuildId } = await import('@/lib/app-update');
  await code.preloadSealing();
  return { code, buildId: currentBuildId() };
}

describe('naming the sealing code to the service worker', () => {
  it('names the chunk scripts the import added, not the ones the page had', async () => {
    addScript(`${BASE}/boot-1.js`);
    addScript(`${BASE}/boot-2.js`);
    const { buildId } = await load(() => {
      addScript(`${BASE}/6845.cef3e7f8849d042c.js`);
      addScript(`${BASE}/noble.0a1b2c3d.js`);
      addScript('https://mail.example.com/some-other-script.js');
    });
    expect(posted).toEqual([{ type: 'keep-code', buildId, urls: [`${BASE}/6845.cef3e7f8849d042c.js`, `${BASE}/noble.0a1b2c3d.js`] }]);
  });

  it('with a runtime that takes its script tags off again, names the chunk requests that started during the import', async () => {
    addScript(`${BASE}/boot-1.js`);
    const { buildId } = await load(() => {
      const now = performance.now();
      // A boot chunk that started before the import and ends during it.
      FakeObserver.report(`${BASE}/boot-late.js`, now - 50);
      FakeObserver.report(`${BASE}/6845.cef3e7f8849d042c.js`, now + 1);
      FakeObserver.report('https://mail.example.com/api/config', now + 2);
      const script = addScript(`${BASE}/noble.0a1b2c3d.js`);
      FakeObserver.report(`${BASE}/noble.0a1b2c3d.js`, now + 3);
      script.remove();
    });
    expect(posted).toEqual([{ type: 'keep-code', buildId, urls: [`${BASE}/6845.cef3e7f8849d042c.js`, `${BASE}/noble.0a1b2c3d.js`] }]);
  });

  it('names them again to a worker that takes over later, as after a deploy', async () => {
    const { buildId } = await load(() => {
      addScript(`${BASE}/6845.cef3e7f8849d042c.js`);
    });
    const message = { type: 'keep-code', buildId, urls: [`${BASE}/6845.cef3e7f8849d042c.js`] };
    expect(posted).toEqual([message]);
    serviceWorker.controller = { postMessage: (next: unknown) => posted.push({ to: 'next worker', ...(next as object) }) };
    serviceWorker.dispatchEvent(new Event('controllerchange'));
    expect(posted).toEqual([message, { to: 'next worker', ...message }]);
  });

  it('names nothing when the import fails, and tries again once the browser is back online', async () => {
    let fail = true;
    vi.doMock('@/lib/pqc/seal', async () => {
      if (fail) throw new Error('Loading chunk failed');
      addScript(`${BASE}/6845.cef3e7f8849d042c.js`);
      return { warmUp: async () => {} };
    });
    const code = await import('../sealing-code');
    expect(await code.preloadSealing()).toBeNull();
    expect(posted).toEqual([]);
    fail = false;
    vi.resetModules();
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(code.sealingNow()).not.toBeNull());
  });
});
