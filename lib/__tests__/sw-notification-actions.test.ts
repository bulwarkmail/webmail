import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeCaches, loadWorker } from './sw-harness';

describe('the buttons of a notification', () => {
  // A notification's Archive, Mark read and Reply buttons (public/sw.js). The
  // worker has no login: an open tab goes first, then the cookie route, then the
  // message opens in the app.

  // The worker gives a tab one or three seconds to answer; the clock is fake so
  // a silent tab costs no real time. It moves on until the click has settled.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function onFakeClock(run: Promise<void>): Promise<void> {
    let settled = false;
    const done = run.finally(() => { settled = true; });
    while (!settled) await vi.advanceTimersByTimeAsync(100);
    return done;
  }

  const ORIGIN = 'https://mail.example.com';
  const PUSH_CACHE = 'bulwark-push-state-v1';
  const PREFS = {
    archiveEnabled: true,
    archiveMode: 'month',
    pluginsMayVeto: false,
    labels: { archive: 'Archivieren', markRead: 'Als gelesen markieren', reply: 'Antworten', replyPlaceholder: 'Antwort schreiben' },
  };
  const ONE_MESSAGE = { kind: 'email', emailId: 'e1', threadId: 't1', accountId: 'a', slot: 2, login: 'fp' };
  const MESSAGE_URL = '/mail/message/e1?slot=2&owner=a';

  async function cachesWith(prefs?: unknown) {
    const caches = new FakeCaches();
    if (prefs) {
      const cache = await caches.open(PUSH_CACHE);
      await cache.put(`${ORIGIN}/__push-state/actions`, new Response(JSON.stringify(prefs)));
    }
    return caches;
  }

  /** A window client that answers a posted action with the given statuses. */
  function tab(id: string, statuses: string[], extra: Record<string, unknown> = {}) {
    const messages: Array<Record<string, unknown>> = [];
    const client = {
      id,
      url: `${ORIGIN}/mail/folder/inbox`,
      messages,
      focus: vi.fn(async function focus(this: unknown) { return client; }),
      navigate: vi.fn(async () => client),
      postMessage(message: Record<string, unknown>, ports?: MessagePort[]) {
        messages.push(message);
        if (message.kind !== 'notification-action') return;
        const port = ports?.[0];
        for (const status of statuses) port?.postMessage({ status });
      },
      ...extra,
    };
    return client;
  }

  function worker(opts: {
    caches: FakeCaches;
    clients?: Array<{ id: string }>;
    fetch?: (input: unknown, init?: RequestInit) => Promise<Response>;
    max?: number | null;
    inline?: boolean;
    showNotification?: (title: string, options: Record<string, unknown>) => Promise<void>;
    notifications?: Array<Record<string, unknown>>;
  }) {
    const openWindow = vi.fn(async () => null);
    const fetch = vi.fn(opts.fetch ?? (async () => new Response('{}', { status: 200 })));
    const max = opts.max === undefined ? 3 : opts.max;
    const loaded = loadWorker({
      buildId: 'b1',
      caches: opts.caches,
      clients: opts.clients ?? [],
      fetch,
      openWindow,
      showNotification: opts.showNotification,
      notifications: opts.notifications,
      globals: {
        MessageChannel,
        ...(max === null ? {} : { Notification: { maxActions: max } }),
        ...(opts.inline ? { NotificationEvent: class { get reply() { return null; } } } : {}),
      },
    });
    const click = (action: string, extra: Record<string, unknown> = {}, data: Record<string, unknown> = ONE_MESSAGE) =>
      onFakeClock(loaded.dispatch('notificationclick', { action, ...extra, notification: { data, tag: 'bulwark-mail:a', close() {} } }));
    const posts = () => fetch.mock.calls.filter(([, init]) => init?.method === 'POST');
    return { ...loaded, click, openWindow, fetch, posts };
  }

  const push = (w: ReturnType<typeof worker>) =>
    w.dispatch('push', { data: { json: () => ({ kind: 'jmap-email-push', accountId: 'a', emailIds: ['e1'] }) } });

  const PREVIEW = JSON.stringify({
    unreadTotal: 1,
    slot: 2,
    login: 'fp',
    email: { id: 'e1', threadId: 't1', subject: 'Hello', from: [{ name: 'Bob' }] },
  });

  describe('the buttons a notification gets', () => {
    const buttonsFor = async (opts: { prefs?: unknown; max?: number | null; inline?: boolean; onScreen?: string[] }) => {
      const w = worker({
        caches: await cachesWith(opts.prefs),
        max: opts.max,
        inline: opts.inline,
        fetch: async () => new Response(PREVIEW, { status: 200 }),
        ...(opts.onScreen ? { notifications: [{ data: { ids: opts.onScreen } }] } : {}),
      });
      await push(w);
      expect(w.shown).toHaveLength(1);
      return w.shown[0].options.actions as Array<Record<string, unknown>> | undefined;
    };

    it('offers the three in the labels the page left, on one message', async () => {
      expect(await buttonsFor({ prefs: PREFS })).toEqual([
        { action: 'archive', title: 'Archivieren' },
        { action: 'mark-read', title: 'Als gelesen markieren' },
        { action: 'reply', title: 'Antworten' },
      ]);
    });

    it('keeps Archive and Reply where the browser has two buttons', async () => {
      const buttons = await buttonsFor({ prefs: PREFS, max: 2 });
      expect(buttons?.map((b) => b.action)).toEqual(['archive', 'reply']);
    });

    it('leaves Archive out when the admin turned it off', async () => {
      const buttons = await buttonsFor({ prefs: { ...PREFS, archiveEnabled: false }, max: 2 });
      expect(buttons?.map((b) => b.action)).toEqual(['mark-read', 'reply']);
    });

    it('offers no Archive, in English, before any page has spoken', async () => {
      expect(await buttonsFor({})).toEqual([
        { action: 'mark-read', title: 'Mark as read' },
        { action: 'reply', title: 'Reply' },
      ]);
    });

    it('adds nothing in a browser without notification buttons', async () => {
      expect(await buttonsFor({ prefs: PREFS, max: null })).toBeUndefined();
      expect(await buttonsFor({ prefs: PREFS, max: 0 })).toBeUndefined();
    });

    it('gives the group notification none: it names no message', async () => {
      expect(await buttonsFor({ prefs: PREFS, onScreen: ['e0'] })).toBeUndefined();
    });

    it('gives a message without its login none', async () => {
      const w = worker({
        caches: await cachesWith(PREFS),
        fetch: async () => new Response(JSON.stringify({ unreadTotal: 1, slot: 2, email: { id: 'e1', threadId: 't1' } }), { status: 200 }),
      });
      await push(w);
      expect(w.shown[0].options.actions).toBeUndefined();
    });

    it('makes Reply a text field only where the browser can hand the text back', async () => {
      const buttons = await buttonsFor({ prefs: PREFS, inline: true });
      expect(buttons?.find((b) => b.action === 'reply')).toEqual({
        action: 'reply', title: 'Antworten', type: 'text', placeholder: 'Antwort schreiben',
      });
    });

    it('still shows the notification when the browser refuses the buttons', async () => {
      const w = worker({
        caches: await cachesWith(PREFS),
        fetch: async () => new Response(PREVIEW, { status: 200 }),
        showNotification: async (_title, options) => {
          if (options.actions) throw new TypeError('bad action');
        },
      });
      await push(w);
      expect(w.shown).toHaveLength(2);
      expect(w.shown[1].options.actions).toBeUndefined();
      expect(w.shown[1].options.data).toMatchObject({ emailId: 'e1', login: 'fp' });
    });

    it('keeps the buttons when a redelivered push shows the same notification again', async () => {
      const existing = { title: 'Bob', body: 'Hello', data: ONE_MESSAGE };
      const caches = await cachesWith(PREFS);
      const cache = await caches.open(PUSH_CACHE);
      await cache.put(`${ORIGIN}/__push-state/notified/a`, new Response(JSON.stringify({ ids: ['e1'] })));
      const w = worker({ caches, notifications: [existing] });
      await push(w);
      expect(w.shown).toHaveLength(1);
      expect((w.shown[0].options.actions as unknown[]).length).toBe(3);
    });
  });

  describe('a click', () => {
    it('on the body works as before: it opens the message and runs nothing', async () => {
      const client = tab('t', ['done']);
      const w = worker({ caches: await cachesWith(PREFS), clients: [client] });
      await w.click('');
      expect(client.navigate).toHaveBeenCalledWith(MESSAGE_URL);
      expect(client.messages.map((m) => m.kind)).toEqual(['notificationclick']);
      expect(w.posts()).toHaveLength(0);
    });

    it('on an unknown button counts as a click on the body', async () => {
      const client = tab('t', ['done']);
      const w = worker({ caches: await cachesWith(PREFS), clients: [client] });
      await w.click('explode');
      expect(client.navigate).toHaveBeenCalledWith(MESSAGE_URL);
      expect(w.posts()).toHaveLength(0);
    });

    it('on a button of a group notification opens the inbox and runs nothing', async () => {
      const client = tab('t', ['done']);
      const w = worker({ caches: await cachesWith(PREFS), clients: [client] });
      await w.click('archive', {}, { kind: 'mail-list', accountId: 'a', slot: 2 });
      expect(client.navigate).toHaveBeenCalledWith('/mail/folder/inbox?slot=2&owner=a');
      expect(w.posts()).toHaveLength(0);
    });
  });

  describe('Mark read and Archive', () => {
    it('go to an open tab first, which leaves nothing else to do', async () => {
      const client = tab('t', ['accepted', 'done']);
      const w = worker({ caches: await cachesWith(PREFS), clients: [client] });
      await w.click('mark-read');
      expect(client.messages.find((m) => m.kind === 'notification-action')).toEqual({
        kind: 'notification-action', action: 'mark-read', emailId: 'e1', threadId: 't1', accountId: 'a', slot: 2, login: 'fp', at: expect.any(Number),
      });
      expect(w.posts()).toHaveLength(0);
      expect(client.navigate).not.toHaveBeenCalled();
      expect(client.focus).not.toHaveBeenCalled();
      expect(w.openWindow).not.toHaveBeenCalled();
    });

    it('go to the tab in front first', async () => {
      const hidden = tab('hidden', ['done'], { visibilityState: 'hidden' });
      const front = tab('front', ['done'], { focused: true, visibilityState: 'visible' });
      const w = worker({ caches: await cachesWith(PREFS), clients: [hidden, front] });
      await w.click('mark-read');
      expect(front.messages.some((m) => m.kind === 'notification-action')).toBe(true);
      expect(hidden.messages.some((m) => m.kind === 'notification-action')).toBe(false);
    });

    it('try the next tab when one declines', async () => {
      const other = tab('other', ['declined']);
      const right = tab('right', ['done']);
      const w = worker({ caches: await cachesWith(PREFS), clients: [other, right] });
      await w.click('mark-read');
      expect(right.messages.some((m) => m.kind === 'notification-action')).toBe(true);
      expect(w.posts()).toHaveLength(0);
    });

    it('use the route with no tab open, and nothing opens when it works', async () => {
      const w = worker({ caches: await cachesWith(PREFS) });
      await w.click('mark-read');
      expect(w.posts()).toHaveLength(1);
      const [url, init] = w.posts()[0];
      expect(url).toBe('/api/push/action');
      expect(init?.credentials).toBe('include');
      expect(JSON.parse(String(init?.body))).toEqual({ action: 'mark-read', accountId: 'a', emailId: 'e1', login: 'fp' });
      expect(w.openWindow).not.toHaveBeenCalled();
    });

    it('send the mirrored archive mode and the time zone with Archive', async () => {
      const w = worker({ caches: await cachesWith(PREFS) });
      await w.click('archive');
      const body = JSON.parse(String(w.posts()[0][1]?.body));
      expect(body).toMatchObject({ action: 'archive', archiveMode: 'month', accountId: 'a', emailId: 'e1', login: 'fp' });
      expect(typeof body.timeZone).toBe('string');
      expect(body.timeZone).not.toBe('');
    });

    it('send when they asked, so a tab that thaws later can tell', async () => {
      const client = tab('t', ['done']);
      const before = Date.now();
      const w = worker({ caches: await cachesWith(PREFS), clients: [client] });
      await w.click('mark-read');
      const at = client.messages.find((m) => m.kind === 'notification-action')?.at as number;
      expect(at).toBeGreaterThanOrEqual(before);
      expect(at).toBeLessThanOrEqual(Date.now());
    });

    it('leave the route alone while an enabled plugin may stop them, and open the message', async () => {
      const w = worker({ caches: await cachesWith({ ...PREFS, pluginsMayVeto: true }) });
      await w.click('mark-read');
      expect(w.posts()).toHaveLength(0);
      expect(w.openWindow).toHaveBeenCalledWith(MESSAGE_URL);
    });

    it('leave the route alone before any page has said what plugins there are', async () => {
      const w = worker({ caches: await cachesWith() });
      await w.click('mark-read');
      expect(w.posts()).toHaveLength(0);
      expect(w.openWindow).toHaveBeenCalledWith(MESSAGE_URL);
    });

    it('open the message when a tab holding this login stays silent, without the route', async () => {
      const silent = tab('held', []);
      const w = worker({ caches: await cachesWith(PREFS), clients: [silent] });
      await w.dispatch('message', { data: { type: 'client-logins', logins: ['fp'] }, source: { id: 'held' } });
      await w.click('archive');
      expect(w.posts()).toHaveLength(0);
      expect(silent.focus).toHaveBeenCalled();
      expect(silent.navigate).toHaveBeenCalledWith(MESSAGE_URL);
    });

    it('give a busy tab holding this login longer than the others', async () => {
      const busy = tab('held', []);
      const post = busy.postMessage;
      busy.postMessage = (message: Record<string, unknown>, ports?: MessagePort[]) => {
        post(message, ports);
        if (message.kind === 'notification-action') setTimeout(() => ports?.[0]?.postMessage({ status: 'done' }), 1_500);
      };
      const w = worker({ caches: await cachesWith(PREFS), clients: [busy] });
      await w.dispatch('message', { data: { type: 'client-logins', logins: ['fp'] }, source: { id: 'held' } });
      await w.click('mark-read');
      expect(busy.navigate).not.toHaveBeenCalled();
      expect(w.posts()).toHaveLength(0);
      expect(w.openWindow).not.toHaveBeenCalled();
    });

    it('take another tab that answers over a silent one holding this login', async () => {
      const silent = tab('held', [], { visibilityState: 'visible', focused: true });
      const alive = tab('alive', ['done']);
      const w = worker({ caches: await cachesWith(PREFS), clients: [silent, alive] });
      await w.dispatch('message', { data: { type: 'client-logins', logins: ['fp'] }, source: { id: 'held' } });
      await w.click('mark-read');
      expect(alive.messages.some((m) => m.kind === 'notification-action')).toBe(true);
      expect(silent.navigate).not.toHaveBeenCalled();
      expect(w.posts()).toHaveLength(0);
    });

    it('forget tabs that are gone when another reports its logins', async () => {
      const caches = await cachesWith(PREFS);
      const clients = [tab('one', []), tab('two', [])];
      const w = worker({ caches, clients });
      await w.dispatch('message', { data: { type: 'client-logins', logins: ['fp'] }, source: { id: 'one' } });
      clients.shift();
      await w.dispatch('message', { data: { type: 'client-logins', logins: ['other'] }, source: { id: 'two' } });
      const cache = await caches.open(PUSH_CACHE);
      expect(await (await cache.match(`${ORIGIN}/__push-state/client-logins`))!.json()).toEqual({ two: ['other'] });
    });

    it('use the route when a tab never answers, so a frozen tab costs a moment only', async () => {
      const frozen = tab('frozen', []);
      const w = worker({ caches: await cachesWith(PREFS), clients: [frozen] });
      await w.click('mark-read');
      expect(w.posts()).toHaveLength(1);
      expect(frozen.navigate).not.toHaveBeenCalled();
    });

    it.each([401, 502])('open the message when the route answers %i', async (status) => {
      const w = worker({ caches: await cachesWith(PREFS), fetch: async () => new Response('{}', { status }) });
      await w.click('archive');
      expect(w.posts()).toHaveLength(1);
      expect(w.openWindow).toHaveBeenCalledWith(MESSAGE_URL);
    });

    it('open the message when the route is out of reach', async () => {
      const w = worker({ caches: await cachesWith(PREFS), fetch: async () => { throw new TypeError('offline'); } });
      await w.click('mark-read');
      expect(w.openWindow).toHaveBeenCalledWith(MESSAGE_URL);
    });

    it('open the message when a tab with a live login tried and failed, without the route', async () => {
      const client = tab('t', ['accepted', 'failed']);
      const w = worker({ caches: await cachesWith(PREFS), clients: [client] });
      await w.click('archive');
      expect(w.posts()).toHaveLength(0);
      expect(client.focus).toHaveBeenCalled();
      expect(client.navigate).toHaveBeenCalledWith(MESSAGE_URL);
    });

    it('never post an Archive the mirror says is off', async () => {
      const w = worker({ caches: await cachesWith({ ...PREFS, archiveEnabled: false }) });
      await w.click('archive');
      expect(w.posts()).toHaveLength(0);
      expect(w.openWindow).toHaveBeenCalledWith(MESSAGE_URL);
    });
  });

  describe('Reply', () => {
    it('opens the composer in an open tab and brings it to the front', async () => {
      const client = tab('t', ['done']);
      const w = worker({ caches: await cachesWith(PREFS), clients: [client] });
      await w.click('reply', { reply: ' Thanks! ' });
      expect(client.messages.find((m) => m.kind === 'notification-action')).toMatchObject({ action: 'reply', emailId: 'e1', text: 'Thanks!' });
      expect(client.focus).toHaveBeenCalled();
      expect(client.navigate).not.toHaveBeenCalled();
      expect(w.posts()).toHaveLength(0);
    });

    it('navigates a tab that has no mail page to the reply link', async () => {
      const client = tab('t', ['declined']);
      const w = worker({ caches: await cachesWith(PREFS), clients: [client] });
      await w.click('reply');
      expect(client.focus).toHaveBeenCalled();
      expect(client.navigate).toHaveBeenCalledWith(`${MESSAGE_URL}&reply=1`);
    });

    it('opens a window on the reply link with no tab open, never through the route', async () => {
      const w = worker({ caches: await cachesWith(PREFS) });
      await w.click('reply');
      expect(w.openWindow).toHaveBeenCalledWith(`${MESSAGE_URL}&reply=1`);
      expect(w.posts()).toHaveLength(0);
    });

    it('keeps typed text in the store for the page, out of the URL', async () => {
      const caches = await cachesWith(PREFS);
      const w = worker({ caches });
      await w.click('reply', { reply: 'Private words' });
      expect(w.openWindow).toHaveBeenCalledWith(`${MESSAGE_URL}&reply=1`);
      const cache = await caches.open(PUSH_CACHE);
      const kept = await (await cache.match(`${ORIGIN}/__push-state/pending-reply`))!.json();
      expect(kept).toMatchObject({ emailId: 'e1', text: 'Private words' });
    });

    it('keeps typed text and the reply link when a tab holding this login stays silent', async () => {
      const caches = await cachesWith(PREFS);
      const silent = tab('held', []);
      const w = worker({ caches, clients: [silent] });
      await w.dispatch('message', { data: { type: 'client-logins', logins: ['fp'] }, source: { id: 'held' } });
      await w.click('reply', { reply: 'Private words' });
      expect(silent.navigate).toHaveBeenCalledWith(`${MESSAGE_URL}&reply=1`);
      const cache = await caches.open(PUSH_CACHE);
      expect(await (await cache.match(`${ORIGIN}/__push-state/pending-reply`))!.json()).toMatchObject({ text: 'Private words' });
    });

    it('leaves nothing in the store without typed text', async () => {
      const caches = await cachesWith(PREFS);
      const w = worker({ caches });
      await w.click('reply', { reply: '   ' });
      const cache = await caches.open(PUSH_CACHE);
      expect(await cache.match(`${ORIGIN}/__push-state/pending-reply`)).toBeUndefined();
    });
  });

  describe('Background Sync', () => {
    it('tells every open tab to flush the outbox', async () => {
      const one = tab('one', []);
      const two = tab('two', []);
      const w = worker({ caches: await cachesWith(), clients: [one, two] });
      await w.dispatch('sync', { tag: 'bulwark-outbox' });
      expect(one.messages).toEqual([{ kind: 'outbox-flush' }]);
      expect(two.messages).toEqual([{ kind: 'outbox-flush' }]);
    });

    it('ignores other tags', async () => {
      const one = tab('one', []);
      const w = worker({ caches: await cachesWith(), clients: [one] });
      await w.dispatch('sync', { tag: 'something-else' });
      expect(one.messages).toEqual([]);
    });

    it('settles with no tab open', async () => {
      const w = worker({ caches: await cachesWith(), clients: [] });
      await expect(w.dispatch('sync', { tag: 'bulwark-outbox' })).resolves.toBeUndefined();
    });
  });
});

