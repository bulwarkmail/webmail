/**
 * The plugin sandbox runtime as a frame runs it, framed by a host that posts
 * its messages from this document's origin: what a slot frame draws and
 * reports, and the APIs whose callbacks stay in the plugin's frame.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { HOST_ORIGIN, framedByHost, hostWindow, mountRuntime, post } from './helpers/plugin-frame';

const realRect = HTMLElement.prototype.getBoundingClientRect;
const root = document.documentElement;

/** What the bundles under test leave on globalThis for the test. */
const g = globalThis as {
  __pluginApi?: unknown;
  __api?: unknown;
  __slotRendered?: (props: unknown) => void;
};

/** A message the frame posted to the host. */
interface Posted { type: string; id?: string; method?: string; args?: unknown[]; [key: string]: unknown }
const sent = () => hostWindow.postMessage.mock.calls.map(([m]) => m as Posted);

/** jsdom has no layout: an element is as tall as the inline height inside it says. */
function measureByInlineHeight(): void {
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const inner = this.querySelector<HTMLElement>('[style*="height"]');
    const h = parseFloat(inner?.style.height ?? '0') || 0;
    return { x: 0, y: 0, top: 0, left: 0, right: 100, bottom: h, width: 100, height: h, toJSON() {} } as DOMRect;
  };
}

const THEME = { dark: false, fontFamily: 'sans-serif', vars: {} };

/** The init of a slot frame on email-banner (or `slot`) for plugin x. */
function slotInit(code: string, extraProps: Record<string, unknown> = {}, more: Record<string, unknown> = {}) {
  return {
    type: 'init',
    payload: {
      mode: 'slot', pluginId: 'x', tier: 'privileged', slot: 'email-banner', locale: 'en',
      manifest: { id: 'x', version: '1.0.0', permissions: [], settings: {} },
      code, extraProps, theme: THEME, ...more,
    },
  };
}

framedByHost();

afterEach(() => {
  delete g.__pluginApi;
  delete g.__api;
  delete g.__slotRendered;
  HTMLElement.prototype.getBoundingClientRect = realRect;
  root.style.overflow = '';
  root.style.overflowY = '';
  document.body.style.overflow = '';
  root.classList.remove('dark');
  for (const a of ['data-large-targets', 'data-interface-layout', 'data-motion', 'data-contrast', 'data-kit-room']) root.removeAttribute(a);
});

// A slot frame says init-done once its first render is on the page, with its
// size just before, so the host shows the finished slot at its height. It
// used to say it right after asking React to render, and the host showed an
// empty frame at 0 px that grew a moment later.
describe('a slot frame\'s first paint', () => {
  const BUNDLE = `module.exports = { slots: { 'email-banner': { component: function (props) {
    return React.createElement('div', { 'data-testid': 'banner', style: { height: '40px' } }, props.label);
  } } } };`;

  beforeEach(measureByInlineHeight);

  it('says init-done once the slot is drawn, after its size', async () => {
    let drawnAtInitDone: boolean | null = null;
    hostWindow.postMessage.mockImplementation((msg: { type: string }) => {
      if (msg.type === 'init-done') drawnAtInitDone = !!document.querySelector('[data-testid="banner"]');
    });
    await mountRuntime();
    post(slotInit(BUNDLE, { label: 'hello' }));

    await waitFor(() => expect(drawnAtInitDone).not.toBeNull());
    expect(drawnAtInitDone).toBe(true);
    const types = sent().map((m) => m.type);
    const resize = types.indexOf('slot-resize');
    expect(resize).toBeGreaterThanOrEqual(0);
    expect(resize).toBeLessThan(types.indexOf('init-done'));
    expect(hostWindow.postMessage.mock.calls[resize][0]).toEqual({ type: 'slot-resize', height: 40 });
  }, 30_000);

  it('gives the frame no scrollbar of its own while its content fits the slot', async () => {
    await mountRuntime();
    post(slotInit(BUNDLE, { label: 'hello' }));
    await waitFor(() => expect(hostWindow.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'init-done' }), HOST_ORIGIN));
    // 40 px in a slot of 400: a hit area poking out under the last row can't make it scroll.
    expect(root.style.overflowY).toBe('hidden');
  }, 30_000);

  it('lets content past the limit of the slot scroll inside the frame', async () => {
    await mountRuntime();
    post(slotInit(`module.exports = { slots: { 'email-banner': { component: function () { return React.createElement('div', { style: { height: '900px' } }); } } } };`));
    await waitFor(() => expect(hostWindow.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'init-done' }), HOST_ORIGIN));
    expect(root.style.overflowY).toBe('auto');
  }, 30_000);

  it('tells the host when the slot component throws, and still starts', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await mountRuntime();
      post(slotInit(`module.exports = { slots: { 'email-banner': { component: function () { throw new Error('no data'); } } } };`));

      await waitFor(() => expect(hostWindow.postMessage).toHaveBeenCalledWith({ type: 'slot-error', error: 'no data' }, HOST_ORIGIN));
      await waitFor(() => expect(hostWindow.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'init-done' }), HOST_ORIGIN));
    } finally {
      error.mockRestore();
    }
  }, 30_000);
});

