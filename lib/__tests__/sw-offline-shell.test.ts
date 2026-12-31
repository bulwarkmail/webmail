import { describe, expect, it, vi } from 'vitest';
import { FakeCaches, loadWorker } from './sw-harness';

const ORIGIN = 'https://mail.example.com';

/** A file or page of this origin, as the network answers it. */
function sameOrigin(body: string, type = 'text/html', { redirected = false } = {}) {
  const res = new Response(body, { status: 200, headers: { 'Content-Type': type } });
  Object.defineProperty(res, 'type', { value: 'basic' });
  if (redirected) Object.defineProperty(res, 'redirected', { value: true });
  return res;
}

async function shellOn(caches: FakeCaches, on: boolean) {
  const cache = await caches.open('bulwark-sw-state-v1');
  await cache.put('/__bulwark/offline-shell', new Response(JSON.stringify({ on })));
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('the offline app shell', () => {
  // Offline mode's app shell in the service worker (#523): nothing is cached
  // or answered while it is off; while it is on, pages are network first and
  // kept in this build's cache, chunks come from any build's cache first.

  describe('the app lock\'s question whether a reload would land anywhere', () => {
    const probe = new Headers({ 'x-bulwark-reload-probe': '1' });

    it('is answered from the shell while offline: a reload would work', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, true);
      let online = true;
      const fetchMock = vi.fn(async () => {
        if (!online) throw new TypeError('offline');
        return sameOrigin('<html>');
      });
      const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: fetchMock });
      await settle();
      await worker.request({ url: `${ORIGIN}/mail`, mode: 'navigate' });
      await settle();
      online = false;
      const answer = await worker.request({ url: `${ORIGIN}/mail`, headers: probe });
      expect(answer?.status).toBe(200);
    });

    it('gives the 5xx through: a reload would land on that', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, true);
      const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: vi.fn(async () => new Response('', { status: 502 })) });
      await settle();
      const answer = await worker.request({ url: `${ORIGIN}/mail`, headers: probe });
      expect(answer?.status).toBe(502);
    });

    it('fails with no shell and no network, so the page knows to stay', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, true);
      const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: vi.fn(async () => { throw new TypeError('offline'); }) });
      await settle();
      await expect(worker.request({ url: `${ORIGIN}/mail`, headers: probe })).rejects.toThrow();
    });

    it('leaves any other fetch of a page to the network', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, true);
      const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: vi.fn(async () => sameOrigin('<html>')) });
      await settle();
      expect(await worker.request({ url: `${ORIGIN}/mail` })).toBeNull();
    });
  });

  describe('service worker with offline mode off', () => {
    it('leaves every request to the network and caches nothing', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, false);
      const fetchMock = vi.fn(async () => sameOrigin('<html>'));
      const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: fetchMock });
      await settle();
      expect(await worker.request({ url: `${ORIGIN}/mail`, mode: 'navigate' })).toBeNull();
      expect(await worker.request({ url: `${ORIGIN}/_next/static/chunks/app.js` })).toBeNull();
      expect((await caches.keys()).filter((k) => k.startsWith('bulwark-shell-'))).toEqual([]);
    });

    it('also when nothing was ever stored', async () => {
      const caches = new FakeCaches();
      const fetchMock = vi.fn(async () => sameOrigin('<html>'));
      const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: fetchMock });
      await settle();
      expect(await worker.request({ url: `${ORIGIN}/mail`, mode: 'navigate' })).toBeNull();
    });
  });

  describe('service worker with offline mode on', () => {
    it('keeps the pages it served and serves them when the network fails', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, true);
      let online = true;
      const fetchMock = vi.fn(async () => {
        if (!online) throw new TypeError('Failed to fetch');
        return sameOrigin('<html>mail page</html>');
      });
      const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: fetchMock });
      await settle();
      const first = await worker.request({ url: `${ORIGIN}/mail`, mode: 'navigate' });
      expect(await first!.text()).toBe('<html>mail page</html>');
      await settle();
      expect(await caches.has('bulwark-shell-a')).toBe(true);

      online = false;
      const offline = await worker.request({ url: `${ORIGIN}/mail`, mode: 'navigate' });
      expect(await offline!.text()).toBe('<html>mail page</html>');
      // A deeper page of the same section falls back to the section's page.
      const deep = await worker.request({ url: `${ORIGIN}/mail/inbox/abc`, mode: 'navigate' });
      expect(await deep!.text()).toBe('<html>mail page</html>');
    });

    it('answers Settings with a last-resort notice when its offline copy is absent, and leaves other pages to fail', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, true);
      const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: vi.fn(async () => { throw new TypeError('Failed to fetch'); }) });
      await settle();
      const settings = await worker.request({ url: `${ORIGIN}/settings`, mode: 'navigate' });
      expect(settings!.status).toBe(200);
      expect(settings!.headers.get('content-type')).toContain('text/html');
      const body = await settings!.text();
      expect(body).toContain('Settings needs a connection');
      expect(body).toContain('color-scheme');
      expect(body).toContain('href="/"');
      expect(body).toContain('Back to mail');
      const deepSettings = await worker.request({ url: `${ORIGIN}/settings/general`, mode: 'navigate' });
      expect(deepSettings!.status).toBe(200);
      expect(await deepSettings!.text()).toContain('Back to mail');
      await expect(worker.request({ url: `${ORIGIN}/mail`, mode: 'navigate' })).rejects.toThrow('Failed to fetch');
      // The app asks whether Settings would load, and the notice isn't Settings.
      const probe = new Headers({ 'x-bulwark-reload-probe': '1' });
      await expect(worker.request({ url: `${ORIGIN}/settings`, mode: 'cors', headers: probe })).rejects.toThrow('Failed to fetch');
    });

    it('keeps pop-out pages, and starts a message it never saw from the page kept for it', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, true);
      let online = true;
      const fetchMock = vi.fn(async (url: string) => {
        if (!online) throw new TypeError('Failed to fetch');
        return sameOrigin(`<html>${new URL(typeof url === 'string' ? url : (url as Request).url).pathname}</html>`);
      });
      const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: fetchMock as never });
      await settle();
      for (const path of ['/popout/compose', '/popout/message/_', '/']) {
        const page = await worker.request({ url: `${ORIGIN}${path}`, mode: 'navigate' });
        expect(page, path).not.toBeNull();
      }
      await settle();

      online = false;
      const message = await worker.request({ url: `${ORIGIN}/popout/message/never-seen`, mode: 'navigate' });
      expect(await message!.text()).toBe('<html>/popout/message/_</html>');
      const compose = await worker.request({ url: `${ORIGIN}/popout/compose?handoff=x`, mode: 'navigate' });
      expect(await compose!.text()).toBe('<html>/popout/compose</html>');
    });

    it('never puts the whole app into a pop-out\'s window', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, true);
      let online = true;
      const fetchMock = vi.fn(async () => {
        if (!online) throw new TypeError('Failed to fetch');
        return sameOrigin('<html>the whole app</html>');
      });
      const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: fetchMock });
      await settle();
      await worker.request({ url: `${ORIGIN}/`, mode: 'navigate' });
      await settle();
      online = false;
      await expect(worker.request({ url: `${ORIGIN}/popout/compose`, mode: 'navigate' })).rejects.toThrow('Failed to fetch');
    });

    it('serves a chunk of an older build from that build\'s cache, and keeps new ones per build', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, true);
      const old = await caches.open('bulwark-shell-a');
      await old.put(`${ORIGIN}/_next/static/chunks/old.js`, sameOrigin('old chunk', 'text/javascript'));
      const fetchMock = vi.fn(async () => sameOrigin('new chunk', 'text/javascript'));
      const worker = loadWorker({ buildId: 'b', caches, clients: [], fetch: fetchMock });
      await settle();
      const hit = await worker.request({ url: `${ORIGIN}/_next/static/chunks/old.js` });
      expect(await hit!.text()).toBe('old chunk');
      expect(fetchMock).not.toHaveBeenCalled();

      await worker.request({ url: `${ORIGIN}/_next/static/chunks/new.js` });
      await settle();
      const own = await caches.open('bulwark-shell-b');
      expect(await own.match(`${ORIGIN}/_next/static/chunks/new.js`)).toBeDefined();
      expect(await old.match(`${ORIGIN}/_next/static/chunks/new.js`)).toBeUndefined();
    });

    it('never answers the API, the admin pages or other origins', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, true);
      const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: vi.fn(async () => sameOrigin('x')) });
      await settle();
      expect(await worker.request({ url: `${ORIGIN}/api/admin/policy` })).toBeNull();
      expect(await worker.request({ url: `${ORIGIN}/admin/login`, mode: 'navigate' })).toBeNull();
      expect(await worker.request({ url: 'https://stalwart.example.com/jmap' })).toBeNull();
      expect(await worker.request({ url: `${ORIGIN}/mail`, method: 'POST', mode: 'navigate' })).toBeNull();
    });

    // Asked for exactly the address a request waits for, Chromium reads the file
    // ahead and now and then drops it halfway: the page never started.
    it.each([
      ['a script', '/_next/static/chunks/app.js', undefined, 'bulwark-shell-a'],
      ['a style sheet', '/_next/static/css/app.css', undefined, 'bulwark-shell-a'],
      ['the store\'s worker', '/store-worker.js', undefined, 'bulwark-shell-a'],
      ['a page without a network', '/mail', 'navigate', 'bulwark-shell-a'],
      ['the config without a network', '/api/config', undefined, 'bulwark-shell-a'],
      ['code a page asked to keep', '/_next/static/chunks/seal.js', undefined, 'bulwark-kept-code-a'],
    ])('never asks a cache for %s by the address of the request', async (_what, path, mode, cache) => {
      const caches = new FakeCaches();
      await shellOn(caches, !cache.includes('kept-code'));
      await (await caches.open(cache)).put(`${ORIGIN}${path}`, sameOrigin('kept', 'text/plain'));
      // The page's own cache is looked into first, another build's after it.
      await (await caches.open('bulwark-shell-b')).put(`${ORIGIN}${path}`, sameOrigin('of another build', 'text/plain'));
      const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: vi.fn(async () => { throw new TypeError('Failed to fetch'); }) });
      await settle();
      const answer = await worker.request({ url: `${ORIGIN}${path}`, ...(mode ? { mode } : {}) });
      expect(await answer!.text()).toBe('kept');
      expect(caches.asked.some((url) => url.startsWith(`${ORIGIN}${path}#`))).toBe(true);
      expect(caches.asked).not.toContain(`${ORIGIN}${path}`);
    });

    it('nor another build\'s cache, for a page only that one has', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, true);
      await (await caches.open('bulwark-shell-b')).put(`${ORIGIN}/mail`, sameOrigin('of another build'));
      const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: vi.fn(async () => { throw new TypeError('Failed to fetch'); }) });
      await settle();
      const answer = await worker.request({ url: `${ORIGIN}/mail`, mode: 'navigate' });
      expect(await answer!.text()).toBe('of another build');
      expect(caches.asked).not.toContain(`${ORIGIN}/mail`);
    });

    it('waits for the old build\'s tabs before taking over', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, true);
      const worker = loadWorker({ buildId: 'b', caches, clients: [{ id: 'tab-1' }] });
      const before = worker.skipped();
      await worker.dispatch('install');
      expect(worker.skipped()).toBe(before);
      // Without offline mode it takes over at once, as before.
      const plain = new FakeCaches();
      const other = loadWorker({ buildId: 'b', caches: plain, clients: [{ id: 'tab-1' }] });
      await other.dispatch('install');
      expect(other.skipped()).toBe(1);
    });

    it('precaches the shell a tab names, and drops every shell when turned off', async () => {
      const caches = new FakeCaches();
      const fetchMock = vi.fn(async (url: unknown) => sameOrigin(`file ${String(url)}`, 'text/javascript'));
      const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: fetchMock });
      await worker.dispatch('message', { data: { type: 'offline-shell', on: true, urls: ['/_next/static/chunks/a.js', '/mail', 'https://evil.example/x.js'] } });
      const shell = await caches.open('bulwark-shell-a');
      await vi.waitFor(async () => {
        expect(await shell.match(`${ORIGIN}/_next/static/chunks/a.js`)).toBeDefined();
        expect(await shell.match(`${ORIGIN}/mail`)).toBeDefined();
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);

      await worker.dispatch('message', { data: { type: 'offline-shell', on: false } });
      expect((await caches.keys()).filter((k) => k.startsWith('bulwark-shell-'))).toEqual([]);
      expect(await worker.request({ url: `${ORIGIN}/mail`, mode: 'navigate' })).toBeNull();
    });

    it('keeps a page the server redirects to its locale, and starts there offline (#1626)', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, true);
      let online = true;
      // A build with NEXT_PUBLIC_LOCALE_PREFIX=always: /, /mail answer from /en, /en/mail.
      const fetchMock = vi.fn(async (input: unknown) => {
        if (!online) throw new TypeError('Failed to fetch');
        const asked = new URL(String(input));
        const final = asked.pathname.startsWith('/en') || asked.pathname.startsWith('/_next') ? asked : new URL(`/en${asked.pathname === '/' ? '' : asked.pathname}`, ORIGIN);
        const res = sameOrigin(`<html>${final.pathname}</html>`);
        Object.defineProperty(res, 'redirected', { value: final.href !== asked.href });
        Object.defineProperty(res, 'url', { value: final.href });
        return res;
      });
      const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: fetchMock as never });
      await worker.dispatch('message', { data: { type: 'offline-shell', on: true, urls: ['/', '/mail'], buildId: 'a' } });
      const shell = await caches.open('bulwark-shell-a');
      await vi.waitFor(async () => expect(await shell.match(`${ORIGIN}/en/mail`)).toBeDefined());

      online = false;
      const start = await worker.request({ url: `${ORIGIN}/`, mode: 'navigate' });
      expect(start?.status).toBe(302);
      expect(start?.headers.get('location')).toBe(`${ORIGIN}/en`);
      const landed = await worker.request({ url: `${ORIGIN}/en`, mode: 'navigate' });
      expect(await landed!.text()).toBe('<html>/en</html>');
      // A redirected response can't answer a navigation: the browser fails it.
      expect(landed!.redirected).toBe(false);
      expect(landed!.headers.get('content-type')).toBe('text/html');
      const mail = await worker.request({ url: `${ORIGIN}/mail`, mode: 'navigate' });
      expect(mail?.headers.get('location')).toBe(`${ORIGIN}/en/mail`);
      expect(await (await worker.request({ url: `${ORIGIN}/en/mail`, mode: 'navigate' }))!.text()).toBe('<html>/en/mail</html>');
    });

    it('answers the encoded chunk address the page loads from the bracketed one it precached (#1626)', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, true);
      let online = true;
      const fetchMock = vi.fn(async (url: unknown) => {
        if (!online) throw new TypeError('Failed to fetch');
        return sameOrigin(`file ${decodeURIComponent(new URL(String(url)).pathname)}`, 'text/javascript');
      });
      const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: fetchMock });
      await settle();
      // As the build's file list names them: the folders as they are on disk.
      const listed = [
        '/_next/static/chunks/app/(main)/[locale]/layout-1.js',
        '/_next/static/chunks/app/(main)/[locale]/mail/[[...segments]]/page-2.js',
      ];
      await worker.dispatch('message', { data: { type: 'offline-shell', on: true, urls: listed, buildId: 'a' } });
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      await settle();

      online = false;
      // As the page asks for them: every segment through encodeURIComponent.
      const asked = [
        '/_next/static/chunks/app/(main)/%5Blocale%5D/layout-1.js',
        '/_next/static/chunks/app/(main)/%5Blocale%5D/mail/%5B%5B...segments%5D%5D/page-2.js',
        // Also when a client encodes the parentheses or leaves the brackets.
        '/_next/static/chunks/app/%28main%29/%5Blocale%5D/layout-1.js',
        '/_next/static/chunks/app/(main)/[locale]/layout-1.js',
      ];
      for (const url of asked) {
        const answer = await worker.request({ url: `${ORIGIN}${url}` });
        expect(await answer!.text()).toBe(`file ${decodeURIComponent(url)}`);
      }
    });

    it('keeps nothing for a page that redirects out of the app', async () => {
      const caches = new FakeCaches();
      const fetchMock = vi.fn(async () => {
        const res = sameOrigin('<html>login</html>');
        Object.defineProperty(res, 'redirected', { value: true });
        Object.defineProperty(res, 'url', { value: `${ORIGIN}/admin/login` });
        return res;
      });
      const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: fetchMock });
      await worker.dispatch('message', { data: { type: 'offline-shell', on: true, urls: ['/mail'], buildId: 'a' } });
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      await settle();
      const shell = await caches.open('bulwark-shell-a');
      expect(await shell.keys()).toEqual([]);
    });

    it('keeps the store\'s worker and database engine, so the store starts offline', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, true);
      let online = true;
      const fetchMock = vi.fn(async (url: unknown) => {
        if (!online) throw new TypeError('Failed to fetch');
        return sameOrigin(`file ${String(url)}`, 'text/javascript');
      });
      const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: fetchMock });
      await settle();
      const urls = ['/store-worker.js?v=a', '/sqlite3mc/1.2/sqlite3.mjs', '/sqlite3mc/1.2/sqlite3.wasm'];
      await worker.dispatch('message', { data: { type: 'offline-shell', on: true, urls, buildId: 'a' } });
      const shell = await caches.open('bulwark-shell-a');
      await vi.waitFor(async () => {
        for (const url of urls) expect(await shell.match(`${ORIGIN}${url}`)).toBeDefined();
      });
      online = false;
      for (const url of urls) {
        const answer = await worker.request({ url: `${ORIGIN}${url}` });
        expect(await answer!.text()).toContain(url);
      }
      // Only those: another root file still goes to the network.
      expect(await worker.request({ url: `${ORIGIN}/other.js` })).toBeNull();
    });

    it('keeps a newer tab’s shell in that tab’s build cache, not its own', async () => {
      const caches = new FakeCaches();
      const fetchMock = vi.fn(async () => sameOrigin('x', 'text/javascript'));
      const worker = loadWorker({ buildId: 'old', caches, clients: [], fetch: fetchMock });
      await worker.dispatch('message', { data: { type: 'offline-shell', on: true, urls: ['/_next/static/chunks/n.js'], buildId: 'new' } });
      await vi.waitFor(async () => expect(await caches.has('bulwark-shell-new')).toBe(true));
      expect(await caches.has('bulwark-shell-old')).toBe(false);
    });

    it('doesn’t hold the message open while it fetches the shell, so a new build’s worker can take over', async () => {
      const caches = new FakeCaches();
      // The network never answers.
      const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: () => new Promise<Response>(() => {}) });
      let settled = false;
      const done = worker.dispatch('message', { data: { type: 'offline-shell', on: true, urls: ['/_next/static/chunks/a.js'] } }).then(() => { settled = true; });
      await new Promise((r) => setTimeout(r, 50));
      expect(settled).toBe(true);
      await done;
      // The switch was kept all the same.
      const state = await caches.open('bulwark-sw-state-v1');
      expect(await (await state.match('/__bulwark/offline-shell'))?.json()).toEqual({ on: true });
    });

    it('tells the tab once the shell is kept, so turning offline mode on can wait for it', async () => {
      const caches = new FakeCaches();
      let release: () => void = () => {};
      const fetched = new Promise<void>((resolve) => { release = resolve; });
      const worker = loadWorker({ buildId: 'a', caches, clients: [], fetch: async () => { await fetched; return sameOrigin('x', 'text/javascript'); } });
      const replies: unknown[] = [];
      const port = { postMessage: (m: unknown) => replies.push(m) };
      await worker.dispatch('message', { data: { type: 'offline-shell', on: true, urls: ['/_next/static/chunks/a.js'], buildId: 'a' }, ports: [port] });
      await settle();
      expect(replies).toEqual([]);
      release();
      await new Promise((r) => setTimeout(r, 20));
      expect(replies).toEqual([{ type: 'offline-shell-kept' }]);
      expect(await (await caches.open('bulwark-shell-a')).match(`${ORIGIN}/_next/static/chunks/a.js`)).toBeTruthy();
    });
  });
});

