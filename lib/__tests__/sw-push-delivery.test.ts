import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeCaches, loadWorker as loadPlainWorker } from './sw-harness';

// public/sw.js is served raw, never bundled, so it cannot be imported. Each
// part runs it in a VM with a minimal ServiceWorkerGlobalScope of its own and
// drives its push and notification listeners.
const SW_SOURCE = readFileSync(join(process.cwd(), 'public', 'sw.js'), 'utf8');

/** The notifications the worker at `location` shows for a push about one message, given the server's preview of it. */
async function shownFor(preview: Record<string, unknown>, location?: string) {
  const { dispatch, shown } = loadPlainWorker({ buildId: 'a', caches: new FakeCaches(), clients: [], location, fetch: async () => Response.json(preview) });
  await dispatch('push', { data: { json: () => ({ kind: 'jmap-email-push', accountId: 'a', emailIds: ['e1'] }) } });
  return shown;
}

describe('one push, several messages and several accounts', () => {
  // What one new message, several at once and several accounts turn into on screen.

  type Preview = Record<string, unknown> | null;
  type Shown = { title: string; body?: unknown; data?: Record<string, unknown>; tag: string; options: Record<string, unknown>; close: () => void };

  function loadWorker(preview: (url: URL) => Preview, extra: { clients?: unknown[]; globals?: Record<string, unknown>; prefs?: unknown; quiet?: Record<string, boolean>; openWindow?: (url: string) => Promise<unknown>; registration?: Record<string, unknown> } = {}) {
    const listeners = new Map<string, (event: unknown) => void>();
    const shade = new Map<string, Shown>();
    const previews: URL[] = [];
    const cacheStore = new Map<string, string>();
    cacheStore.set('https://mail.example.com/__push-state/relay-registrations', JSON.stringify({
      entries: {
        me: { relay: 'https://relay.example', subscriptionId: 'd-me', accountLabel: 'me@example.org', perLogin: true },
      },
    }));
    if (extra.prefs) cacheStore.set('https://mail.example.com/__push-state/prefs', JSON.stringify(extra.prefs));
    if (extra.quiet) cacheStore.set('https://mail.example.com/__push-state/quiet-logins', JSON.stringify(extra.quiet));
    const self = {
      location: { href: 'https://mail.example.com/sw.js', origin: 'https://mail.example.com' },
      addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
      skipWaiting: () => {},
      clients: { claim: () => {}, matchAll: async () => extra.clients ?? [], openWindow: extra.openWindow },
      registration: {
        showNotification: async (title: string, options: Record<string, unknown>) => {
          const tag = String(options.tag ?? '');
          shade.set(tag, { title, body: options.body, data: options.data as Record<string, unknown>, tag, options, close: () => shade.delete(tag) });
        },
        getNotifications: async (filter?: { tag?: string }) => [...shade.values()].filter((n) => !filter?.tag || n.tag === filter.tag),
        ...extra.registration,
      },
    };
    const caches = {
      open: async () => ({
        match: async (key: string) => {
          const value = cacheStore.get(key);
          return value === undefined ? undefined : { json: async () => JSON.parse(value) };
        },
        put: async (key: string, res: { text: () => Promise<string> }) => { cacheStore.set(key, await res.text()); },
      }),
    };
    const fetchMock = vi.fn(async (input: string) => {
      const url = new URL(input, 'https://mail.example.com');
      previews.push(url);
      const body = preview(url);
      return body ? { ok: true, json: async () => body } : { ok: false, status: 401, json: async () => ({}) };
    });
    const context = vm.createContext({ self, caches, fetch: fetchMock, URL, URLSearchParams, Response, Date, console, AbortController, setTimeout, clearTimeout, ...extra.globals });
    vm.runInContext(SW_SOURCE, context);
    async function dispatch(type: string, event: Record<string, unknown>) {
      const waits: Promise<unknown>[] = [];
      listeners.get(type)?.({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) });
      await Promise.all(waits);
    }
    const push = (payload: unknown) => dispatch('push', { data: { json: () => payload } });
    return { push, dispatch, shade, previews };
  }

  const mail = (id: string, subject = 'Hello') => ({ id, threadId: `t-${id}`, from: [{ name: 'Alice' }], subject, preview: '' });
  const delivery = (accountId: string, ...emailIds: string[]) => ({ kind: 'jmap-email-push', accountLabel: 'me@example.org', accountId, emailIds });

  afterEach(() => vi.useRealTimers());

  describe('a state-change push naming several accounts', () => {
    const stateChange = (changed: Record<string, Record<string, string>>, accountId = Object.keys(changed)[0]) => ({
      kind: 'jmap-state-change', accountLabel: 'me@example.org', accountId, emailIds: [], changed,
    });

    it('notifies for each account with new mail', async () => {
      const { push, shade, previews } = loadWorker((url) => ({ unreadTotal: 1, slot: 0, email: mail(`m-${url.searchParams.get('accountId')}`) }));
      await push(stateChange({ me: { EmailDelivery: 's1', Email: 's1' }, team: { EmailDelivery: 's2' } }));
      expect(previews.map((url) => url.searchParams.get('accountId'))).toEqual(['me', 'team']);
      expect([...shade.keys()].sort()).toEqual([
        `bulwark-mail:${encodeURIComponent('me@example.org')}:me`,
        `bulwark-mail:${encodeURIComponent('me@example.org')}:team`,
      ]);
      expect(shade.get(`bulwark-mail:${encodeURIComponent('me@example.org')}:team`)?.data).toMatchObject({ accountId: 'team', emailId: 'm-team' });
    });

    it('leaves out an account that only changed some other way', async () => {
      const { push, previews } = loadWorker(() => ({ unreadTotal: 1, slot: 0, email: mail('e1') }));
      await push(stateChange({ quiet: { Mailbox: 's1' }, me: { EmailDelivery: 's2' } }));
      expect(previews.map((url) => url.searchParams.get('accountId'))).toEqual(['me']);
    });

    it('answers a ping without new mail in it quietly, without looking anything up', async () => {
      const shown: Array<{ title: string; options: Record<string, unknown> }> = [];
      const { push, previews } = loadWorker(() => ({ unreadTotal: 1, slot: 0, email: mail('e1') }), {
        registration: {
          showNotification: async (title: string, options: Record<string, unknown>) => { shown.push({ title, options }); },
        },
      });
      await push(stateChange({ me: { Mailbox: 's1', Email: 's1', Thread: 's1' } }));
      expect(previews).toEqual([]);
      // Every push still ends in a notification, or Safari drops the subscription.
      expect(shown).toHaveLength(1);
      expect(shown[0].options).toMatchObject({ silent: true, renotify: false });
    });

    it('does not ring a generic "New mail" for a ping without new mail when the preview would fail (#1650)', async () => {
      const shown: Array<{ title: string; options: Record<string, unknown> }> = [];
      const { push } = loadWorker(() => { throw new Error('preview down'); }, {
        registration: {
          showNotification: async (title: string, options: Record<string, unknown>) => { shown.push({ title, options }); },
        },
      });
      await push(stateChange({ me: { Email: 's1', Mailbox: 's1' } }));
      expect(shown.length).toBeGreaterThan(0);
      for (const n of shown) expect(n.options).toMatchObject({ silent: true });
    });
  });

  describe('what a notification counts', () => {
    const ME_TAG = `bulwark-mail:${encodeURIComponent('me@example.org')}:a`;

    it('opens the one new message, however much older mail is unread', async () => {
      const { push, shade } = loadWorker(() => ({ unreadTotal: 40, slot: 0, login: 'fp', email: mail('e1') }));
      await push(delivery('a', 'e1'));
      const shown = shade.get(ME_TAG)!;
      expect(shown.body).toBe('Hello');
      expect(shown.data).toMatchObject({ kind: 'email', emailId: 'e1', accountId: 'a', slot: 0, login: 'fp' });
    });

    it('counts the messages it announced, not the unread mail, and opens the inbox for a group', async () => {
      const { push, shade } = loadWorker((url) => ({ unreadTotal: 40, slot: 0, email: mail(String(url.searchParams.get('emailId')), `About ${url.searchParams.get('emailId')}`) }));
      await push(delivery('a', 'e1'));
      await push(delivery('a', 'e2'));
      let shown = shade.get(ME_TAG)!;
      expect(shown.body).toBe('About e2\n+1 more message');
      expect(shown.data).toMatchObject({ kind: 'mail-list', accountId: 'a', slot: 0 });
      await push(delivery('a', 'e3', 'e4'));
      shown = shade.get(ME_TAG)!;
      expect(shown.body).toBe('About e4\n+3 more messages');
    });

    it('starts over once the notification was dismissed', async () => {
      const { push, shade } = loadWorker((url) => ({ unreadTotal: 2, slot: 0, email: mail(String(url.searchParams.get('emailId'))) }));
      await push(delivery('a', 'e1'));
      shade.get(ME_TAG)!.close();
      await push(delivery('a', 'e2'));
      expect(shade.get(ME_TAG)!.data).toMatchObject({ kind: 'email', emailId: 'e2' });
    });

    it('does not count a redelivered message twice', async () => {
      const { push, shade } = loadWorker((url) => ({ unreadTotal: 2, slot: 0, email: mail(String(url.searchParams.get('emailId'))) }));
      await push(delivery('a', 'e1'));
      await push(delivery('a', 'e1'));
      expect(shade.get(ME_TAG)!.data).toMatchObject({ kind: 'email', emailId: 'e1' });
      expect(shade.get(ME_TAG)!.options).toMatchObject({ silent: true });
    });

    it('counts on the state-change path too', async () => {
      let id = 'e1';
      const { push, shade } = loadWorker(() => ({ unreadTotal: 5, slot: 0, email: mail(id) }));
      await push({ kind: 'jmap-state-change', accountId: 'a', changed: { a: { EmailDelivery: 's' } } });
      expect(shade.get('bulwark-mail:a')!.data).toMatchObject({ kind: 'email', emailId: 'e1' });
      id = 'e2';
      await push({ kind: 'jmap-state-change', accountId: 'a', changed: { a: { EmailDelivery: 's2' } } });
      expect(shade.get('bulwark-mail:a')!.body).toBe('Hello\n+1 more message');
    });

    it('says how many new messages without naming any when details are hidden', async () => {
      const { push, shade } = loadWorker((url) => ({ unreadTotal: 9, slot: 0, redacted: true, email: { id: url.searchParams.get('emailId'), threadId: 't' } }));
      await push(delivery('a', 'e1'));
      expect(shade.get(ME_TAG)!.body).toBe('You have new mail');
      expect(shade.get(ME_TAG)!.data).toMatchObject({ kind: 'email', emailId: 'e1' });
      await push(delivery('a', 'e2'));
      expect(shade.get(ME_TAG)!.title).toBe('New mail (me@example.org)');
      expect(shade.get(ME_TAG)!.body).toBe('2 new messages');
    });
  });

  describe('with notifications off or do not disturb on', () => {
    const quiet = { 'me@example.org': true };

    it('announces nothing for that login: shows and removes at once, without asking for the message', async () => {
      const { push, shade, previews } = loadWorker(() => ({ unreadTotal: 1, slot: 0, email: mail('e1', 'Secret subject') }), { quiet });
      await push(delivery('a', 'e1'));
      expect(shade.size).toBe(0);
      expect(previews).toHaveLength(0);
    });

    it('still announces mail for another login', async () => {
      const { push, shade } = loadWorker(() => ({ unreadTotal: 1, slot: 0, email: mail('e1') }), { quiet: { 'someone-else@example.org': true } });
      await push(delivery('a', 'e1'));
      expect(shade.size).toBe(1);
    });

    it('shows for a push without a label, or with nothing stored', async () => {
      const { push, shade } = loadWorker(() => ({ unreadTotal: 1, slot: 0, email: mail('e1') }), { quiet });
      await push({ kind: 'jmap-email-push', accountId: 'a', emailIds: ['e1'] });
      expect(shade.size).toBe(1);
    });
  });

  describe('which login a push is for', () => {
    it('names the login in the preview request', async () => {
      const { push, previews } = loadWorker(() => ({ unreadTotal: 1, slot: 0, email: mail('e1') }));
      await push(delivery('a', 'e1'));
      expect(previews[0].searchParams.get('login')).toBe('me@example.org');
    });

    it('leaves it out when the push has no label', async () => {
      const { push, previews } = loadWorker(() => ({ unreadTotal: 1, slot: 0, email: mail('e1') }));
      await push({ kind: 'jmap-email-push', accountId: 'a', emailIds: ['e1'] });
      expect(previews[0].searchParams.has('login')).toBe(false);
    });
  });

  describe('when building the notification goes wrong', () => {
    it('still shows one', async () => {
      const { push, shade } = loadWorker(() => ({ unreadTotal: 1, slot: 0, login: 'fp', email: mail('e1') }), {
        globals: { Notification: { get maxActions() { throw new Error('no such thing'); } } },
      });
      await push(delivery('a', 'e1'));
      expect(shade.size).toBe(1);
    });

    it('shows one for a push that is no JSON at all', async () => {
      const { dispatch, shade } = loadWorker(() => null);
      await dispatch('push', { data: { json: () => { throw new SyntaxError('not JSON'); } } });
      expect(shade.size).toBe(1);
    });

    it('shows one for a push without any data', async () => {
      const { dispatch, shade } = loadWorker(() => null);
      await dispatch('push', {});
      expect(shade.size).toBe(1);
    });
  });

  describe('which window a click uses', () => {
    const win = (id: string, url: string, extra: Record<string, unknown> = {}) => {
      const client = {
        id, url: `https://mail.example.com${url}`, frameType: 'top-level', visibilityState: 'hidden', focused: false,
        postMessage: vi.fn(),
        focus: vi.fn(async () => client),
        navigate: vi.fn(async () => client),
        ...extra,
      };
      return client;
    };
    const clickOn = (w: ReturnType<typeof loadWorker>) => w.dispatch('notificationclick', {
      notification: { tag: 'bulwark-mail:a', close() {}, data: { kind: 'email', emailId: 'e1', accountId: 'a', slot: 0 } },
    });

    it('leaves a pop-out and a frame alone and takes the app window', async () => {
      const popout = win('p', '/popout/message/x');
      const frame = win('f', '/mail/folder/inbox', { frameType: 'nested' });
      const main = win('m', '/mail/folder/inbox');
      const w = loadWorker(() => null, { clients: [popout, frame, main] });
      await clickOn(w);
      expect(popout.navigate).not.toHaveBeenCalled();
      expect(frame.navigate).not.toHaveBeenCalled();
      expect(main.navigate).toHaveBeenCalledWith('/mail/message/e1?slot=0&owner=a');
    });

    it('takes the window in front when there are several', async () => {
      const back = win('b', '/mail/folder/inbox');
      const front = win('f', '/mail/folder/inbox', { focused: true, visibilityState: 'visible' });
      const w = loadWorker(() => null, { clients: [back, front] });
      await clickOn(w);
      expect(front.navigate).toHaveBeenCalled();
      expect(back.navigate).not.toHaveBeenCalled();
    });

    it('opens a new window when only a pop-out is open', async () => {
      const popout = win('p', '/popout/compose');
      const openWindow = vi.fn(async () => null);
      const w = loadWorker(() => null, { clients: [popout], openWindow });
      await clickOn(w);
      expect(popout.navigate).not.toHaveBeenCalled();
      expect(openWindow).toHaveBeenCalledWith('/mail/message/e1?slot=0&owner=a');
    });
  });

  describe('nothing new to say', () => {
    it('still shows something when the browser cannot list its notifications', async () => {
      const shown: string[] = [];
      const w = loadWorker(() => ({ unreadTotal: 0, email: null }), {
        registration: {
          showNotification: async (title: string) => { shown.push(title); },
          getNotifications: async () => { throw new Error('nope'); },
        },
      });
      await w.push({ kind: 'jmap-state-change', accountId: 'a', changed: { a: { EmailDelivery: 's' } } });
      expect(shown).toHaveLength(1);
    });

    it('uses its own tag, so it can never replace a real notification', async () => {
      const tags: string[] = [];
      const w = loadWorker(() => ({ unreadTotal: 0, email: null }), {
        registration: {
          showNotification: async (_title: string, options: { tag: string }) => { tags.push(options.tag); },
          getNotifications: async () => [],
        },
      });
      await w.push({ kind: 'jmap-state-change', accountId: 'a', changed: { a: { EmailDelivery: 's' } } });
      expect(tags).toHaveLength(1);
      expect(tags[0]).not.toBe('bulwark-mail:a');
    });
  });

  describe('a push naming several accounts, one server slow', () => {
    it('does not make the others wait out its deadline', async () => {
      const started: string[] = [];
      let release = () => {};
      const slow = new Promise<void>((resolve) => { release = resolve; });
      const fetchSlow = vi.fn(async (input: string) => {
        const url = new URL(input, 'https://mail.example.com');
        const account = url.searchParams.get('accountId') ?? '';
        started.push(account);
        if (account === 'slow') await slow;
        return { ok: true, json: async () => ({ unreadTotal: 1, slot: 0, email: mail(`m-${account}`) }) };
      });
      const w = loadWorker(() => null, { globals: { fetch: fetchSlow } });
      const done = w.push({ kind: 'jmap-state-change', accountId: 'slow', changed: { slow: { EmailDelivery: 's' }, fast: { EmailDelivery: 's' } } });
      await vi.waitFor(() => expect(started).toEqual(['slow', 'fast']));
      await vi.waitFor(() => expect(w.shade.has('bulwark-mail:fast')).toBe(true));
      release();
      await done;
      expect(w.shade.size).toBe(2);
    });
  });

  describe('when the preview is signed out (#1509)', () => {
    const ping = { kind: 'jmap-state-change', accountLabel: 'me@example.org', accountId: 'a', changed: { a: { EmailDelivery: 's1' } } };
    const ME_TAG = `bulwark-mail:${encodeURIComponent('me@example.org')}:a`;

    it('shows the generic notification without a sound for a push that names no message', async () => {
      const { push, shade } = loadWorker(() => null);
      await push(ping);
      const shown = shade.get(ME_TAG)!;
      expect(shown.title).toBe('New mail (me@example.org)');
      expect(shown.options).toMatchObject({ silent: true, renotify: false });
    });

    it('still rings when the server named the new message', async () => {
      const { push, shade } = loadWorker(() => null);
      await push(delivery('a', 'e1'));
      expect(shade.get(ME_TAG)!.options).toMatchObject({ silent: false, renotify: true });
    });

    it('still rings when the preview failed some other way', async () => {
      const down = vi.fn(async () => ({ ok: false, status: 502, json: async () => ({}) }));
      const { push, shade } = loadWorker(() => null, { globals: { fetch: down } });
      await push(ping);
      expect(shade.get(ME_TAG)!.options).toMatchObject({ silent: false, renotify: true });
    });
  });

  // -- end of cases --
});