// An inline slot's frame is sized to its content, so nothing in it needs to
// scroll. With fractional display scaling the frame can come out a fraction
// of a pixel short, and classic scrollbars then cut the row off (#1602). Its
// document hides overflow; a slot that grows with its content keeps the
// browser's default.
describe('scrollbars in a slot frame', () => {
  async function bootSlot(slot: string): Promise<void> {
    await mountRuntime();
    post(slotInit(`module.exports = { slots: { '${slot}': { component: function () {
      return React.createElement('span', null, 'slot content');
    } } } };`, {}, { slot }));
    // The renderer loads on first boot, which is slow on a cold transform cache.
    await waitFor(() => expect(screen.getByText('slot content')).toBeInTheDocument(), { timeout: 15_000 });
  }

  it('hides them in an inline slot, whose frame is sized to its content', async () => {
    await bootSlot('composer-toolbar');
    expect(root.style.overflow).toBe('hidden');
    expect(document.body.style.overflow).toBe('hidden');
  }, 30_000);

  it('leaves them alone in a slot that fills its container width', async () => {
    await bootSlot('email-banner');
    expect(root.style.overflow).toBe('');
    expect(document.body.style.overflow).toBe('');
  }, 30_000);
});

// A slot frame the host keeps for later (frame-keeper.ts): parked, its
// component unmounts and its props go; taken back, the component mounts
// afresh with the new props (no state of the last place carries over), and
// the frame says so with props-drawn after its size.
describe('a kept slot frame', () => {
  // The component keeps the first label it saw in its own state, as a plugin
  // that loads data for the message it opened with would.
  const BUNDLE = `module.exports = { slots: { 'email-banner': { component: function (props) {
    var first = React.useState(props.label)[0];
    return React.createElement('div', { 'data-testid': 'banner', style: { height: props.label === 'b' ? '64px' : '40px' } }, first + '|' + props.label);
  } } } };`;
  const banner = () => document.querySelector('[data-testid="banner"]');

  beforeEach(measureByInlineHeight);

  async function bootedSlot() {
    await mountRuntime();
    post(slotInit(BUNDLE, { label: 'a' }));
    await waitFor(() => expect(banner()?.textContent).toBe('a|a'), { timeout: 10_000 });
  }

  it('unmounts the component and drops its props when parked', async () => {
    await bootedSlot();
    post({ type: 'slot-park' });
    // Never drawn with the props dropped.
    expect(banner()?.textContent).not.toBe('a|undefined');
    await waitFor(() => expect(banner()).toBeNull());
  }, 30_000);

  it('mounts the component afresh with the new props when taken back, then says it has drawn them', async () => {
    await bootedSlot();
    post({ type: 'slot-park' });
    await waitFor(() => expect(banner()).toBeNull());
    hostWindow.postMessage.mockClear();

    post({ type: 'props-update', props: { label: 'b' }, remount: 1 });
    // Fresh state: the first label it sees is the new message's, not the old one's.
    await waitFor(() => expect(banner()?.textContent).toBe('b|b'));
    await waitFor(() => expect(sent().some((m) => m.type === 'props-drawn')).toBe(true));
    const types = sent().map((m) => m.type);
    const drawn = types.indexOf('props-drawn');
    expect(sent()[drawn]).toEqual({ type: 'props-drawn', seq: 1 });
    // Its size goes out first, so the host shows the frame at its height.
    const resize = types.lastIndexOf('slot-resize', drawn);
    expect(resize).toBeGreaterThanOrEqual(0);
    expect(sent()[resize]).toEqual({ type: 'slot-resize', height: 64 });
  }, 30_000);

  // #2523: a page that loads its data first is empty when it comes back. A
  // browser doesn't measure a parked frame, so an observer kept from the last
  // visit saw the same height as before and said nothing.
  it('reports the height again when the content comes after the page is taken back', async () => {
    const watched = new Map<object, { el: Element; notify: () => void; last: number }>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private notify: () => void) {}
      observe(el: Element) { watched.set(this, { el, notify: this.notify, last: -1 }); }
      unobserve() {}
      disconnect() { watched.delete(this); }
    });
    const layout = () => {
      for (const entry of watched.values()) {
        const { height } = entry.el.getBoundingClientRect();
        if (height === entry.last) continue;
        entry.last = height;
        entry.notify();
      }
    };
    const page = globalThis as { __load?: () => void };
    const load = async () => {
      await waitFor(() => expect(page.__load).toBeTruthy(), { timeout: 10_000 });
      page.__load!();
      delete page.__load;
      await waitFor(() => expect(banner()).not.toBeNull());
      layout();
    };
    const heights = () => sent().filter((m) => m.type === 'slot-resize').map((m) => m.height);
    try {
      await mountRuntime();
      post(slotInit(`module.exports = { slots: { 'email-banner': { component: function () {
        var state = React.useState(false);
        React.useEffect(function () { globalThis.__load = function () { state[1](true); }; }, []);
        return state[0] ? React.createElement('div', { 'data-testid': 'banner', style: { height: '120px' } }) : null;
      } } } };`));
      await load();
      expect(heights().at(-1)).toBe(120);
      post({ type: 'slot-park' });
      await waitFor(() => expect(banner()).toBeNull());
      hostWindow.postMessage.mockClear();

      post({ type: 'props-update', props: {}, remount: 1 });
      await load();
      expect(heights().at(-1)).toBe(120);
    } finally {
      vi.unstubAllGlobals();
    }
  }, 30_000);

  it('keeps the component and its state on a plain props update', async () => {
    await bootedSlot();
    post({ type: 'props-update', props: { label: 'b' } });
    await waitFor(() => expect(banner()?.textContent).toBe('a|b'));
    expect(sent().some((m) => m.type === 'props-drawn')).toBe(false);
  }, 30_000);

  it('started ahead of need, says it has started without mounting the component, and mounts when taken', async () => {
    await mountRuntime();
    post(slotInit(BUNDLE, {}, { parked: true }));
    await waitFor(() => expect(sent().some((m) => m.type === 'init-done')).toBe(true), { timeout: 10_000 });
    expect(banner()).toBeNull();
    post({ type: 'props-update', props: { label: 'b' }, remount: 1 });
    await waitFor(() => expect(banner()?.textContent).toBe('b|b'));
    await waitFor(() => expect(sent()).toContainEqual({ type: 'props-drawn', seq: 1 }));
  }, 30_000);
});

