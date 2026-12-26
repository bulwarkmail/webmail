import { describe, it, expect, vi } from 'vitest';
import { FakeCaches, loadWorker } from './sw-harness';

describe('the service worker and the app lock', () => {
  // App lock: while locked a notification names no sender and no subject, and the
  // worker asks the server for ids alone (locked=1). It can't hear a browser closing, so
  // "unlocked" only counts with a window open.

  const PREVIEW = { unreadTotal: 1, slot: 0, email: { id: 'e1', threadId: 't1', subject: 'Secret subject', from: [{ name: 'Secret sender', email: 's@example.org' }] } };
  const delivery = { kind: 'jmap-email-push', accountId: 'a', emailIds: ['e1'] };

  function setup(clients: Array<{ id: string }>, notifications: Array<Record<string, unknown>> = []) {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(PREVIEW), { status: 200 }));
    const worker = loadWorker({ buildId: 'b', caches: new FakeCaches(), clients, fetch: fetchMock, notifications });
    return { worker, fetchMock };
  }

  // Locked, the worker asks only with locked=1, which reads and returns ids alone.
  const unlockedAsks = (fetchMock: ReturnType<typeof vi.fn>) =>
    fetchMock.mock.calls.map(([input]) => String(input)).filter((url) => !url.includes('locked=1'));

  describe('a push while the app lock is on', () => {
    it('names the sender with no lock at all', async () => {
      const { worker, fetchMock } = setup([]);
      await worker.dispatch('push', { data: { json: () => delivery } });
      expect(fetchMock).toHaveBeenCalled();
      expect(worker.shown[0].title).toContain('Secret sender');
    });

    it('says nothing about the message while locked, and asks for ids alone', async () => {
      const { worker, fetchMock } = setup([{ id: 'c' }]);
      await worker.dispatch('message', { data: { type: 'app-lock', state: 'locked' } });
      await worker.dispatch('push', { data: { json: () => delivery } });
      expect(unlockedAsks(fetchMock)).toEqual([]);
      expect(JSON.stringify(worker.shown)).not.toContain('Secret');
      expect(worker.shown[0].title).toBe('New mail');
    });

    it('names it again after unlock, with a window open', async () => {
      const { worker } = setup([{ id: 'c' }]);
      await worker.dispatch('message', { data: { type: 'app-lock', state: 'locked' } });
      await worker.dispatch('message', { data: { type: 'app-lock', state: 'unlocked' } });
      await worker.dispatch('push', { data: { json: () => delivery } });
      expect(worker.shown[0].title).toContain('Secret sender');
    });

    it('counts as locked with no window open: the key is in a window or nowhere', async () => {
      const { worker, fetchMock } = setup([]);
      await worker.dispatch('message', { data: { type: 'app-lock', state: 'unlocked' } });
      await worker.dispatch('push', { data: { json: () => delivery } });
      expect(unlockedAsks(fetchMock)).toEqual([]);
      expect(JSON.stringify(worker.shown)).not.toContain('Secret');
    });
  });
});