describe('the tab a mail link goes to', () => {
  it.each(['/mail', '/de/mail', '/zh-TW/mail'])('is the one with the inbox, at %s', async (path) => {
    const tab = (id: string) => ({ id, url: `https://mail.example.com/${id}`, focus: vi.fn(async () => {}), postMessage: vi.fn() });
    const settings = tab('settings');
    const inbox = tab('inbox');
    const worker = loadWorker({ buildId: 'b', caches: new FakeCaches(), clients: [settings, inbox], openWindow: vi.fn(async () => null) });
    const ready = (source: unknown, at: string) =>
      worker.dispatch('message', { source, data: { type: 'mailto-client-ready', path: at, clientId: at } });
    await ready(settings, '/settings');
    await ready(inbox, path);

    await worker.dispatch('message', { source: { id: 'link' }, data: { type: 'open-mailto-in-client', id: '1', value: 'mailto:a@example.com' } });

    expect(inbox.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'mailto-request' }));
    expect(settings.postMessage).not.toHaveBeenCalled();
  });
});

describe('the page a calendar reminder opens', () => {
  // A click on a calendar reminder's notification opens `data.url`, the page the
  // reminder was shown from (lib/calendar-reminders/system-notification.ts). The worker
  // resolves it against its own origin and opens it only when it stays there; anything
  // else opens the calendar. A browser reads a backslash in an http(s) address as a
  // slash and drops tabs, so `/\host` and `/<tab>/host` name another site.

  const ORIGIN = 'https://mail.example.com';

  function clickOn(data: Record<string, unknown>) {
    const openWindow = vi.fn(async (_url: string) => null);
    const worker = loadWorker({ buildId: 'b', caches: new FakeCaches(), clients: [], openWindow });
    return worker
      .dispatch('notificationclick', { action: '', notification: { data, tag: 'calendar-reminder:x', close() {} } })
      .then(() => openWindow.mock.calls.map(([url]) => String(url)));
  }

  describe('a click on a calendar reminder notification', () => {
    it('opens the page the reminder names', async () => {
      expect(await clickOn({ kind: 'calendar-reminder', url: '/en/calendar' })).toEqual(['/en/calendar']);
    });

    it('keeps the query and the fragment of that page', async () => {
      expect(await clickOn({ kind: 'calendar-reminder', url: '/de/calendar?date=2026-11-12#event-1' })).toEqual(['/de/calendar?date=2026-11-12#event-1']);
    });

    it.each([
      '/\\evil.example/x',
      '/\\/evil.example/x',
      '/\t/evil.example/x',
      '//evil.example/x',
      'https://evil.example/x',
    ])('never leaves the origin for %j', async (url) => {
      const opened = await clickOn({ kind: 'calendar-reminder', url });
      expect(opened).toHaveLength(1);
      expect(new URL(opened[0], `${ORIGIN}/sw.js`).origin).toBe(ORIGIN);
    });

    it.each([
      ['a script address', 'javascript:alert(1)'],
      ['a data address', 'data:text/html,<p>x</p>'],
      ['a path that resolves to two slashes', '/x/..//evil.example/y'],
      ['an empty string', ''],
      ['a number', 42],
      ['an object', { href: 'https://evil.example/' }],
      ['nothing', undefined],
    ])('opens the calendar for %s', async (_what, url) => {
      expect(await clickOn({ kind: 'calendar-reminder', url })).toEqual(['/calendar']);
    });
  });
});