// A slot frame renders the props the host sent with init and follows every
// props-update after that. An update that landed after the slot's first
// render but before it subscribed was dropped, so the slot kept the replaced
// props and their callbacks, which the host had already forgotten:
// "unknown callback" (#1266).
describe('slot props in the sandbox runtime', () => {
  // The slot component shows its label, and tells the test when it renders.
  const BUNDLE = `module.exports = { slots: { 'email-banner': { component: function (props) {
    globalThis.__slotRendered && globalThis.__slotRendered(props);
    return React.createElement('span', null, props.label);
  } } } };`;

  it('shows an update that arrives before the slot has subscribed to updates', async () => {
    await mountRuntime();

    // The first render has read the init props; its effects have not run yet.
    let posted = false;
    g.__slotRendered = () => {
      if (posted) return;
      posted = true;
      post({ type: 'props-update', props: { label: 'new' } });
    };
    post(slotInit(BUNDLE, { label: 'old' }));

    await waitFor(() => expect(posted).toBe(true));
    await waitFor(() => expect(screen.getByText('new')).toBeInTheDocument());
  }, 30_000);

  it('shows props the host pushed while React DOM and the kit were loading', async () => {
    await mountRuntime();
    post(slotInit(BUNDLE, { label: 'old' }));
    // Right away: the renderer is still loading.
    post({ type: 'props-update', props: { label: 'new' } });

    await waitFor(() => expect(screen.getByText('new')).toBeInTheDocument());
    expect(hostWindow.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'init-done' }), HOST_ORIGIN);
  }, 30_000);

  it('applies a theme change and tells the host, which then switches the iframe element', async () => {
    await mountRuntime();
    post(slotInit(BUNDLE, { label: 'x' }));
    await waitFor(() => expect(screen.getByText('x')).toBeInTheDocument());

    post({ type: 'theme-change', theme: { dark: true, fontFamily: 'sans-serif', vars: {} } });

    expect(root.classList.contains('dark')).toBe(true);
    expect(hostWindow.postMessage).toHaveBeenCalledWith({ type: 'theme-applied', dark: true }, HOST_ORIGIN);
  }, 30_000);
});