describe('a push that ends with a notification every time (#1322)', () => {
  // #1322: Safari drops the push subscription after three pushes that end
  // without showNotification, so every path through the push handler has to
  // show something, without a sound when there is nothing new.

  type Shown = { title: string; body?: unknown; data?: unknown; options: Record<string, unknown>; close: () => void };

  type Preview = { unreadTotal: number; email: Record<string, unknown> | null };

  function loadWorker(preview: (url: string, init: { signal?: AbortSignal }) => Promise<Preview>) {
    const listeners = new Map<string, (event: unknown) => void>();
    const shade = new Map<string, Shown>();
    const calls: Array<{ title: string; options: Record<string, unknown> }> = [];
    const cacheStore = new Map<string, string>();

    const self = {
      location: { href: 'https://mail.example.com/sw.js', origin: 'https://mail.example.com' },
      addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
      skipWaiting: () => {},
      clients: { claim: () => {}, matchAll: async () => [] },
      registration: {
        showNotification: async (title: string, options: Record<string, unknown>) => {
          const tag = String(options.tag ?? '');
          calls.push({ title, options });
          shade.set(tag, { title, body: options.body, data: options.data, options, close: () => shade.delete(tag) });
        },
        getNotifications: async ({ tag }: { tag: string }) => (shade.has(tag) ? [shade.get(tag)!] : []),
      },
    };
    const caches = {
      open: async () => ({
        match: async (key: string) => {
          const value = cacheStore.get(key);
          return value === undefined ? undefined : { json: async () => JSON.parse(value) };
        },
        put: async (key: string, res: { text: () => Promise<string> }) => {
          cacheStore.set(key, await res.text());
        },
      }),
    };
    const fetchMock = vi.fn(async (url: string, init: { signal?: AbortSignal }) => {
      const body = await preview(url, init);
      return { ok: true, json: async () => body };
    });

    const context = vm.createContext({
      self, caches, fetch: fetchMock, URL, URLSearchParams, Response, Date, console,
      AbortController, setTimeout, clearTimeout,
    });
    vm.runInContext(SW_SOURCE, context);

    async function push(payload: unknown) {
      const waits: Promise<unknown>[] = [];
      listeners.get('push')?.({
        data: { json: () => payload },
        waitUntil: (p: Promise<unknown>) => waits.push(p),
      });
      await Promise.all(waits);
    }
    return { push, shade, calls };
  }

  const mail = (id: string) => ({ id, threadId: 't-' + id, from: [{ name: 'Alice' }], subject: 'Hello', preview: '' });
  const delivery = (id: string) => ({ kind: 'jmap-email-push', accountId: 'a', emailIds: [id] });

  describe('service worker never ends a push without a notification (#1322)', () => {
    afterEach(() => vi.useRealTimers());

    it('re-shows the notification silently when a push is redelivered', async () => {
      const { push, shade, calls } = loadWorker(async () => ({ unreadTotal: 1, email: mail('e1') }));
      await push(delivery('e1'));
      expect(calls).toHaveLength(1);

      await push(delivery('e1'));
      expect(calls).toHaveLength(2);
      expect(calls[1].title).toBe('Alice');
      expect(calls[1].options).toMatchObject({ tag: 'bulwark-mail:a', body: 'Hello', renotify: false, silent: true });
      expect(shade.get('bulwark-mail:a')?.title).toBe('Alice');
    });

    it('shows and removes a notification when nothing is unread and none is on screen', async () => {
      const { push, shade, calls } = loadWorker(async () => ({ unreadTotal: 0, email: null }));
      await push({ kind: 'jmap-state-change', changed: { a: {} } });
      expect(calls).toHaveLength(1);
      expect(calls[0].options).toMatchObject({ renotify: false, silent: true });
      expect(shade.size).toBe(0);
    });

    it('re-shows silently when the newest unread mail was already announced', async () => {
      const { push, calls } = loadWorker(async () => ({ unreadTotal: 1, email: mail('e1') }));
      await push(delivery('e1'));
      await push({ kind: 'jmap-state-change', changed: { a: {} } });
      expect(calls).toHaveLength(2);
      expect(calls[1].options).toMatchObject({ renotify: false, silent: true });
    });

    it('gives up on a slow preview and shows the generic notification in time', async () => {
      vi.useFakeTimers();
      const { push, calls } = loadWorker((_url, init) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      }));
      const done = push(delivery('e1'));
      await vi.advanceTimersByTimeAsync(10_000);
      expect(calls).toHaveLength(1);
      expect(calls[0].title).toBe('New mail');
      // A preview that never answers is called off in the end.
      await vi.advanceTimersByTimeAsync(50_000);
      await done;
      expect(calls).toHaveLength(1);
    });

    it('lets a slow preview finish after the generic notification, for the cookies it sets (#1509)', async () => {
      vi.useFakeTimers();
      let signal: AbortSignal | undefined;
      const { push, calls } = loadWorker((_url, init) => {
        signal = init.signal;
        return new Promise((resolve) => setTimeout(() => resolve({ unreadTotal: 1, email: mail('e1') }), 15_000));
      });
      let finished = false;
      const done = push(delivery('e1')).then(() => { finished = true; });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(calls).toHaveLength(1);
      expect(calls[0].title).toBe('New mail');
      // A renewed token's answer carries the rotated refresh token.
      expect(signal?.aborted).toBe(false);
      expect(finished).toBe(false);
      await vi.advanceTimersByTimeAsync(5_000);
      await done;
      expect(signal?.aborted).toBe(false);
      // Nothing more shows for an answer that came after its notification.
      expect(calls).toHaveLength(1);
    });
  });
});