describe('notifications of messages read in the app', () => {
  // The server pushes new mail only, so a message read in the app kept its
  // notification on screen. The worker sees the page's Email/set and closes the
  // account's notification once one of its messages gets $seen.

  function onScreen() {
    const closed: string[] = [];
    const notification = (tag: string, data: Record<string, unknown>) => ({ tag, data, close: () => closed.push(tag) });
    const notifications = [
      notification('bulwark-mail:a', { kind: 'email', accountId: 'a', emailId: 'm1', ids: ['m1'] }),
      notification('bulwark-mail:b', { kind: 'mail-list', accountId: 'b', ids: ['m1', 'm2'] }),
      notification('calendar-reminder:x', { accountId: 'a', ids: ['m1'] }),
    ];
    return { closed, notifications };
  }

  async function post(body: unknown, contentType = 'application/json') {
    const { closed, notifications } = onScreen();
    const worker = loadWorker({ buildId: 'b', caches: new FakeCaches(), clients: [], notifications });
    const request = new Request('https://mail.example.com/jmap/', {
      method: 'POST',
      headers: { 'Content-Type': contentType },
      body: JSON.stringify(body),
    });
    await worker.dispatch('fetch', { request, respondWith: () => {} });
    return closed;
  }

  const markRead = (accountId: string, id: string, patch: Record<string, unknown>) => ({
    using: ['urn:ietf:params:jmap:mail'],
    methodCalls: [['Email/set', { accountId, update: { [id]: patch } }, '0']],
  });

  describe('a message marked read in the app', () => {
    it('closes the notification of that message', async () => {
      expect(await post(markRead('a', 'm1', { 'keywords/$seen': true }))).toEqual(['bulwark-mail:a']);
    });

    it('closes a group notification naming that message', async () => {
      expect(await post(markRead('b', 'm2', { keywords: { $seen: true } }))).toEqual(['bulwark-mail:b']);
    });

    it('leaves the notifications of other accounts', async () => {
      expect(await post(markRead('c', 'm1', { 'keywords/$seen': true }))).toEqual([]);
    });

    it('leaves them when the message is marked unread', async () => {
      expect(await post(markRead('a', 'm1', { 'keywords/$seen': null }))).toEqual([]);
    });

    it('leaves the body of an upload unread', async () => {
      expect(await post(markRead('a', 'm1', { 'keywords/$seen': true }), 'application/octet-stream')).toEqual([]);
    });
  });
});