// What the sandbox runtime does for the UI kit: a slot frame's <html> follows
// the page's Large targets, layout and motion settings at start and on every
// change; it says whether the frame is a page (for the empty and error
// states); the regional settings reach the date fields; the host's answers
// to a kit Menu reach the Menu; the kit's links go to the host as
// ui.openExternalUrl.
describe('the sandbox runtime and the kit', () => {
  async function boot(theme: Record<string, unknown>) {
    await mountRuntime();
    post(slotInit(`module.exports = { slots: { 'email-banner': { component: function (props) {
      return React.createElement('span', null, props.label);
    } } } };`, { label: 'ready' }, {
      locale: 'de',
      regional: { locale: 'de', dateLocale: 'de-AT', hour12: false, timeZone: 'Europe/Vienna', firstDayOfWeek: 1 },
      theme,
    }));
    await waitFor(() => expect(screen.getByText('ready')).toBeInTheDocument());
  }

  it('copies Large targets and the layout onto the frame at start and follows changes', async () => {
    await boot({ ...THEME, attrs: { 'data-large-targets': 'on', 'data-interface-layout': 'mountain-view' } });
    expect(root.getAttribute('data-large-targets')).toBe('on');
    expect(root.getAttribute('data-interface-layout')).toBe('mountain-view');
    // A reader banner is no page: its empty state takes only the room it needs.
    expect(root.dataset.kitRoom).toBe('part');
    expect((globalThis as { __PLUGIN_REGIONAL__?: { dateLocale: string } }).__PLUGIN_REGIONAL__?.dateLocale).toBe('de-AT');

    post({ type: 'theme-change', theme: { dark: false, fontFamily: 'sans-serif', vars: { '--density-item-py': '4px' }, attrs: { 'data-motion': 'reduce' } } });
    await waitFor(() => expect(root.hasAttribute('data-large-targets')).toBe(false));
    expect(root.hasAttribute('data-interface-layout')).toBe(false);
    expect(root.getAttribute('data-motion')).toBe('reduce');
    expect(document.getElementById('__plugin_host_theme')!.textContent).toContain('--density-item-py: 4px;');
  }, 30_000);

  it('hands the host\'s pick to the kit Menu and sends the kit\'s links to the host', async () => {
    await boot(THEME);
    const bridge = await import('@/lib/plugin-sandbox/ui-kit/floating-dropdown-bridge');
    const events: unknown[] = [];
    bridge.openFloatingMenu({ id: 'm1', rect: { left: 0, top: 0, bottom: 10, width: 10, height: 10 }, items: [{ id: 'a', kind: 'item', label: 'A' }] }, (e) => events.push(e));
    expect(hostWindow.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'floating-menu-open', id: 'm1' }), HOST_ORIGIN);

    post({ type: 'floating-menu-select', id: 'm1', itemId: 'a' });
    post({ type: 'floating-menu-dismiss', id: 'm1' });
    await waitFor(() => expect(events).toEqual([{ type: 'select', itemId: 'a' }, { type: 'dismiss' }]));

    bridge.openKitLink('https://example.org/x');
    await waitFor(() => expect(hostWindow.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'api-request', method: 'ui.openExternalUrl', args: ['https://example.org/x'] }),
      HOST_ORIGIN,
    ));
  }, 30_000);
});