describe('a push whose preview hides sender and subject', () => {
  // Organisation > Devices > Push without sender and subject: the preview
  // route answers `redacted` with only the message's ids. The worker then
  // says "New mail", never "(no subject)", and still opens the message.

  describe('service worker with a redacted preview', () => {
    it('shows "New mail" and opens the one message', async () => {
      const calls = await shownFor({ unreadTotal: 1, redacted: true, email: { id: 'e1', threadId: 't1', receivedAt: null } });
      expect(calls).toHaveLength(1);
      expect(calls[0].title).toBe('New mail');
      expect(calls[0].options.body).toBe('You have new mail');
      expect(calls[0].options.data).toMatchObject({ kind: 'email', emailId: 'e1' });
    });
  });
});

describe('the quiet window between two accounts', () => {
  // public/sw.js is served raw, never bundled, so it cannot be imported. Run it
  // in a VM with a minimal ServiceWorkerGlobalScope and drive the push listener.

  type Shown = { tag: string; options: Record<string, unknown> };

  function loadWorker(seed: Record<string, unknown> = {}) {
    const listeners = new Map<string, (event: unknown) => void>();
    const shade = new Map<string, Shown>();
    const cacheStore = new Map<string, string>(
      Object.entries(seed).map(([key, value]) => [key, JSON.stringify(value)]),
    );

    const self = {
      location: { href: 'https://mail.example.com/sw.js', origin: 'https://mail.example.com' },
      addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
      skipWaiting: () => {},
      clients: { claim: () => {}, matchAll: async () => [] },
      registration: {
        showNotification: async (_title: string, options: Record<string, unknown>) => {
          const tag = String(options.tag ?? '');
          shade.set(tag, { tag, options });
        },
        getNotifications: async () => [],
      },
    };
    const caches = {
      open: async () => ({
        match: async (key: string) => {
          const value = cacheStore.get(key);
          return value === undefined ? undefined : { json: async () => JSON.parse(value) };
        },
        put: async (key: string, res: { text: () => Promise<string> }) => {
          cacheStore.set(key, await res.text());
        },
      }),
    };
    // One unread message per account, whichever account is asked about.
    const fetchMock = vi.fn(async (url: string) => {
      const id = new URL(url, 'https://mail.example.com').searchParams.get('emailId') ?? 'm';
      return {
        ok: true,
        json: async () => ({
          unreadTotal: 1,
          email: { id, threadId: 't-' + id, from: [{ name: 'Alice' }], subject: 'Hello', preview: '' },
        }),
      };
    });

    const context = vm.createContext({ self, caches, fetch: fetchMock, URL, URLSearchParams, Response, Date, console });
    vm.runInContext(SW_SOURCE, context);

    async function push(payload: unknown) {
      const waits: Promise<unknown>[] = [];
      listeners.get('push')?.({
        data: { json: () => payload },
        waitUntil: (p: Promise<unknown>) => waits.push(p),
      });
      await Promise.all(waits);
    }
    return { push, shade, cacheStore };
  }

  const delivery = (accountId: string, id: string) => ({ kind: 'jmap-email-push', accountId, emailIds: [id] });

  describe('service worker quiet window', () => {
    afterEach(() => vi.useRealTimers());

    it('rings once for a burst across accounts, and again once the window has passed', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-09-30T10:00:00Z'));
      const { push, shade } = loadWorker();

      await push(delivery('a', 'e1'));
      expect(shade.get('bulwark-mail:a')!.options).toMatchObject({ renotify: true, silent: false });

      vi.setSystemTime(new Date('2026-09-30T10:00:05Z'));
      await push(delivery('b', 'e2'));
      // Shown, but without a second sound.
      expect(shade.get('bulwark-mail:b')!.options).toMatchObject({ renotify: false, silent: true });

      // Silent alerts do not extend the window: 31 s after the audible one it rings again.
      vi.setSystemTime(new Date('2026-09-30T10:00:31Z'));
      await push(delivery('b', 'e3'));
      expect(shade.get('bulwark-mail:b')!.options).toMatchObject({ renotify: true, silent: false });
    });

    it('stays silent when the notification sound setting is off (#1289)', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-09-30T10:00:00Z'));
      const prefsKey = 'https://mail.example.com/__push-state/prefs';
      const { push, shade, cacheStore } = loadWorker({ [prefsKey]: { sound: false } });

      await push(delivery('a', 'e1'));
      expect(shade.get('bulwark-mail:a')!.options).toMatchObject({ renotify: false, silent: true });

      // A silent alert opens no quiet window: with the sound back on, another
      // account's delivery seconds later rings.
      vi.setSystemTime(new Date('2026-09-30T10:00:05Z'));
      cacheStore.set(prefsKey, JSON.stringify({ sound: true }));
      await push(delivery('b', 'e2'));
      expect(shade.get('bulwark-mail:b')!.options).toMatchObject({ renotify: true, silent: false });
    });

    it('still rings for a second message in the same account inside the window', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-09-30T10:00:00Z'));
      const { push, shade } = loadWorker();

      await push(delivery('a', 'e1'));
      vi.setSystemTime(new Date('2026-09-30T10:00:10Z'));
      await push(delivery('a', 'e2'));
      expect(shade.get('bulwark-mail:a')!.options).toMatchObject({ renotify: true, silent: false });
    });
  });
});