describe('the caches of each build', () => {
  // The service worker names its caches after the build it came with (#523)
  // and deletes a build's cache once no open tab runs that build.
  describe('service worker caches per build', () => {
    it('keeps the caches of builds an open tab runs and deletes the rest', async () => {
      const caches = new FakeCaches();
      for (const name of ['bulwark-shell-a', 'bulwark-shell-b', 'bulwark-shell-c', 'bulwark-push-state-v1']) await caches.open(name);
      const clients = [{ id: 'tab-1' }, { id: 'tab-2' }];
      const worker = loadWorker({ buildId: 'c', caches, clients });
      // tab-1 still runs build a; tab-2 already runs c.
      await worker.dispatch('message', { data: { type: 'client-build', buildId: 'a' }, source: { id: 'tab-1' } });
      await worker.dispatch('message', { data: { type: 'client-build', buildId: 'c' }, source: { id: 'tab-2' } });
      expect((await caches.keys()).sort()).toEqual(['bulwark-push-state-v1', 'bulwark-shell-a', 'bulwark-shell-c', 'bulwark-sw-state-v1']);

      // tab-1 reloads into build c: build a's files can go.
      await worker.dispatch('message', { data: { type: 'client-build', buildId: 'c' }, source: { id: 'tab-1' } });
      expect(await caches.has('bulwark-shell-a')).toBe(false);
      expect(await caches.has('bulwark-shell-c')).toBe(true);
      // Push state isn't a build's cache.
      expect(await caches.has('bulwark-push-state-v1')).toBe(true);
    });

    it('a new build activated after a deploy keeps the old build while its tab is open', async () => {
      const caches = new FakeCaches();
      const clients = [{ id: 'tab-1' }];
      const old = loadWorker({ buildId: 'a', caches, clients });
      await caches.open('bulwark-shell-a');
      await old.dispatch('message', { data: { type: 'client-build', buildId: 'a' }, source: { id: 'tab-1' } });

      const next = loadWorker({ buildId: 'b', caches, clients });
      await next.dispatch('activate');
      expect(await caches.has('bulwark-shell-a')).toBe(true);

      // The tab is closed: the next activation removes build a's files.
      clients.length = 0;
      await next.dispatch('activate');
      expect(await caches.has('bulwark-shell-a')).toBe(false);
    });

    it.each(['/de/mail', '/mail/folder/v1.2', '/tasks', '/en/login', '/admin/users'])("keeps every build's files while a page of the app still loads and hasn't said which one it runs: %s", async (path) => {
      const caches = new FakeCaches();
      await caches.open('bulwark-shell-a');
      const clients = [{ id: 'loading', url: `https://mail.example.com${path}` }, ...['/api/files/1', '/manual.pdf'].map((other) => ({ id: other, url: `https://mail.example.com${other}` }))];
      const next = loadWorker({ buildId: 'b', caches, clients });
      await next.dispatch('activate');
      expect(await caches.has('bulwark-shell-a')).toBe(true);
      // It runs the new build: nobody needs the old one's files. A window that is no page of the app never says.
      await next.dispatch('message', { data: { type: 'client-build', buildId: 'b' }, source: { id: 'loading' } });
      expect(await caches.has('bulwark-shell-a')).toBe(false);
    });

    it('hears two tabs that say their build at the same moment', async () => {
      const caches = new FakeCaches();
      for (const name of ['bulwark-shell-a', 'bulwark-shell-b', 'bulwark-shell-old']) await caches.open(name);
      const clients = ['tab-1', 'tab-2'].map((id) => ({ id, url: 'https://mail.example.com/mail' }));
      const worker = loadWorker({ buildId: 'c', caches, clients });
      await Promise.all([['tab-1', 'a'], ['tab-2', 'b']].map(([id, buildId]) => worker.dispatch('message', { data: { type: 'client-build', buildId }, source: { id } })));
      expect((await caches.keys()).filter((name) => name.startsWith('bulwark-shell-')).sort()).toEqual(['bulwark-shell-a', 'bulwark-shell-b']);
    });

    it('takes over when the tab asks for it', async () => {
      const worker = loadWorker({ buildId: 'b', caches: new FakeCaches(), clients: [] });
      const before = worker.skipped();
      await worker.dispatch('message', { data: { type: 'skip-waiting' } });
      expect(worker.skipped()).toBe(before + 1);
    });

    it("the old build's worker doesn't bring back its cache after the new build deleted it", async () => {
      const caches = new FakeCaches();
      const state = await caches.open('bulwark-sw-state-v1');
      await state.put('/__bulwark/offline-shell', new Response(JSON.stringify({ on: true })));
      let online = true;
      // The server runs build b now and says so on every answer.
      const fetchFromB = async () => {
        if (!online) throw new TypeError('Failed to fetch');
        const res = new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json', 'X-Bulwark-Build': 'b' } });
        Object.defineProperty(res, 'type', { value: 'basic' });
        return res;
      };
      const old = loadWorker({ buildId: 'a', caches, clients: [], fetch: fetchFromB });
      await settle();
      // Build b's worker took over and deleted build a's files, while the
      // reloaded tab's first requests still went through build a's worker.
      expect(await caches.has('bulwark-shell-a')).toBe(false);
      await old.request({ url: 'https://mail.example.com/api/config' });
      await settle();
      expect(await caches.has('bulwark-shell-a')).toBe(false);
      expect(await caches.has('bulwark-shell-b')).toBe(true);

      online = false;
      await old.request({ url: 'https://mail.example.com/mail', mode: 'navigate' }).catch(() => null);
      await settle();
      expect(await caches.has('bulwark-shell-a')).toBe(false);
    });
  });
});