/** A background frame of plugin `pluginId` that runs `code`. */
function backgroundInit(pluginId: string, code: string, manifest: Record<string, unknown> = {}, tier = 'privileged') {
  return {
    type: 'init',
    payload: {
      mode: 'background', pluginId, tier, locale: 'en',
      manifest: { id: pluginId, version: '1.0.0', permissions: [], settings: {}, ...manifest },
      code,
    },
  };
}

// A background frame tells the host its hooks as soon as it has run the
// bundle, before activate() returns, so events while activate() waits (for
// the network, say) reach the plugin; it answers hook calls meanwhile.
describe('a background frame whose activate() is still running', () => {
  // activate() never returns; onNewEmailReceived answers.
  const BUNDLE = `module.exports = {
    hooks: { onNewEmailReceived: function (mail) { return 'seen ' + mail.id; } },
    activate: function () { return new Promise(function () {}); },
  };`;

  it('declares its hooks and answers them', async () => {
    await mountRuntime();
    post(backgroundInit('x', BUNDLE, { permissions: ['email:read'] }));
    await waitFor(() => expect(sent()).toContainEqual({ type: 'hooks-declared', hooks: ['onNewEmailReceived'] }), { timeout: 10_000 });
    expect(sent().some((m) => m.type === 'init-done')).toBe(false);
    post({ type: 'hook-invoke', id: 'h1', hookName: 'onNewEmailReceived', args: [{ id: 'm1' }] });
    await waitFor(() => expect(sent()).toContainEqual({ type: 'hook-result', id: 'h1', ok: true, result: 'seen m1' }));
  }, 30_000);
});

describe('translations in the sandbox runtime', () => {
  it('uses the tables a locale change brings, and keeps strings the plugin added', async () => {
    await mountRuntime();
    post(backgroundInit('x', 'module.exports = { activate: function (api) { globalThis.__pluginApi = api; } };', { locales: { en: { hello: 'Hello', bye: 'Bye' } } }));
    await waitFor(() => expect(g.__pluginApi).toBeDefined());
    const api = g.__pluginApi as { i18n: { t(k: string): string; addTranslations(l: string, s: Record<string, string>): void } };
    expect(api.i18n.t('hello')).toBe('Hello');
    api.i18n.addTranslations('fr', { bye: 'Salut' });

    post({ type: 'locale-change', locale: 'fr', locales: { fr: { hello: 'Bonjour', bye: 'Au revoir' }, en: { hello: 'Hello', bye: 'Bye' } } });

    expect(api.i18n.t('hello')).toBe('Bonjour');
    expect(api.i18n.t('bye')).toBe('Salut');
  }, 30_000);
});

const requests = (method: string) => sent().filter((m) => m?.type === 'api-request' && m.method === method) as Array<{ id: string; method: string; args: unknown[] }>;