describe('the app lock and the windows open', () => {
  // App lock and push notifications: the worker keeps the last state a page told it in
  // the Cache API. A page can't say "locked" when its tab or the browser closes, so a
  // stored "unlocked" only counts while a tab holds the lock key (the Web Lock
  // `bulwark-app-lock-holder`, which the page asks too: lib/app-lock/controller.ts
  // holderAlive) and one of the tabs that said "unlocked" is open. Any other window of
  // the origin (a picture, an opened attachment, the login page) counts for nothing.

  const ORIGIN = 'https://mail.example.com';
  const PUSH_CACHE = 'bulwark-push-state-v1';
  const PREVIEW = {
    unreadTotal: 1,
    slot: 0,
    login: 'fp',
    email: { id: 'e1', threadId: 't1', subject: 'Secret subject 482913', from: [{ name: 'Secret sender', email: 's@example.org' }] },
  };
  const delivery = { kind: 'jmap-email-push', accountId: 'a', emailIds: ['e1'] };
  const HOLDER = 'bulwark-app-lock-holder';

  interface FakeClient {
    id: string;
    url: string;
    frameType?: string;
    focused?: boolean;
    visibilityState?: string;
    postMessage: (message: unknown, ports?: MessagePort[]) => void;
    focus?: () => Promise<unknown>;
  }

  function client(id: string, path: string): FakeClient {
    return { id, url: `${ORIGIN}${path}`, frameType: 'top-level', focused: false, visibilityState: 'visible', postMessage: () => {} };
  }

  async function setup(opts: { caches?: FakeCaches; locks?: boolean; notifications?: Array<Record<string, unknown>> } = {}) {
    const caches = opts.caches ?? new FakeCaches();
    // The route may be used for a notification's buttons (no plugin in the way).
    const cache = await caches.open(PUSH_CACHE);
    await cache.put(`${ORIGIN}/__push-state/actions`, new Response(JSON.stringify({
      archiveEnabled: true,
      archiveMode: 'single',
      pluginsMayVeto: false,
      labels: { archive: 'Archive', markRead: 'Mark as read', reply: 'Reply', replyPlaceholder: 'Write a reply' },
    })));
    const clients: FakeClient[] = [];
    // Which tabs hold the app lock's key: the Web Lock they keep while they live.
    const holders = new Set<string>();
    const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') return new Response(JSON.stringify({ ok: true }), { status: 200 });
      return new Response(JSON.stringify(PREVIEW), { status: 200 });
    });
    const openWindow = vi.fn(async () => null);
    const worker = loadWorker({
      buildId: 'b',
      caches,
      clients,
      fetch: fetchMock,
      openWindow,
      notifications: opts.notifications,
      globals: {
        MessageChannel,
        Notification: { maxActions: 2 },
        navigator: opts.locks === false ? {} : {
          locks: {
            query: async () => ({ held: [...holders].map((clientId) => ({ name: HOLDER, mode: 'exclusive', clientId })), pending: [] }),
          },
        },
      },
    });
    const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
    // Locked, the worker asks only with locked=1, which reads and returns ids alone.
    const previews = () => fetchMock.mock.calls.filter(([input]) => String(input).includes('/api/push/preview') && !String(input).includes('locked=1'));
    return { worker, caches, clients, holders, fetchMock, posts, previews, openWindow };
  }

  describe('app lock: "unlocked" only counts while the tab that holds the key is open', () => {
    it('names the sender while the unlocked app tab is open and holds the key', async () => {
      const { worker, clients, holders } = await setup();
      const app = client('app', '/mail/folder/inbox');
      clients.push(app);
      holders.add('app');
      await worker.dispatch('message', { source: app, data: { type: 'app-lock', state: 'unlocked' } });
      await worker.dispatch('push', { data: { json: () => delivery } });
      expect(worker.shown[0].title).toContain('Secret sender');
    });

    it('says nothing about the message once the app tab is gone and only a picture of the origin is open', async () => {
      const { worker, clients, holders, previews } = await setup();
      const app = client('app', '/mail/folder/inbox');
      clients.push(app);
      holders.add('app');
      await worker.dispatch('message', { source: app, data: { type: 'app-lock', state: 'unlocked' } });

      // The app's tab closes, which tells the worker nothing. Another address of the
      // origin is open in a tab that isn't the app.
      clients.length = 0;
      holders.clear();
      clients.push(client('other', '/icon-192x192.png'));

      await worker.dispatch('push', { data: { json: () => delivery } });
      expect(JSON.stringify(worker.shown)).not.toContain('Secret');
      expect(previews()).toHaveLength(0);
      expect(worker.shown[worker.shown.length - 1].title).toBe('New mail');
    });

    it('runs no notification button through the route in that state either', async () => {
      const { worker, clients, holders, posts } = await setup();
      const app = client('app', '/mail/folder/inbox');
      clients.push(app);
      holders.add('app');
      await worker.dispatch('message', { source: app, data: { type: 'app-lock', state: 'unlocked' } });
      clients.length = 0;
      holders.clear();
      clients.push(client('other', '/icon-192x192.png'));

      await worker.dispatch('notificationclick', {
        action: 'archive',
        notification: { data: { kind: 'email', emailId: 'e1', threadId: 't1', accountId: 'a', slot: 0, login: 'fp' }, tag: 'bulwark-mail:a', close() {} },
      });
      expect(posts()).toHaveLength(0);
    });
  });

  describe('app lock: what the worker goes by', () => {
    it('takes the app for locked in a worker without Web Locks, with the unlocked tab open', async () => {
      const { worker, clients, previews } = await setup({ locks: false });
      const app = client('app', '/mail/folder/inbox');
      clients.push(app);
      await worker.dispatch('message', { source: app, data: { type: 'app-lock', state: 'unlocked' } });
      await worker.dispatch('push', { data: { json: () => delivery } });
      expect(previews()).toHaveLength(0);
      expect(worker.shown[0].title).toBe('New mail');
    });

    it('says nothing while the tab with the key is not among the open windows (a frozen tab)', async () => {
      const { worker, clients, holders, previews } = await setup();
      const app = client('app', '/mail/folder/inbox');
      clients.push(app);
      holders.add('app');
      await worker.dispatch('message', { source: app, data: { type: 'app-lock', state: 'unlocked' } });
      // A frozen page keeps its Web Lock, and the browser leaves it out of the worker's windows.
      clients.length = 0;
      clients.push(client('other', '/icon-192x192.png'));
      await worker.dispatch('push', { data: { json: () => delivery } });
      expect(previews()).toHaveLength(0);
      expect(JSON.stringify(worker.shown)).not.toContain('Secret');
    });

    it('goes on naming the sender while one of two unlocked app tabs stays, and stops when the key goes', async () => {
      const { worker, clients, holders, previews } = await setup();
      const first = client('first', '/mail/folder/inbox');
      const second = client('second', '/calendar');
      clients.push(first, second);
      holders.add('first');
      await worker.dispatch('message', { source: first, data: { type: 'app-lock', state: 'unlocked' } });
      await worker.dispatch('message', { source: second, data: { type: 'app-lock', state: 'unlocked' } });

      // The second tab closes; the first, with the key, is still in use.
      clients.splice(1, 1);
      await worker.dispatch('push', { data: { json: () => delivery } });
      expect(worker.shown[0].title).toContain('Secret sender');

      // Now the tab with the key goes too. A picture of the origin is all that's open.
      clients.length = 0;
      holders.clear();
      clients.push(client('other', '/icon-192x192.png'));
      await worker.dispatch('push', { data: { json: () => ({ ...delivery, emailIds: ['e2'] }) } });
      expect(previews()).toHaveLength(1);
      expect(worker.shown[worker.shown.length - 1].title).toBe('New mail');
    });

    it('counts a stored "unlocked" for nothing after a browser restart with no app tab', async () => {
      const before = await setup();
      const app = client('app', '/mail/folder/inbox');
      before.clients.push(app);
      before.holders.add('app');
      await before.worker.dispatch('message', { source: app, data: { type: 'app-lock', state: 'unlocked' } });

      // The browser closes and starts again: a new worker, the same Cache API, no lock held.
      const after = await setup({ caches: before.caches });
      after.clients.push(client('other', '/mail/folder/inbox'));
      await after.worker.dispatch('push', { data: { json: () => delivery } });
      expect(after.previews()).toHaveLength(0);
      expect(JSON.stringify(after.worker.shown)).not.toContain('Secret');
    });

    it('names the sender with the lock off, whatever the worker can ask', async () => {
      const { worker, clients } = await setup({ locks: false });
      clients.push(client('other', '/icon-192x192.png'));
      await worker.dispatch('message', { source: clients[0], data: { type: 'app-lock', state: 'locked' } });
      await worker.dispatch('message', { source: clients[0], data: { type: 'app-lock', state: 'off' } });
      await worker.dispatch('push', { data: { json: () => delivery } });
      expect(worker.shown[0].title).toContain('Secret sender');
    });
  });

  describe('app lock: what is on screen from before', () => {
    const onScreen = () => ({
      tag: 'bulwark-mail:a',
      title: 'Secret sender',
      body: 'Secret subject 482913',
      data: { kind: 'email', emailId: 'e1', threadId: 't1', accountId: 'a', slot: 0, login: 'fp', ids: ['e1'] },
      close: vi.fn(),
    });

    async function announced(caches: FakeCaches): Promise<void> {
      const cache = await caches.open(PUSH_CACHE);
      await cache.put(`${ORIGIN}/__push-state/notified/a`, new Response(JSON.stringify({ ids: ['e1'] })));
    }

    it('shows a message from before again with its sender and buttons while unlocked', async () => {
      const caches = new FakeCaches();
      await announced(caches);
      const { worker, clients, holders } = await setup({ caches, notifications: [onScreen()] });
      const app = client('app', '/mail/folder/inbox');
      clients.push(app);
      holders.add('app');
      await worker.dispatch('message', { source: app, data: { type: 'app-lock', state: 'unlocked' } });
      // The same message again: the notification on screen is shown as it is.
      await worker.dispatch('push', { data: { json: () => delivery } });
      expect(worker.shown[0].title).toBe('Secret sender');
      expect(worker.shown[0].options.actions).toBeDefined();
    });

    it('shows it again without sender, subject or buttons once the lock holds', async () => {
      const caches = new FakeCaches();
      await announced(caches);
      const { worker, clients, holders, previews } = await setup({ caches, notifications: [onScreen()] });
      const app = client('app', '/mail/folder/inbox');
      clients.push(app);
      holders.add('app');
      await worker.dispatch('message', { source: app, data: { type: 'app-lock', state: 'unlocked' } });
      clients.length = 0;
      holders.clear();
      await worker.dispatch('push', { data: { json: () => delivery } });
      expect(previews()).toHaveLength(0);
      expect(JSON.stringify(worker.shown)).not.toContain('Secret');
      expect(worker.shown[0].title).toBe('New mail');
      expect(worker.shown[0].options.actions).toBeUndefined();
    });

    it('does nothing for a button of a notification from before the lock', async () => {
      const { worker, clients, posts } = await setup();
      clients.push(client('app', '/mail/folder/inbox'));
      await worker.dispatch('message', { source: clients[0], data: { type: 'app-lock', state: 'locked' } });
      for (const action of ['mark-read', 'archive']) {
        await worker.dispatch('notificationclick', {
          action,
          notification: { data: { kind: 'email', emailId: 'e1', threadId: 't1', accountId: 'a', slot: 0, login: 'fp' }, tag: 'bulwark-mail:a', close() {} },
        });
      }
      expect(posts()).toHaveLength(0);
    });

    it('closes a calendar reminder at a lock, and leaves the prompt that names nothing', async () => {
      const reminder = { tag: 'calendar-reminder:k1', title: 'Secret meeting', close: vi.fn() };
      const prompt = { tag: 'bulwark-mailto-focus', title: 'Bulwark', close: vi.fn() };
      const mail = onScreen();
      const { worker, clients } = await setup({ notifications: [reminder, prompt, mail] });
      clients.push(client('app', '/mail/folder/inbox'));
      await worker.dispatch('message', { source: clients[0], data: { type: 'app-lock', state: 'locked' } });
      expect(reminder.close).toHaveBeenCalled();
      expect(mail.close).toHaveBeenCalled();
      expect(prompt.close).not.toHaveBeenCalled();
    });
  });
});