describe('a push for a team note', () => {
  // A team note wakes every member's push (Stalwart 0.16 sends a state change
  // for it). The preview route answers `mention` for the members it mentions
  // and `skip` for everyone else; the worker shows the first once, under a tag
  // of its own, and turns the second into its silent placeholder.

  type Shown = { title: string; options: Record<string, unknown>; closed: boolean };

  function loadWorker(preview: (url: URL) => Record<string, unknown>, stored: { labels?: Record<string, string>; locked?: boolean } = {}) {
    const listeners = new Map<string, (event: unknown) => void>();
    const shown: Shown[] = [];
    const shade = new Map<string, Shown>();
    const cacheStore = new Map<string, string>();
    cacheStore.set('https://mail.example.com/__push-state/relay-registrations', JSON.stringify({
      entries: {
        bob: { relay: 'https://relay.example', subscriptionId: 'd-bob', accountLabel: 'bob@example.org', perLogin: true },
        other: { relay: 'https://relay.example', subscriptionId: 'd-other', accountLabel: 'bob@other.example', perLogin: true },
      },
    }));
    if (stored.labels) cacheStore.set('https://mail.example.com/__push-state/actions', JSON.stringify({ labels: stored.labels }));
    if (stored.locked) cacheStore.set('https://mail.example.com/__push-state/app-lock', JSON.stringify({ state: 'locked' }));
    let opened: string | undefined;
    const self = {
      location: { href: 'https://mail.example.com/sw.js', origin: 'https://mail.example.com' },
      addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
      skipWaiting: () => {},
      clients: { claim: () => {}, matchAll: async () => [], openWindow: async (url: string) => { opened = url; } },
      registration: {
        showNotification: async (title: string, options: Record<string, unknown>) => {
          const entry: Shown = { title, options, closed: false };
          shown.push(entry);
          shade.set(String(options.tag ?? ''), entry);
        },
        getNotifications: async (filter?: { tag?: string }) => [...shade.entries()]
          .filter(([tag]) => !filter?.tag || tag === filter.tag)
          .map(([tag, n]) => ({ tag, title: n.title, body: n.options.body, data: n.options.data, close: () => { n.closed = true; shade.delete(tag); } })),
      },
    };
    const caches = {
      open: async () => ({
        match: async (key: string) => {
          const value = cacheStore.get(key);
          return value === undefined ? undefined : { json: async () => JSON.parse(value) };
        },
        put: async (key: string, res: { text: () => Promise<string> }) => { cacheStore.set(key, await res.text()); },
      }),
    };
    const fetchMock = vi.fn(async (input: string) => {
      const body = preview(new URL(input, 'https://mail.example.com'));
      return { ok: true, json: async () => body };
    });
    const context = vm.createContext({ self, caches, fetch: fetchMock, URL, URLSearchParams, Response, Date, console, AbortController, setTimeout, clearTimeout });
    vm.runInContext(SW_SOURCE, context);
    async function dispatch(type: string, event: Record<string, unknown>) {
      const waits: Promise<unknown>[] = [];
      listeners.get(type)?.({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) });
      await Promise.all(waits);
    }
    const push = (payload: unknown) => dispatch('push', { data: { json: () => payload } });
    const click = async (n: Shown) => {
      await dispatch('notificationclick', { notification: { tag: n.options.tag, data: n.options.data, close() {} } });
      return opened;
    };
    return { push, click, shown, shade, fetchMock };
  }

  const MENTION = { noteId: 'n1', messageId: 'n1@notes.bulwark.invalid', threadId: 'T1', emailId: 'offer', from: 'Mabel', subject: 'Offer for the Mulberry project' };
  const noteDelivery = { kind: 'jmap-email-push', accountLabel: 'bob@example.org', accountId: 'g', emailIds: ['n1'] };
  const stateChange = { kind: 'jmap-state-change', accountLabel: 'bob@example.org', accountId: 'g', emailIds: [], changed: { g: { EmailDelivery: 's1', Email: 's1' } } };
  /** What stays on screen, and sounds. */
  const visible = (shown: Shown[]) => shown.filter((n) => !n.closed && n.options.silent !== true);

  describe('a mention of you in a team note', () => {
    it('is its own notification, titled with the author and subject, and opens the message at the note', async () => {
      const { push, click, shown, shade } = loadWorker(() => ({ mention: MENTION, slot: 0, login: 'fp' }));
      await push(noteDelivery);
      expect(shown).toHaveLength(1);
      expect(shown[0].title).toBe('Mabel mentioned you in “Offer for the Mulberry project”');
      expect(shown[0].options.tag).toBe('mention-bob@example.org:g:n1');
      expect(shown[0].options.body).toBe('bob@example.org');
      expect(shade.has('bulwark-mail:g')).toBe(false);
      expect(await click(shown[0])).toBe('/mail/message/offer?slot=0&owner=g&note=n1');
    });

    it('uses the words the page left for it', async () => {
      const { push, shown } = loadWorker(() => ({ mention: MENTION, slot: 0 }), {
        labels: { mentionedYou: '{name} hat Sie in „{subject}“ erwähnt', mentionedHidden: 'Sie wurden in einem Team-Postfach erwähnt' },
      });
      await push(noteDelivery);
      expect(shown[0].title).toBe('Mabel hat Sie in „Offer for the Mulberry project“ erwähnt');
    });

    it('names neither author nor subject when the organisation keeps them off', async () => {
      const { from: _from, subject: _subject, ...withoutContent } = MENTION;
      const { push, shown } = loadWorker(() => ({ mention: withoutContent, redacted: true, slot: 0 }));
      await push(noteDelivery);
      expect(shown).toHaveLength(1);
      expect(shown[0].title).toBe('You were mentioned in a team mailbox');
      expect(JSON.stringify(shown[0])).not.toMatch(/Mabel|Mulberry/);
    });

    it('opens the team Inbox when the message it is about was not found', async () => {
      const { emailId: _emailId, ...noMessage } = MENTION;
      const { push, click, shown } = loadWorker(() => ({ mention: noMessage, slot: 0 }));
      await push(noteDelivery);
      expect(await click(shown[0])).toBe('/mail/folder/inbox?slot=0&owner=g&note=n1');
    });

    it('is told once: the same note again is silent', async () => {
      const { push, shown } = loadWorker(() => ({ skip: true, mention: MENTION, slot: 0 }));
      await push(stateChange);
      await push(stateChange);
      expect(visible(shown).map((n) => n.title)).toEqual(['Mabel mentioned you in “Offer for the Mulberry project”']);
    });

    it('keeps two logins apart when their account and note ids are the same', async () => {
      const { push, shade } = loadWorker(() => ({ skip: true, mention: MENTION, slot: 0 }));
      await push(stateChange);
      await push({ ...stateChange, accountLabel: 'bob@other.example' });
      expect([...shade.keys()].sort()).toEqual(['mention-bob@example.org:g:n1', 'mention-bob@other.example:g:n1']);
    });

    it('is not told again when Undo brings the note back under a new id', async () => {
      let answer: Record<string, unknown> = { skip: true, mention: MENTION, slot: 0 };
      const { push, shown } = loadWorker(() => answer);
      await push(stateChange);
      answer = { skip: true, mention: { ...MENTION, noteId: 'n1-again' }, slot: 0 };
      await push(stateChange);
      expect(visible(shown)).toHaveLength(1);
    });

    it('comes with the mail that arrived alongside it', async () => {
      const { push, shade } = loadWorker(() => ({
        mention: MENTION, unreadTotal: 1, slot: 0,
        email: { id: 'm1', threadId: 't-m1', from: [{ name: 'Client' }], subject: 'New order' },
      }));
      await push(stateChange);
      expect(shade.get('mention-bob@example.org:g:n1')?.title).toBe('Mabel mentioned you in “Offer for the Mulberry project”');
      expect(shade.get(`bulwark-mail:${encodeURIComponent('bob@example.org')}:g`)?.title).toBe('Client (bob@example.org)');
    });
  });

  describe('while the app lock hides content', () => {
    it('asks with locked=1 and says only that you were mentioned', async () => {
      // Whatever the answer holds, the worker names nobody and nothing.
      const { push, shown, fetchMock } = loadWorker(() => ({ skip: true, mention: MENTION, slot: 0 }), { locked: true });
      await push(noteDelivery);
      expect(String(fetchMock.mock.calls[0][0])).toContain('locked=1');
      expect(visible(shown).map((n) => n.title)).toEqual(['You were mentioned in a team mailbox']);
      expect(JSON.stringify(shown)).not.toMatch(/Mabel|Mulberry/);
    });

    it('stays silent for a note that mentions someone else', async () => {
      const { push, shown } = loadWorker(() => ({ skip: true, redacted: true, slot: 0 }), { locked: true });
      await push(stateChange);
      expect(shown.length).toBeGreaterThan(0);
      expect(visible(shown)).toEqual([]);
    });

    it('tells of mail as before: "New mail", nothing from the answer', async () => {
      const { push, shown } = loadWorker(() => ({
        unreadTotal: 1, slot: 0, email: { id: 'm1', threadId: 't-m1', from: [{ name: 'Client' }], subject: 'New order' },
      }), { locked: true });
      await push(stateChange);
      expect(visible(shown).map((n) => n.title)).toEqual(['New mail (bob@example.org)']);
      expect(JSON.stringify(shown)).not.toMatch(/Client|New order/);
    });
  });

  describe('a team note that does not mention you', () => {
    it('ends in the silent placeholder, not in mail', async () => {
      const { push, shown, shade } = loadWorker(() => ({ skip: true, slot: 0 }));
      await push(stateChange);
      // Every push has to show something (Safari drops the subscription otherwise).
      expect(shown.length).toBeGreaterThan(0);
      expect(visible(shown)).toEqual([]);
      expect(shade.size).toBe(0);
    });

    it('does the same for a push that names the note', async () => {
      const { push, shown } = loadWorker(() => ({ skip: true }));
      await push(noteDelivery);
      expect(shown.length).toBeGreaterThan(0);
      expect(visible(shown)).toEqual([]);
    });
  });
});