// api.composer.registerChecker inside the sandbox: the plugin's functions
// stay in its frame, only the data goes to the host, and the host's
// `checker:<id>` calls reach the plugin's check function.
describe('registerChecker in the sandbox', () => {
  type CheckerApi = { composer: { registerChecker(def: unknown): Promise<unknown> } };

  async function boot(mode: 'background' | 'slot'): Promise<CheckerApi> {
    await mountRuntime();
    const code = mode === 'background'
      ? `module.exports = { activate: function (api) { globalThis.__pluginApi = api; } };`
      : `module.exports = { slots: { 'email-banner': { component: function () { globalThis.__pluginApi = require('@plugin-host'); return null; } } } };`;
    post({
      type: 'init',
      payload: {
        mode, pluginId: 'lt', tier: 'privileged', locale: 'en', slot: 'email-banner',
        manifest: { id: 'lt', version: '1.0.0', permissions: ['compose:check'], settings: {} },
        code, extraProps: {}, theme: THEME,
      },
    });
    // A slot frame loads its renderer first.
    await waitFor(() => expect(g.__pluginApi).toBeDefined(), { timeout: 20_000 });
    return g.__pluginApi as CheckerApi;
  }

  async function registered(api: CheckerApi, def: Record<string, unknown>) {
    const registering = api.composer.registerChecker(def);
    await waitFor(() => expect(requests('composer.registerChecker')).toHaveLength(1));
    const [req] = requests('composer.registerChecker');
    post({ type: 'api-response', id: req.id, ok: true, result: true });
    return { req, handle: await registering as { id: string } };
  }

  const hookResult = (id: string) => sent().find((m) => m.type === 'hook-result' && m.id === id);

  it('sends only data to the host and answers the host\'s check calls with the plugin\'s function', async () => {
    const api = await boot('background');
    const check = vi.fn(async (req: { segments: { id: string }[] }) => [{ segmentId: req.segments[0].id, offset: 0, length: 3, kind: 'spelling', message: 'Typo' }]);
    const { req, handle } = await registered(api, { id: 'lt', label: 'LT', kinds: ['spelling'], check });
    expect(req.args).toEqual([{ id: 'lt', label: 'LT', kinds: ['spelling'] }]);
    expect(handle.id).toBe('lt');

    post({ type: 'hook-invoke', id: 'h1', hookName: 'checker:lt', args: [{ segments: [{ id: 's1', text: 'teh' }] }] });
    await waitFor(() => expect(hookResult('h1')).toBeDefined());
    expect(hookResult('h1')).toMatchObject({ ok: true, result: [{ segmentId: 's1', kind: 'spelling' }] });
    expect(check).toHaveBeenCalledTimes(1);
  }, 30_000);

  it('refuses in a slot frame', async () => {
    const api = await boot('slot');
    await expect(api.composer.registerChecker({ id: 'lt', label: 'LT', kinds: ['spelling'], check: () => [] })).rejects.toThrow('not from a slot');
    expect(requests('composer.registerChecker')).toHaveLength(0);
  }, 30_000);

  it('needs a check function unless the checker is on demand', async () => {
    const api = await boot('background');
    await expect(api.composer.registerChecker({ id: 'lt', label: 'LT', kinds: ['spelling'] })).rejects.toThrow('check must be a function');
  }, 30_000);

  it('answers the host with a failure when the check throws something that is no Error', async () => {
    const api = await boot('background');
    await registered(api, {
      id: 'lt', label: 'LT', kinds: ['spelling'],
      check: (req: { segments: { id: string }[] }) => { if (req.segments[0].id === 'sync') throw undefined; return Promise.reject(null); },
    });

    post({ type: 'hook-invoke', id: 'h-sync', hookName: 'checker:lt', args: [{ segments: [{ id: 'sync', text: 'x' }] }] });
    post({ type: 'hook-invoke', id: 'h-async', hookName: 'checker:lt', args: [{ segments: [{ id: 'async', text: 'x' }] }] });
    await waitFor(() => expect(sent().filter((m) => m.type === 'hook-result').map((m) => m.id).sort()).toEqual(['h-async', 'h-sync']));
    expect(hookResult('h-sync')).toMatchObject({ ok: false, error: 'undefined' });
    expect(hookResult('h-async')).toMatchObject({ ok: false, error: 'null' });
  }, 30_000);
});