describe('code a page asks the worker to keep', () => {
  // Chunks a page asks the service worker to keep (app lock's sealing code,
  // lib/app-lock/sealing-code.ts): kept per build with offline mode off too,
  // answered from the cache first, so a page that starts offline still has them.

  const CHUNK = `${ORIGIN}/_next/static/chunks/6845.cef3e7f8849d042c.js`;
  const NOBLE = `${ORIGIN}/_next/static/chunks/0a1b2c3d4e5f6789.js`;

  const keep = (urls: string[], buildId = 'a', source: { id: string } = { id: 'tab-1' }) => ({ data: { type: 'keep-code', buildId, urls }, source });

  describe('kept code', () => {
    it('is fetched once when a page names it, and answered from the cache while offline, with offline mode off', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, false);
      let online = true;
      const fetchMock = vi.fn(async () => {
        if (!online) throw new TypeError('offline');
        return sameOrigin('sealing code', 'text/javascript');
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
      await shellOn(caches, false);
      const first = loadWorker({ buildId: 'a', caches, clients: [{ id: 'tab-1' }], fetch: vi.fn(async () => sameOrigin('sealing code', 'text/javascript')) });
      await first.dispatch('message', keep([CHUNK]));
      const second = loadWorker({ buildId: 'a', caches, clients: [], fetch: vi.fn(async () => { throw new TypeError('offline'); }) });
      // No settle: the request comes while the worker still reads its caches.
      expect(await (await second.request({ url: CHUNK }))?.text()).toBe('sealing code');
    });

    it('a worker that started before another one kept the code takes it from the cache when named again, without the network', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, false);
      // The next build's worker reads the caches first; the one before keeps the code after.
      const next = loadWorker({ buildId: 'b', caches, clients: [{ id: 'tab-1' }], fetch: vi.fn(async () => { throw new TypeError('offline'); }) });
      await settle();
      const before = loadWorker({ buildId: 'a', caches, clients: [{ id: 'tab-1' }], fetch: vi.fn(async () => sameOrigin('sealing code', 'text/javascript')) });
      await before.dispatch('message', keep([CHUNK], 'b'));
      expect(await next.request({ url: CHUNK })).toBeNull();
      // The page names it again once the next worker controls it.
      await next.dispatch('message', keep([CHUNK], 'b'));
      expect(await (await next.request({ url: CHUNK }))?.text()).toBe('sealing code');
    });

    it('keeps only JavaScript that came straight from this origin\'s static files', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, false);
      const answers: Record<string, Response> = {
        [CHUNK]: sameOrigin('<html>proxy error</html>', 'text/html'),
        [NOBLE]: sameOrigin('moved', 'text/javascript', { redirected: true }),
      };
      const worker = loadWorker({ buildId: 'a', caches, clients: [{ id: 'tab-1' }], fetch: vi.fn(async (url: unknown) => answers[String(url)]) });
      await worker.dispatch('message', keep([CHUNK, NOBLE]));
      expect((await (await caches.open('bulwark-kept-code-a')).keys())).toEqual([]);
      expect(await worker.request({ url: CHUNK })).toBeNull();
    });

    it('keeps at most 64 chunks of what one page names, the first ones (the page names the sealing code first)', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, false);
      const urls = Array.from({ length: 80 }, (_, i) => `${ORIGIN}/_next/static/chunks/${String(i).padStart(4, '0')}.js`);
      const worker = loadWorker({ buildId: 'a', caches, clients: [{ id: 'tab-1' }], fetch: vi.fn(async () => sameOrigin('x', 'text/javascript')) });
      await worker.dispatch('message', keep(urls));
      const kept = (await (await caches.open('bulwark-kept-code-a')).keys()).map((r) => r.url);
      expect(kept).toEqual(urls.slice(0, 64));
    });

    it('is kept per build: a new build\'s worker drops an older build\'s once no tab runs it', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, false);
      const fetch = vi.fn(async () => sameOrigin('code', 'text/javascript'));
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
      await shellOn(caches, false);
      const worker = loadWorker({ buildId: 'a', caches, clients: [{ id: 'tab-1' }], fetch: vi.fn(async () => sameOrigin('code', 'text/javascript')) });
      await worker.dispatch('message', keep([CHUNK], '../../evil'));
      expect([...caches.stores.keys()].filter((name) => name.startsWith('bulwark-kept-code-'))).toEqual(['bulwark-kept-code-a']);
    });
  });

  describe('the offline static cache', () => {
    it('doesn\'t keep a page or a redirect answered for a static file', async () => {
      const caches = new FakeCaches();
      await shellOn(caches, true);
      const answers: Record<string, Response> = {
        [CHUNK]: sameOrigin('<html>proxy error</html>', 'text/html; charset=utf-8'),
        [NOBLE]: sameOrigin('moved', 'text/javascript', { redirected: true }),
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
});