describe('a push subscription the browser changed', () => {
  // public/sw.js is served raw, never bundled, so it cannot be imported. Run it
  // in a VM with a minimal ServiceWorkerGlobalScope and fire the event.

  function loadWorker(tabs: { postMessage: (msg: unknown) => void }[], registrations?: unknown, config: { noThirdPartyTraffic?: boolean } | null = {}) {
    const listeners = new Map<string, (event: unknown) => void>();
    const newSubscription = { toJSON: () => ({ endpoint: 'https://push.example/new', keys: { p256dh: 'p', auth: 'a' } }) };
    const subscribe = vi.fn(async (_options: { userVisibleOnly?: boolean; applicationServerKey?: Uint8Array }) => newSubscription);
    const relayCalls: Array<{ url: string; body: unknown }> = [];
    const self = {
      location: { href: 'https://mail.example.com/sw.js', origin: 'https://mail.example.com' },
      addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
      skipWaiting: () => {},
      clients: { claim: () => {}, matchAll: async () => tabs },
      registration: { pushManager: { subscribe } },
    };
    const context = vm.createContext({
      self,
      atob,
      caches: { open: async () => ({ match: async () => (registrations ? { json: async () => registrations } : undefined) }) },
      fetch: vi.fn(async (url: string, init?: { body: string }) => {
        if (url.endsWith('/api/config')) {
          if (!config) throw new TypeError('offline');
          return { ok: true, json: async () => config };
        }
        relayCalls.push({ url, body: JSON.parse(init!.body) });
        return { ok: true };
      }),
      URL, URLSearchParams, Response, Date, console, Uint8Array,
    });
    vm.runInContext(SW_SOURCE, context);

    async function fire(type: string, event: Record<string, unknown>) {
      const waits: Promise<unknown>[] = [];
      listeners.get(type)?.({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) });
      await Promise.all(waits);
    }
    return { fire, subscribe, relayCalls, newSubscription };
  }

  // The push service dropped or replaced the subscription while no page was
  // involved (#1321). The worker puts a subscription back and tells the open
  // tabs, which hold the login needed to register the new endpoint.
  describe('service worker pushsubscriptionchange', () => {
    const REGISTRATIONS = {
      applicationServerKey: 'QUJD',
      entries: {
        a: { relay: 'https://relay.example', subscriptionId: 'device-a', accountLabel: 'a@example.org' },
        b: { relay: 'https://relay.example', subscriptionId: 'device-b', accountLabel: 'b@example.org' },
      },
    };

    it('tells the relay the new endpoint itself, for every account, with no tab open', async () => {
      const { fire, relayCalls, newSubscription } = loadWorker([], REGISTRATIONS);
      await fire('pushsubscriptionchange', { oldSubscription: null, newSubscription });
      expect(relayCalls).toEqual([
        { url: 'https://relay.example/api/push/register/web', body: { subscriptionId: 'device-a', subscription: newSubscription.toJSON(), accountLabel: 'a@example.org' } },
        { url: 'https://relay.example/api/push/register/web', body: { subscriptionId: 'device-b', subscription: newSubscription.toJSON(), accountLabel: 'b@example.org' } },
      ]);
    });

    it('subscribes with the kept key when the browser gives no old subscription', async () => {
      const { fire, subscribe, relayCalls } = loadWorker([], REGISTRATIONS);
      await fire('pushsubscriptionchange', { oldSubscription: null, newSubscription: null });
      expect(subscribe).toHaveBeenCalledTimes(1);
      expect(subscribe.mock.calls[0][0]).toMatchObject({ userVisibleOnly: true });
      expect(Array.from(subscribe.mock.calls[0][0].applicationServerKey!)).toEqual([65, 66, 67]);
      expect(relayCalls).toHaveLength(2);
    });

    it('calls no relay while third-party traffic is off: the page moves it', async () => {
      const { fire, relayCalls, newSubscription } = loadWorker([], REGISTRATIONS, { noThirdPartyTraffic: true });
      await fire('pushsubscriptionchange', { oldSubscription: null, newSubscription });
      expect(relayCalls).toEqual([]);
    });

    it('calls no relay when it cannot find out', async () => {
      const { fire, relayCalls, newSubscription } = loadWorker([], REGISTRATIONS, null);
      await fire('pushsubscriptionchange', { oldSubscription: null, newSubscription });
      expect(relayCalls).toEqual([]);
    });

    it('calls no relay for a browser where push was never on', async () => {
      const { fire, relayCalls, newSubscription } = loadWorker([]);
      await fire('pushsubscriptionchange', { oldSubscription: null, newSubscription });
      expect(relayCalls).toEqual([]);
    });

    it('re-subscribes with the old key and tells the open tabs to re-register', async () => {
      const tab = { postMessage: vi.fn() };
      const { fire, subscribe } = loadWorker([tab]);
      const options = { userVisibleOnly: true, applicationServerKey: new Uint8Array([1, 2, 3]) };

      await fire('pushsubscriptionchange', { oldSubscription: { options }, newSubscription: null });

      expect(subscribe).toHaveBeenCalledWith(options);
      expect(tab.postMessage).toHaveBeenCalledWith({ kind: 'pushsubscriptionchange' });
    });

    it('leaves a subscription the browser already replaced alone', async () => {
      const tab = { postMessage: vi.fn() };
      const { fire, subscribe } = loadWorker([tab]);

      await fire('pushsubscriptionchange', {
        oldSubscription: { options: { userVisibleOnly: true } },
        newSubscription: { endpoint: 'https://push.example/new' },
      });

      expect(subscribe).not.toHaveBeenCalled();
      expect(tab.postMessage).toHaveBeenCalledWith({ kind: 'pushsubscriptionchange' });
    });

    it('still tells the tabs when re-subscribing fails', async () => {
      const tab = { postMessage: vi.fn() };
      const { fire, subscribe } = loadWorker([tab]);
      subscribe.mockRejectedValueOnce(new Error('permission revoked'));

      await fire('pushsubscriptionchange', { oldSubscription: { options: {} }, newSubscription: null });

      expect(tab.postMessage).toHaveBeenCalledWith({ kind: 'pushsubscriptionchange' });
    });
  });
});