// api.http.eventSource inside the sandbox: the plugin's callbacks stay in
// its frame, the host is asked once, and what the host posts for the
// subscription reaches the callbacks until it is closed.
describe('eventSource in the sandbox', () => {
  interface Source { close(): void }
  type EventSourceApi = { http: { eventSource(url: string, init: unknown): Promise<Source> } };

  async function boot(): Promise<EventSourceApi> {
    await mountRuntime();
    post(backgroundInit('calls', 'module.exports = { activate: function (api) { globalThis.__pluginApi = api; } };',
      { permissions: ['http:fetch'], httpOrigins: ['https://api.example.com'] }, 'untrusted'));
    await waitFor(() => expect(g.__pluginApi).toBeDefined(), { timeout: 20_000 });
    return g.__pluginApi as EventSourceApi;
  }

  it('asks the host once and hands its events to the plugin until closed', async () => {
    const api = await boot();
    const onEvent = vi.fn();
    const onOpen = vi.fn();
    const onError = vi.fn();
    const opening = api.http.eventSource('https://api.example.com/events', { headers: { Authorization: 'Bearer t' }, onEvent, onOpen, onError });
    await waitFor(() => expect(requests('http.openEventStream')).toHaveLength(1));
    const req = requests('http.openEventStream')[0];
    const { streamId } = req.args[1] as { streamId: string };
    // Only data crosses to the host: the address, the headers, the id.
    expect(req.args).toEqual(['https://api.example.com/events', { headers: { Authorization: 'Bearer t' }, streamId }]);
    post({ type: 'api-response', id: req.id, ok: true });
    const source = await opening;

    post({ type: 'event-stream', streamId, event: { kind: 'open' } });
    post({ type: 'event-stream', streamId, event: { kind: 'event', type: 'ringing', data: '[1]', lastEventId: '4' } });
    post({ type: 'event-stream', streamId, event: { kind: 'error', message: 'connection reset', closed: false } });
    post({ type: 'event-stream', streamId: 'someoneelses', event: { kind: 'event', type: 'x', data: 'no', lastEventId: '' } });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onEvent.mock.calls).toEqual([[{ type: 'ringing', data: '[1]', lastEventId: '4' }]]);
    expect(onError.mock.calls).toEqual([[{ message: 'connection reset', closed: false }]]);

    source.close();
    source.close();
    expect(requests('http.closeEventStream').map((m) => m.args)).toEqual([[streamId]]);
    post({ type: 'event-stream', streamId, event: { kind: 'event', type: 'ringing', data: '[]', lastEventId: '' } });
    expect(onEvent).toHaveBeenCalledTimes(1);
  }, 30_000);

  it('rejects when the host refuses, and forgets a subscription the host gave up', async () => {
    const api = await boot();
    const refused = api.http.eventSource('https://evil.example/events', { onEvent: () => {} });
    await waitFor(() => expect(requests('http.openEventStream')).toHaveLength(1));
    post({ type: 'api-response', id: requests('http.openEventStream')[0].id, ok: false, error: 'Origin https://evil.example not in plugin httpOrigins allowlist' });
    await expect(refused).rejects.toThrow(/not in plugin httpOrigins/);

    const onEvent = vi.fn();
    const onError = vi.fn();
    const opening = api.http.eventSource('https://api.example.com/events', { onEvent, onError });
    await waitFor(() => expect(requests('http.openEventStream')).toHaveLength(2));
    const req = requests('http.openEventStream')[1];
    const { streamId } = req.args[1] as { streamId: string };
    post({ type: 'api-response', id: req.id, ok: true });
    const source = await opening;
    post({ type: 'event-stream', streamId, event: { kind: 'error', message: 'The server answered 401', status: 401, closed: true } });
    expect(onError.mock.calls).toEqual([[{ message: 'The server answered 401', status: 401, closed: true }]]);
    post({ type: 'event-stream', streamId, event: { kind: 'event', type: 'x', data: 'late', lastEventId: '' } });
    expect(onEvent).not.toHaveBeenCalled();
    // Nothing left to close on the host.
    source.close();
    expect(requests('http.closeEventStream')).toHaveLength(0);
  }, 30_000);

  it('needs an onEvent function', async () => {
    const api = await boot();
    await expect(api.http.eventSource('https://api.example.com/events', {})).rejects.toThrow('onEvent must be a function');
    expect(requests('http.openEventStream')).toHaveLength(0);
  }, 30_000);
});