describe('the app lock and a deleted push store', () => {
  // The app lock's state in the worker's push store can be deleted with the rest of that
  // store (a sign-out, or a wipe from a page of an older version). Pages say "off" as well
  // as "locked" and "unlocked", so the worker can take a missing state for locked once the
  // lock was on, until a page says something again.

  const PUSH_CACHE = 'bulwark-push-state-v1';
  const PREVIEW = { unreadTotal: 1, slot: 0, email: { id: 'e1', threadId: 't1', subject: 'Secret subject', from: [{ name: 'Secret sender', email: 's@example.org' }] } };
  const delivery = { kind: 'jmap-email-push', accountId: 'a', emailIds: ['e1'] };

  function setup(clients: Array<{ id: string }>, caches = new FakeCaches()) {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(PREVIEW), { status: 200 }));
    const worker = loadWorker({ buildId: 'b', caches, clients, fetch: fetchMock });
    return { worker, caches, fetchMock };
  }

  // Locked, the worker asks only with locked=1, which reads and returns ids alone.
  const unlockedAsks = (fetchMock: ReturnType<typeof vi.fn>) =>
    fetchMock.mock.calls.map(([input]) => String(input)).filter((url) => !url.includes('locked=1'));

  describe('the app lock\'s state gone from the worker\'s store', () => {
    it('says nothing, and asks for ids alone, once the lock was on', async () => {
      const clients = [{ id: 'app' }];
      const { worker, caches, fetchMock } = setup(clients);
      await worker.dispatch('message', { data: { type: 'app-lock', state: 'unlocked' } });
      await caches.delete(PUSH_CACHE);
      clients.length = 0;
      await worker.dispatch('push', { data: { json: () => delivery } });
      expect(unlockedAsks(fetchMock)).toEqual([]);
      expect(JSON.stringify(worker.shown)).not.toContain('Secret');
    });

    it('says nothing either with the app tab still open: no page has spoken since', async () => {
      const { worker, caches, fetchMock } = setup([{ id: 'app' }]);
      await worker.dispatch('message', { data: { type: 'app-lock', state: 'locked' } });
      await caches.delete(PUSH_CACHE);
      await worker.dispatch('push', { data: { json: () => delivery } });
      expect(unlockedAsks(fetchMock)).toEqual([]);
      expect(worker.shown[0].title).toBe('New mail');
    });

    it('names the sender once the lock was turned off before', async () => {
      const { worker, caches } = setup([]);
      await worker.dispatch('message', { data: { type: 'app-lock', state: 'locked' } });
      await worker.dispatch('message', { data: { type: 'app-lock', state: 'off' } });
      await caches.delete(PUSH_CACHE);
      await worker.dispatch('push', { data: { json: () => delivery } });
      expect(worker.shown[0].title).toContain('Secret sender');
    });

    it('goes by what a page says next, also in a worker started again', async () => {
      const caches = new FakeCaches();
      const before = setup([{ id: 'app' }], caches);
      await before.worker.dispatch('message', { data: { type: 'app-lock', state: 'unlocked' } });
      await caches.delete(PUSH_CACHE);

      const after = setup([{ id: 'app' }], caches);
      await after.worker.dispatch('push', { data: { json: () => delivery } });
      expect(after.worker.shown[0].title).toBe('New mail');
      await after.worker.dispatch('message', { data: { type: 'app-lock', state: 'unlocked' } });
      await after.worker.dispatch('push', { data: { json: () => ({ ...delivery, emailIds: ['e2'] }) } });
      expect(after.worker.shown[after.worker.shown.length - 1].title).toContain('Secret sender');
    });
  });
});