describe('the badge of a notification (#915)', () => {
  // Android draws a notification's status-bar badge from its transparency only,
  // so the opaque app icon showed as a solid blob there (#915). Every
  // notification the worker shows takes its badge from /api/notification-badge,
  // a cut-out, and keeps the app icon as its icon.

  describe('notification badge', () => {
    it('is the cut-out badge, under the base path, for a new-mail push', async () => {
      const calls = await shownFor({ unreadTotal: 1, redacted: true, email: { id: 'e1', threadId: 't1' } }, 'https://mail.example.com/webmail/sw.js');
      expect(calls).toHaveLength(1);
      expect(calls[0].options.badge).toBe('/webmail/api/notification-badge');
      expect(calls[0].options.icon).toBe('/webmail/api/pwa-icon/192');
    });

    it('is never the app icon anywhere in the worker', () => {
      const badges = [...SW_SOURCE.matchAll(/\bbadge:\s*([^,\n]+)/g)].map((m) => m[1].trim());
      expect(badges.length).toBeGreaterThanOrEqual(5);
      expect(new Set(badges)).toEqual(new Set(['NOTIFICATION_BADGE']));
    });
  });
});

describe('the app badge with the app closed (#1516)', () => {
  // #1516: with the app closed, a push keeps the installed app's icon badge at
  // the number the page would show: the page's last total with the pushed
  // login's Inbox share replaced by its unread count now.

  const BADGE_KEY = 'https://mail.example.com/__push-state/app-badge';

  interface BadgeState { enabled: boolean; total: number; logins: Record<string, { accountId: string; unread: number }> }

  function loadWorker(preview: (url: URL) => Record<string, unknown>, options: { state?: BadgeState; windows?: unknown[]; badging?: boolean } = {}) {
    const listeners = new Map<string, (event: unknown) => void>();
    const cacheStore = new Map<string, string>();
    cacheStore.set('https://mail.example.com/__push-state/relay-registrations', JSON.stringify({
      entries: {
        me: { relay: 'https://relay.example', subscriptionId: 'd-me', accountLabel: 'me@example.org', perLogin: true },
        other: { relay: 'https://relay.example', subscriptionId: 'd-other', accountLabel: 'other@example.net', perLogin: true },
        third: { relay: 'https://relay.example', subscriptionId: 'd-third', accountLabel: 'third@example.com', perLogin: true },
      },
    }));
    if (options.state) cacheStore.set(BADGE_KEY, JSON.stringify(options.state));
    const setAppBadge = vi.fn(async () => {});
    const clearAppBadge = vi.fn(async () => {});
    const self = {
      location: { href: 'https://mail.example.com/sw.js', origin: 'https://mail.example.com' },
      addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
      skipWaiting: () => {},
      clients: { claim: () => {}, matchAll: async () => options.windows ?? [] },
      navigator: options.badging === false ? {} : { setAppBadge, clearAppBadge },
      registration: { showNotification: async () => {}, getNotifications: async () => [] },
    };
    const caches = {
      open: async () => ({
        match: async (key: string) => {
          const value = cacheStore.get(key);
          return value === undefined ? undefined : { json: async () => JSON.parse(value) };
        },
        put: async (key: string, res: { text: () => Promise<string> }) => { cacheStore.set(key, await res.text()); },
      }),
    };
    const fetchMock = vi.fn(async (input: string) => {
      const url = new URL(input, 'https://mail.example.com');
      return { ok: true, json: async () => preview(url) };
    });
    const context = vm.createContext({ self, caches, fetch: fetchMock, URL, URLSearchParams, Response, Date, console, AbortController, setTimeout, clearTimeout });
    vm.runInContext(SW_SOURCE, context);
    async function push(payload: unknown) {
      const waits: Promise<unknown>[] = [];
      listeners.get('push')?.({ data: { json: () => payload }, waitUntil: (p: Promise<unknown>) => waits.push(p) });
      await Promise.all(waits);
    }
    const stored = () => (cacheStore.has(BADGE_KEY) ? JSON.parse(cacheStore.get(BADGE_KEY)!) as BadgeState : null);
    return { push, setAppBadge, clearAppBadge, stored };
  }

  const mail = (id: string) => ({ id, threadId: `t-${id}`, from: [{ name: 'Alice' }], subject: 'Hi', preview: '' });
  const delivery = (accountId: string, id: string, accountLabel = 'me@example.org') => ({ kind: 'jmap-email-push', accountLabel, accountId, emailIds: [id] });
  // Two logins counted: 2 unread in mine, 3 in the other's.
  const twoLogins: BadgeState = {
    enabled: true,
    total: 5,
    logins: { 'me@example.org': { accountId: 'a', unread: 2 }, 'other@example.net': { accountId: 'b', unread: 3 } },
  };

  describe('the app badge on push, with the app closed (#1516)', () => {
    it('swaps the pushed login\'s share for its Inbox count now, keeping the other login\'s', async () => {
      const { push, setAppBadge, stored } = loadWorker(() => ({ unreadTotal: 4, inboxUnread: 4, slot: 0, email: mail('e1') }), { state: twoLogins });
      await push(delivery('a', 'e1'));
      expect(setAppBadge).toHaveBeenLastCalledWith(7);
      expect(stored()).toMatchObject({ total: 7, logins: { 'me@example.org': { unread: 4 }, 'other@example.net': { unread: 3 } } });
    });

    it('does not count the same unread mail twice when pushes repeat', async () => {
      const { push, setAppBadge } = loadWorker(() => ({ unreadTotal: 4, inboxUnread: 4, slot: 0, email: mail('e1') }), { state: twoLogins });
      await push(delivery('a', 'e1'));
      await push(delivery('a', 'e2'));
      expect(setAppBadge).toHaveBeenLastCalledWith(7);
    });

    it('takes the badge off when nothing is unread any more', async () => {
      const { push, setAppBadge, clearAppBadge } = loadWorker(() => ({ unreadTotal: 0, inboxUnread: 0, slot: 0, email: null }), {
        state: { enabled: true, total: 2, logins: { 'me@example.org': { accountId: 'a', unread: 2 } } },
      });
      await push(delivery('a', 'e1'));
      expect(clearAppBadge).toHaveBeenCalled();
      expect(setAppBadge).not.toHaveBeenCalled();
    });

    it('leaves the badge alone where it cannot know the number', async () => {
      const preview = () => ({ unreadTotal: 9, inboxUnread: 9, slot: 0, email: mail('e1') });
      const cases = [
        // A window is open: the page badges the icon itself.
        { state: twoLogins, windows: [{ id: 'w' }], payload: delivery('a', 'e1') },
        // The badge setting is off.
        { state: { ...twoLogins, enabled: false }, payload: delivery('a', 'e1') },
        // A shared account the page doesn't count.
        { state: twoLogins, payload: delivery('team', 'e1') },
        // A login the page doesn't count ("count every account" off, or a user name two logins share).
        { state: twoLogins, payload: delivery('a', 'e1', 'third@example.com') },
        // The page never left a number.
        { state: undefined, payload: delivery('a', 'e1') },
      ];
      for (const { state, windows, payload } of cases) {
        const { push, setAppBadge, clearAppBadge } = loadWorker(preview, { state, windows });
        await push(payload);
        expect(setAppBadge).not.toHaveBeenCalled();
        expect(clearAppBadge).not.toHaveBeenCalled();
      }
    });

    it('does nothing without an Inbox count from the server', async () => {
      const { push, setAppBadge } = loadWorker(() => ({ unreadTotal: 1, slot: 0, email: mail('e1') }), { state: twoLogins });
      await push(delivery('a', 'e1'));
      expect(setAppBadge).not.toHaveBeenCalled();
    });

    it('still notifies where the browser has no app badge', async () => {
      const { push, stored } = loadWorker(() => ({ unreadTotal: 4, inboxUnread: 4, slot: 0, email: mail('e1') }), { state: twoLogins, badging: false });
      await push(delivery('a', 'e1'));
      expect(stored()).toEqual(twoLogins);
    });
  });
});