describe('what the worker keeps per login', () => {
  // The worker keeps a list of the messages it announced, so that a push delivered twice
  // doesn't ring twice. Account ids repeat across servers, so the list goes under the login
  // the push names (its label, the user name) as well as the account: two logins whose
  // accounts share an id each get their own notification, and a wipe of one login takes
  // its own lists only (lib/offline/__tests__/device-wipe-push-state-per-login.test.ts). A
  // reply typed on a notification is kept with the notification's login, for the same wipe.

  const ORIGIN = 'https://mail.example.com';
  const PUSH_CACHE = 'bulwark-push-state-v1';

  function preview(login: string) {
    return { unreadTotal: 1, slot: 0, login, email: { id: 'e1', threadId: 't1', subject: 'Secret subject', from: [{ name: 'Secret sender', email: 's@example.org' }] } };
  }

  function setup(caches = new FakeCaches()) {
    void caches.open(PUSH_CACHE).then((cache) => cache.put(
      `${ORIGIN}/__push-state/relay-registrations`,
      new Response(JSON.stringify({
        entries: {
          alice: { relay: 'https://relay.example', subscriptionId: 'd-alice', accountLabel: 'alice', perLogin: true },
          bob: { relay: 'https://relay.example', subscriptionId: 'd-bob', accountLabel: 'bob', perLogin: true },
        },
      })),
    ));
    const fetchMock = vi.fn(async (input: unknown, _init?: RequestInit) => {
      const login = new URL(String(input), ORIGIN).searchParams.get('login') === 'bob' ? 'fp-bob' : 'fp-alice';
      return new Response(JSON.stringify(preview(login)), { status: 200 });
    });
    const openWindow = vi.fn(async (_url: string) => null);
    const worker = loadWorker({ buildId: 'b', caches, clients: [], fetch: fetchMock, openWindow, globals: { MessageChannel } });
    const previews = () => fetchMock.mock.calls.filter(([input]) => String(input).includes('/api/push/preview'));
    const pushFor = (accountLabel: string | undefined) => worker.dispatch('push', {
      data: { json: () => ({ kind: 'jmap-email-push', accountId: 'a', emailIds: ['e1'], ...(accountLabel ? { accountLabel } : {}) }) },
    });
    return { worker, caches, previews, pushFor };
  }

  async function stored(caches: FakeCaches, path: string): Promise<unknown> {
    const response = await (await caches.open(PUSH_CACHE)).match(`${ORIGIN}/__push-state/${path}`);
    return response ? response.json() : undefined;
  }

  describe('the list of announced messages', () => {
    it('lets two logins whose accounts share an id each announce the same message id', async () => {
      const { worker, previews, pushFor } = setup();
      await pushFor('alice');
      await pushFor('bob');
      expect(previews()).toHaveLength(2);
      expect(worker.shown.map((shown) => shown.title)).toEqual(['Secret sender (alice)', 'Secret sender (bob)']);
    });

    it('still rings once for a push delivered twice to the same login', async () => {
      const { previews, pushFor } = setup();
      await pushFor('alice');
      await pushFor('alice');
      expect(previews()).toHaveLength(1);
    });

    it('is kept under the login and the account', async () => {
      const { caches, pushFor } = setup();
      await pushFor('alice');
      expect(await stored(caches, 'notified/alice/a')).toEqual({ ids: ['e1'] });
      expect(await stored(caches, 'notified/a')).toBeUndefined();
    });

    it('is kept per account for a push that names no login', async () => {
      const { caches, pushFor } = setup();
      await pushFor(undefined);
      expect(await stored(caches, 'notified/a')).toEqual({ ids: ['e1'] });
    });
  });

  describe('a reply typed on a notification', () => {
    it('is kept with the notification\'s login', async () => {
      const { worker, caches } = setup();
      await worker.dispatch('notificationclick', {
        action: 'reply',
        reply: 'Private words',
        notification: { data: { kind: 'email', emailId: 'e1', threadId: 't1', accountId: 'a', slot: 0, login: 'fp-alice' }, tag: 'bulwark-mail:a', close() {} },
      });
      expect(await stored(caches, 'pending-reply')).toMatchObject({ emailId: 'e1', text: 'Private words', login: 'fp-alice' });
    });
  });
});