describe('proxy.fetch in the sandbox', () => {
  it('sends nothing with a signal that is already aborted', async () => {
    await mountRuntime();
    post(backgroundInit('cloud', 'module.exports = { activate: function (api) { globalThis.__pluginApi = api; } };', { permissions: ['http:proxy'] }));
    await waitFor(() => expect(g.__pluginApi).toBeDefined(), { timeout: 20_000 });
    const api = g.__pluginApi as { proxy: { fetch(credential: string, url: string, init: unknown): Promise<unknown> } };
    await expect(api.proxy.fetch('cloud', 'https://cloud.example/x', { signal: AbortSignal.abort() })).rejects.toThrow('cancelled');
    expect(requests('proxy.fetch')).toHaveLength(0);
  }, 30_000);
});

// api.storage.onChange: every frame of a plugin, and its background, hears
// when one of its keys changes (the host side is in plugin-host-api-calls.test.ts).
describe('api.storage.onChange in the runtime', () => {
  it('calls listeners for their key, their prefix, or every key, until unsubscribed', async () => {
    await mountRuntime();
    post(backgroundInit('notes', 'module.exports = { activate: function (api) { globalThis.__api = api; } };'));
    await waitFor(() => expect(g.__api).toBeDefined());
    const api = g.__api as { storage: { onChange: (...args: unknown[]) => () => void } };
    const exact: unknown[] = [];
    const prefixed: unknown[] = [];
    const all: unknown[] = [];
    const stop = api.storage.onChange('draft', (c: unknown) => exact.push(c));
    api.storage.onChange({ prefix: 'note:' }, (c: unknown) => prefixed.push(c));
    api.storage.onChange((c: unknown) => all.push(c));

    post({ type: 'storage-change', key: 'draft', value: 'x', removed: false });
    post({ type: 'storage-change', key: 'note:1', value: null, removed: true });
    stop();
    post({ type: 'storage-change', key: 'draft', value: 'y', removed: false });

    expect(exact).toEqual([{ key: 'draft', value: 'x', removed: false }]);
    expect(prefixed).toEqual([{ key: 'note:1', value: null, removed: true }]);
    expect(all).toHaveLength(3);
  }, 30_000);
});

describe('api.ui.closePage in the runtime', () => {
  it('forwards ui.closePage with pageId and resolves to undefined', async () => {
    await mountRuntime();
    post(backgroundInit('erp', 'module.exports = { activate: function (api) { globalThis.__pluginApi = api; } };', { permissions: ['ui:app-page'] }));
    await waitFor(() => expect(g.__pluginApi).toBeDefined(), { timeout: 20_000 });
    const api = g.__pluginApi as { ui: { closePage(pageId: string): Promise<void> } };
    const closing = api.ui.closePage('loader');
    await waitFor(() => expect(requests('ui.closePage')).toHaveLength(1));
    const req = requests('ui.closePage')[0];
    expect(req.args).toEqual(['loader']);
    post({ type: 'api-response', id: req.id, ok: true, result: undefined });
    await expect(closing).resolves.toBeUndefined();
  }, 30_000);
});