describe('push for an unregistered login label', () => {
  it('writes no address into worker cache or tag, deduplicates by account id, leaves badge alone, and opens inbox on click', async () => {
    const { FakeCaches, loadWorker: loadSw } = await import('./sw-harness');
    const caches = new FakeCaches();
    const cache = await caches.open('bulwark-push-state-v1');
    await cache.put(
      'https://mail.example.com/__push-state/app-badge',
      new Response(JSON.stringify({
        enabled: true,
        total: 3,
        logins: { 'bob@two.example': { accountId: 'b', unread: 3 } },
      }), { headers: { 'Content-Type': 'application/json' } }),
    );
    const fetchMock = vi.fn(async () => new Response('{}', { status: 401 }));
    const opened: string[] = [];
    const sw = loadSw({
      buildId: 'b',
      caches,
      clients: [],
      fetch: fetchMock as never,
      openWindow: async (url) => { opened.push(url); },
    });
    const payload = { kind: 'jmap-email-push', accountId: 'a', emailIds: ['m1'], accountLabel: 'alice@one.example' };

    await sw.dispatch('push', { data: { json: () => payload } });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(sw.shown).toHaveLength(1);
    expect(sw.shown[0].title).toBe('New mail');
    expect(sw.shown[0].options.tag).toBe('bulwark-mail:a');
    expect(sw.shown[0].options.data).toEqual({ kind: 'mail-list' });

    const dumped: string[] = [];
    for (const r of await cache.keys()) {
      const u = typeof r === 'string' ? r : r.url;
      dumped.push(`${u} ${await (await cache.match(r))!.text()}`);
    }
    expect(decodeURIComponent(dumped.join('\n'))).not.toContain('alice');
    expect(await (await cache.match('https://mail.example.com/__push-state/notified/a'))!.json()).toEqual({ ids: ['m1'] });
    expect(await (await cache.match('https://mail.example.com/__push-state/last-alert'))!.json()).toMatchObject({ accountId: 'bulwark-mail:a' });
    expect(await (await cache.match('https://mail.example.com/__push-state/app-badge'))!.json()).toEqual({
      enabled: true,
      total: 3,
      logins: { 'bob@two.example': { accountId: 'b', unread: 3 } },
    });

    // Redelivering the same message id does not show another real mail notification.
    await sw.dispatch('push', { data: { json: () => payload } });
    expect(sw.shown.filter((n) => n.options.tag === 'bulwark-mail:a')).toHaveLength(1);
    expect(sw.shown[1].options.silent).toBe(true);
    expect(decodeURIComponent(String(sw.shown[1].options.tag))).not.toContain('alice');

    // Clicking the notification opens the default unread inbox without switching accounts.
    await sw.dispatch('notificationclick', {
      notification: { title: sw.shown[0].title, tag: sw.shown[0].options.tag, data: sw.shown[0].options.data, close() {} },
    });
    expect(opened).toEqual(['/?openLatestUnread=1']);
  });

  it('keeps the fallback notification tag free of an unregistered label when notifyAccount throws', async () => {
    const { FakeCaches, loadWorker: loadSw } = await import('./sw-harness');
    const caches = new FakeCaches();
    let firstCall = true;
    const sw = loadSw({
      buildId: 'b',
      caches,
      clients: [],
      showNotification: async () => {
        if (firstCall) {
          firstCall = false;
          throw new Error('simulated failure');
        }
      },
    });

    await sw.dispatch('push', {
      data: { json: () => ({ kind: 'jmap-email-push', accountId: 'a', emailIds: ['m1'], accountLabel: 'alice@one.example' }) },
    });

    const fallback = sw.shown[sw.shown.length - 1];
    expect(fallback.title).toBe('New mail');
    expect(fallback.options.tag).toBe('bulwark-mail:a');
    expect(decodeURIComponent(String(fallback.options.tag))).not.toContain('alice');
  });

  it('stays quiet for a login with do not disturb on whose registration carries another name', async () => {
    const { FakeCaches, loadWorker: loadSw } = await import('./sw-harness');
    const caches = new FakeCaches();
    const cache = await caches.open('bulwark-push-state-v1');
    const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
    await cache.put('https://mail.example.com/__push-state/quiet-logins', json({ 'alice@one.example': true }));
    await cache.put('https://mail.example.com/__push-state/relay-registrations', json({
      entries: { a: { relay: 'https://relay.example', subscriptionId: 'sub-1', accountLabel: 'bob@two.example' } },
    }));
    const sw = loadSw({ buildId: 'b', caches, clients: [], fetch: vi.fn() as never });

    await sw.dispatch('push', {
      data: { json: () => ({ kind: 'jmap-email-push', accountId: 'a', emailIds: ['m1'], accountLabel: 'alice@one.example' }) },
    });

    // A browser wants a notification for every push: this one is silent and goes again.
    expect(sw.shown.filter((n) => n.options.silent !== true)).toHaveLength(0);
    const kept: string[] = [];
    for (const r of await cache.keys()) {
      const url = decodeURIComponent(typeof r === 'string' ? r : r.url);
      if (!url.endsWith('/quiet-logins')) kept.push(`${url} ${await (await cache.match(r))!.text()}`);
    }
    expect(kept.join('\n')).not.toContain('alice');
  });

  it('leaves behaviour unchanged when the push label matches a registered login', async () => {
    const { FakeCaches, loadWorker: loadSw } = await import('./sw-harness');
    const caches = new FakeCaches();
    const cache = await caches.open('bulwark-push-state-v1');
    await cache.put(
      'https://mail.example.com/__push-state/relay-registrations',
      new Response(JSON.stringify({
        legacyLeft: false,
        entries: {
          'alice@one.example@one': {
            relay: 'https://relay.example',
            subscriptionId: 'sub-1',
            accountLabel: 'alice@one.example',
            perLogin: true,
          },
        },
      }), { headers: { 'Content-Type': 'application/json' } }),
    );
    const seenUrls: string[] = [];
    const fetchMock = vi.fn(async (input: string) => {
      seenUrls.push(String(input));
      return new Response(JSON.stringify({
        slot: 0,
        unreadTotal: 1,
        email: { id: 'm1', threadId: 't1', from: [{ name: 'Bob' }], subject: 'Hello' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const sw = loadSw({ buildId: 'b', caches, clients: [], fetch: fetchMock as never });

    await sw.dispatch('push', {
      data: { json: () => ({ kind: 'jmap-email-push', accountId: 'a', emailIds: ['m1'], accountLabel: 'alice@one.example' }) },
    });

    expect(seenUrls).toHaveLength(1);
    const params = new URL(seenUrls[0], 'https://mail.example.com').searchParams;
    expect(params.get('login')).toBe('alice@one.example');
    expect(params.get('scope')).toBe('login');
    expect(sw.shown).toHaveLength(1);
    expect(sw.shown[0].title).toBe('Bob (alice@one.example)');
    expect(sw.shown[0].options.tag).toBe('bulwark-mail:alice%40one.example:a');
    expect(await (await cache.match('https://mail.example.com/__push-state/notified/alice%40one.example/a'))!.json()).toEqual({ ids: ['m1'] });
    expect(await (await cache.match('https://mail.example.com/__push-state/last-alert'))!.json()).toMatchObject({
      accountId: 'bulwark-mail:alice%40one.example:a',
    });
  });
});