describe('the app lock in a worker that takes over', () => {
  // A new worker that takes over (activates) has heard no page yet. The app lock's word in
  // the push store may come from the worker before it, and a page of an older version
  // deletes that whole store when it wipes one login. So at activation the worker counts
  // the lock as on, should that word go before a page speaks, unless the stored word is
  // "off". Pages tell a worker that takes over their word at once
  // (lib/app-lock/__tests__/service-worker-state.test.ts).

  const ORIGIN = 'https://mail.example.com';
  const PUSH_CACHE = 'bulwark-push-state-v1';
  const PREVIEW = {
    unreadTotal: 1,
    slot: 0,
    login: 'fp',
    email: { id: 'e1', threadId: 't1', subject: 'Secret subject 482913', from: [{ name: 'Secret sender', email: 's@example.org' }] },
  };

  async function storeWord(caches: FakeCaches, word: Record<string, unknown>): Promise<void> {
    const cache = await caches.open(PUSH_CACHE);
    await cache.put(`${ORIGIN}/__push-state/app-lock`, new Response(JSON.stringify(word)));
  }

  function setup(caches: FakeCaches, clients: Array<{ id: string }> = []) {
    const fetchMock = vi.fn(async (_input: unknown, _init?: RequestInit) => new Response(JSON.stringify(PREVIEW), { status: 200 }));
    const worker = loadWorker({ buildId: 'b', caches, clients, fetch: fetchMock });
    // Locked, the worker asks only with locked=1, which reads and returns ids alone.
    const previews = () => fetchMock.mock.calls.filter(([input]) => String(input).includes('/api/push/preview') && !String(input).includes('locked=1'));
    let pushes = 0;
    const push = () => worker.dispatch('push', { data: { json: () => ({ kind: 'jmap-email-push', accountId: 'a', emailIds: [`e${++pushes}`] }) } });
    return { worker, previews, push };
  }

  describe('a worker that takes over', () => {
    it('counts a deleted store as locked when the word before it was "unlocked"', async () => {
      const caches = new FakeCaches();
      await storeWord(caches, { state: 'unlocked' });
      const { worker, previews, push } = setup(caches);
      await worker.dispatch('activate', {});
      // A page of an older version wipes one login and deletes the whole store.
      await caches.delete(PUSH_CACHE);
      await push();
      expect(previews()).toHaveLength(0);
      expect(JSON.stringify(worker.shown)).not.toContain('Secret');
    });

    it('names the sender after a deleted store when the word before it was "off"', async () => {
      const caches = new FakeCaches();
      await storeWord(caches, { state: 'off' });
      const { worker, push } = setup(caches);
      await worker.dispatch('activate', {});
      await caches.delete(PUSH_CACHE);
      await push();
      expect(worker.shown[0].title).toContain('Secret sender');
    });

    it('with no word at all says nothing until a page speaks, then goes by it', async () => {
      const caches = new FakeCaches();
      const app = { id: 'app' };
      const { worker, previews, push } = setup(caches, [app]);
      await worker.dispatch('activate', {});
      await push();
      expect(previews()).toHaveLength(0);
      expect(worker.shown[0].title).toBe('New mail');
      await worker.dispatch('message', { source: app, data: { type: 'app-lock', state: 'off', at: 1_000 } });
      await push();
      expect(worker.shown[worker.shown.length - 1].title).toContain('Secret sender');
    });

    it('keeps a word a page sent while it was taking over', async () => {
      const caches = new FakeCaches();
      const app = { id: 'app' };
      const { worker, push } = setup(caches, [app]);
      // The page speaks as the worker activates: the word lands after the activation's step.
      await Promise.all([
        worker.dispatch('activate', {}),
        worker.dispatch('message', { source: app, data: { type: 'app-lock', state: 'off', at: 1_000 } }),
      ]);
      await caches.delete(PUSH_CACHE);
      await push();
      expect(worker.shown[0].title).toContain('Secret sender');
    });
  });
});

describe('the app lock and the order of the words pages send', () => {
  // The pages' words on the app lock reach the worker one after another and are applied
  // in that order, one at a time: an "unlocked" that reads the store before it writes
  // can't land after a "locked" that came right behind it. Pages stamp each word with the
  // time they sent it (`at`); a word sent before what's stored doesn't count, except a
  // "locked", which always does. A word without a stamp, from an older page, can't be
  // placed after a stamped one.

  const ORIGIN = 'https://mail.example.com';
  const PREVIEW = {
    unreadTotal: 1,
    slot: 0,
    login: 'fp',
    email: { id: 'e1', threadId: 't1', subject: 'Secret subject 482913', from: [{ name: 'Secret sender', email: 's@example.org' }] },
  };
  const HOLDER = 'bulwark-app-lock-holder';

  function client(id: string, path = '/mail/folder/inbox') {
    return { id, url: `${ORIGIN}${path}`, frameType: 'top-level', focused: false, visibilityState: 'visible', postMessage: () => {} };
  }

  function setup() {
    const clients: Array<ReturnType<typeof client>> = [];
    const holders = new Set<string>();
    const fetchMock = vi.fn(async (_input: unknown, _init?: RequestInit) => new Response(JSON.stringify(PREVIEW), { status: 200 }));
    const worker = loadWorker({
      buildId: 'b',
      caches: new FakeCaches(),
      clients,
      fetch: fetchMock,
      globals: {
        navigator: { locks: { query: async () => ({ held: [...holders].map((clientId) => ({ name: HOLDER, mode: 'exclusive', clientId })), pending: [] }) } },
      },
    });
    // Locked, the worker asks only with locked=1, which reads and returns ids alone.
    const previews = () => fetchMock.mock.calls.filter(([input]) => String(input).includes('/api/push/preview') && !String(input).includes('locked=1'));
    let pushes = 0;
    // Each push names a new message, so none counts as already announced.
    const push = () => worker.dispatch('push', { data: { json: () => ({ kind: 'jmap-email-push', accountId: 'a', emailIds: [`e${++pushes}`] }) } });
    const say = (from: ReturnType<typeof client>, state: string, at?: number) =>
      worker.dispatch('message', { source: from, data: { type: 'app-lock', state, ...(at === undefined ? {} : { at }) } });
    const lastTitle = () => worker.shown[worker.shown.length - 1].title;
    return { worker, clients, holders, previews, push, say, lastTitle };
  }

  describe('the order of the pages\' words on the lock', () => {
    it('ends locked when an "unlocked" races a "locked" right behind it', async () => {
      const { clients, holders, previews, push, say, worker } = setup();
      const a = client('A');
      const b = client('B');
      clients.push(a, b);
      holders.add('A');
      await say(a, 'unlocked');
      await Promise.all([say(b, 'unlocked'), say(a, 'locked')]);
      // A still holds the key while it saves and scrubs before dropping it.
      await push();
      expect(previews()).toHaveLength(0);
      expect(JSON.stringify(worker.shown)).not.toContain('Secret');
    });

    it('ends locked in the same race between stamped words', async () => {
      const { clients, holders, previews, push, say } = setup();
      const a = client('A');
      const b = client('B');
      clients.push(a, b);
      holders.add('A');
      await say(a, 'unlocked', 1_000);
      await Promise.all([say(b, 'unlocked', 2_000), say(a, 'locked', 2_001)]);
      await push();
      expect(previews()).toHaveLength(0);
    });

    it('drops an "unlocked" that was sent before a "locked" and reached the worker after it', async () => {
      const { clients, holders, previews, push, say, lastTitle } = setup();
      const a = client('A');
      clients.push(a);
      holders.add('A');
      await say(a, 'locked', 2_000);
      await say(a, 'unlocked', 1_000);
      await push();
      expect(previews()).toHaveLength(0);
      expect(lastTitle()).toBe('New mail');
    });

    it('applies a late "locked" all the same, and the next "unlocked" opens it again', async () => {
      const { clients, holders, previews, push, say, lastTitle } = setup();
      const a = client('A');
      clients.push(a);
      holders.add('A');
      await say(a, 'unlocked', 2_000);
      await say(a, 'locked', 1_000);
      await push();
      expect(previews()).toHaveLength(0);
      // An "unlocked" sent between the two counts for nothing either.
      await say(a, 'unlocked', 1_500);
      await push();
      expect(previews()).toHaveLength(0);
      await say(a, 'unlocked', 3_000);
      await push();
      expect(lastTitle()).toContain('Secret sender');
    });

    it('keeps "locked" when an "off" sent before it arrives after it', async () => {
      const { clients, previews, push, say } = setup();
      const a = client('A');
      clients.push(a);
      await say(a, 'locked', 2_000);
      await say(a, 'off', 1_000);
      await push();
      expect(previews()).toHaveLength(0);
    });

    it.each([['stamped by a clock set back since', 1_000], ['from an older page, without a stamp', undefined]])('goes by a lock turned on after an "off" with a later stamp: %s', async (_clock, at) => {
      const { clients, holders, previews, push, say, lastTitle } = setup();
      const a = client('A');
      clients.push(a);
      await say(a, 'off', 9_000);
      holders.add('A');
      await say(a, 'unlocked', at);
      await push();
      expect(lastTitle()).toContain('Secret sender');
      const asked = previews().length;
      // The browser is closed without locking.
      clients.splice(0, 1);
      holders.clear();
      await push();
      expect(previews()).toHaveLength(asked);
      expect(lastTitle()).toBe('New mail');
    });

    it('names the sender again when that lock is turned off, still by the clock set back', async () => {
      const { clients, holders, push, say, lastTitle } = setup();
      const a = client('A');
      clients.push(a);
      await say(a, 'off', 9_000);
      holders.add('A');
      await say(a, 'unlocked', 1_000);
      await say(a, 'locked', 1_100);
      await say(a, 'unlocked', 1_200);
      holders.clear();
      await say(a, 'off', 1_300);
      clients.splice(0, 1);
      await push();
      expect(lastTitle()).toContain('Secret sender');
    });

    it('keeps "unlocked" when an "off" from the same millisecond arrives after it', async () => {
      const { clients, holders, previews, push, say } = setup();
      const a = client('A');
      const b = client('B');
      clients.push(a, b);
      holders.add('A');
      await say(a, 'unlocked', 1_000);
      await say(b, 'off', 1_000);
      clients.splice(0, 2);
      holders.clear();
      await push();
      expect(previews()).toHaveLength(0);
    });

    it('drops an unstamped "unlocked" after a stamped word', async () => {
      const { clients, holders, previews, push, say } = setup();
      const a = client('A');
      clients.push(a);
      holders.add('A');
      await say(a, 'locked', 2_000);
      await say(a, 'unlocked');
      await push();
      expect(previews()).toHaveLength(0);
    });

    it('counts both tabs that said "unlocked" in the same millisecond', async () => {
      const { clients, holders, push, say, lastTitle } = setup();
      const a = client('A');
      const b = client('B');
      clients.push(a, b);
      holders.add('B');
      await say(a, 'unlocked', 1_000);
      await say(b, 'unlocked', 1_000);
      // A closes; B, with the key, stays.
      clients.splice(0, 1);
      await push();
      expect(lastTitle()).toContain('Secret sender');
    });
  });
});
