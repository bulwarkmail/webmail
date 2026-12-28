/**
 * The host side of plugin frames (host-bridge.ts): the origin a frame's
 * messages must come from, the init it boots with, its size, theme and
 * place on the page, a parked (kept) slot frame, and a background frame's
 * hooks and shouldShow.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import type { InstalledPlugin, SlotName } from '../plugin-types';

vi.mock('../plugin-sandbox/host-api', () => ({
  dispatchApiCall: vi.fn(async () => 'ok'),
}));

import { createBackgroundInstance, createSlotInstance, SHOULD_SHOW_ANSWER_MS, type SandboxInstance } from '../plugin-sandbox/host-bridge';
import { dispatchApiCall } from '../plugin-sandbox/host-api';
import { HookNoAnswerError } from '../plugin-hook-bus';
import { FRAME_ESCAPE_EVENT } from '../plugin-sandbox/frame-escape';
import { onFrameActivity } from '../session-policy/frame-activity';
import { makePlugin } from './helpers/plugin';

const plugin = () => makePlugin('p1');

function postFrom(source: Window | null, origin: string, data: unknown) {
  window.dispatchEvent(new MessageEvent('message', { data, origin, source }));
}

/** A message from a frame's own null-origin document. */
function post(source: Window | null, data: unknown) {
  postFrom(source, 'null', data);
}

/** The microphone, camera, screen and full screen turned off by name: plugin-frame-features.test.ts. */
const FEATURES_OFF = "microphone 'none'; camera 'none'; display-capture 'none'; fullscreen 'none'";

const instances: Array<{ destroy(): void }> = [];
afterEach(() => {
  for (const i of instances.splice(0)) i.destroy();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

/** The frame answers init: its hooks and slots are in place. */
function booted<T extends { iframe: HTMLIFrameElement }>(inst: T): T {
  postFrom(inst.iframe.contentWindow, 'null', { type: 'init-done', hooks: [], slots: [], shortcuts: [] });
  return inst;
}

describe('a build that pins its plugin signing keys', () => {
  it.each([[Buffer.alloc(32, 7).toString('base64'), true], ['', undefined]])('tells a frame that checks a signature (%j)', async (pin, told) => {
    vi.stubEnv('NEXT_PUBLIC_PLUGIN_SIGNING_KEYS', pin);
    const inst = createBackgroundInstance({ plugin: plugin(), code: '', locale: 'en', tier: 'untrusted', codeSignatures: [{ alg: 'ed25519', signature: 'x' }] });
    instances.push(inst);
    const sent = vi.spyOn(inst.iframe.contentWindow!, 'postMessage');
    postFrom(inst.iframe.contentWindow, 'null', { type: 'sandbox-ready' });
    vi.unstubAllEnvs();
    await new Promise((r) => setTimeout(r, 0));

    const init = sent.mock.calls.map(([msg]) => msg as { type: string; payload?: { signingKeysPinned?: boolean } }).find((m) => m.type === 'init');
    expect(init?.payload).toBeDefined();
    expect(init?.payload?.signingKeysPinned).toBe(told);
  });
});

describe('host bridge origin pin for untrusted sandboxes', () => {
  it('answers API requests from the null-origin sandbox document', async () => {
    const inst = createBackgroundInstance({ plugin: plugin(), code: '', locale: 'en', tier: 'untrusted' });
    instances.push(inst);

    postFrom(inst.iframe.contentWindow, 'null', { type: 'api-request', id: '1', method: 'storage.keys', args: [] });
    await new Promise((r) => setTimeout(r, 0));

    expect(dispatchApiCall).toHaveBeenCalledTimes(1);
  });

  it('ignores the same frame once it has navigated to another origin', async () => {
    // A sandboxed frame may navigate itself. The page it lands on is no
    // longer under the sandbox CSP, so it must not inherit the RPC channel.
    const inst = createBackgroundInstance({ plugin: plugin(), code: '', locale: 'en', tier: 'untrusted' });
    instances.push(inst);

    postFrom(inst.iframe.contentWindow, 'https://attacker.example', { type: 'api-request', id: '1', method: 'storage.keys', args: [] });
    await new Promise((r) => setTimeout(r, 0));

    expect(dispatchApiCall).not.toHaveBeenCalled();
  });

  it('tears the frame down once it loads a second document', async () => {
    // The host posts hook payloads with targetOrigin '*'; after the sandbox
    // navigates itself, whatever page it shows must not keep receiving them.
    const inst = createBackgroundInstance({ plugin: plugin(), code: '', locale: 'en', tier: 'untrusted' });
    instances.push(inst);
    const frame = inst.iframe;
    frame.dispatchEvent(new Event('load')); // the sandbox document
    expect(frame.isConnected).toBe(true);

    frame.dispatchEvent(new Event('load')); // some other page
    expect(frame.isConnected).toBe(false);
    await expect(inst.initPromise).rejects.toThrow(/navigated away/);
    postFrom(frame.contentWindow, 'null', { type: 'api-request', id: '1', method: 'storage.keys', args: [] });
    await new Promise((r) => setTimeout(r, 0));
    expect(dispatchApiCall).not.toHaveBeenCalled();
  });
});

describe('init payload settings', () => {
  it('hands a new iframe the settings with defaults filled in', async () => {
    const p = {
      ...plugin(),
      settings: { size: 64 },
      settingsSchema: {
        size: { type: 'number' as const, label: 'Size', default: 160 },
        mode: { type: 'select' as const, label: 'Mode', default: 'auto', options: ['auto', 'manual'] },
      },
    };
    const inst = createBackgroundInstance({ plugin: p, code: '', locale: 'en', tier: 'untrusted' });
    instances.push(inst);
    const sent = vi.spyOn(inst.iframe.contentWindow!, 'postMessage');

    postFrom(inst.iframe.contentWindow, 'null', { type: 'sandbox-ready' });
    await new Promise((r) => setTimeout(r, 0));

    const init = sent.mock.calls.map(([msg]) => msg as { type: string; payload?: { manifest: { settings: unknown } } }).find((m) => m.type === 'init');
    expect(init?.payload?.manifest.settings).toEqual({ size: 64, mode: 'auto' });
  });
});

describe('slot sizing', () => {
  function slot(name: 'email-banner' | 'composer-toolbar') {
    const onResize = vi.fn();
    const inst = createSlotInstance({
      plugin: plugin(), slot: name, code: '', locale: 'en', tier: 'untrusted', extraProps: {},
      hostContainer: document.body, onResize,
    });
    instances.push(inst);
    return { inst, onResize };
  }

  it('ignores a height that is not a number and caps a huge one', async () => {
    const { inst, onResize } = slot('email-banner');
    postFrom(inst.iframe.contentWindow, 'null', { type: 'slot-resize', height: Number.NaN });
    postFrom(inst.iframe.contentWindow, 'null', { type: 'slot-resize', height: 1e9 });
    await new Promise((r) => setTimeout(r, 0));

    expect(onResize).toHaveBeenCalledTimes(1);
    // The reader's banners stop at 400 px (slot-layout.ts).
    expect(inst.iframe.style.height).toBe('400px');
  });

  it('sizes a toolbar slot to the width of its content', async () => {
    // A toolbar slot's iframe used to get no width in the composer's
    // button row and squeezed its content to one letter per line.
    const { inst, onResize } = slot('composer-toolbar');
    postFrom(inst.iframe.contentWindow, 'null', { type: 'slot-resize', height: 32, width: 120 });
    await new Promise((r) => setTimeout(r, 0));

    expect(inst.iframe.style.width).toBe('120px');
    expect(onResize).toHaveBeenCalledWith(32, 120);
  });

  it('keeps a block slot at full width whatever it reports', async () => {
    const { inst } = slot('email-banner');
    postFrom(inst.iframe.contentWindow, 'null', { type: 'slot-resize', height: 40, width: 120 });
    await new Promise((r) => setTimeout(r, 0));

    expect(inst.iframe.style.width).toBe('100%');
  });
});

describe('Escape inside a slot frame', () => {
  const inFrame = (wrapperAttr?: string) => {
    const wrapper = document.createElement('div');
    if (wrapperAttr) wrapper.setAttribute(wrapperAttr, 'p1');
    document.body.appendChild(wrapper);
    const inst = createSlotInstance({
      plugin: plugin(), slot: 'plugin-dialog', code: '', locale: 'en', tier: 'untrusted', extraProps: {}, hostContainer: wrapper, onResize: () => {},
    });
    instances.push(inst);
    const keys: string[] = [];
    const onKey = (e: KeyboardEvent) => { keys.push(e.key); };
    document.addEventListener('keydown', onKey, true);
    postFrom(inst.iframe.contentWindow, 'null', { type: 'frame-escape' });
    document.removeEventListener('keydown', onKey, true);
    wrapper.remove();
    return keys;
  };

  it('reaches the host dialog when the frame is one', () => {
    expect(inFrame('data-plugin-dialog')).toEqual(['Escape']);
    expect(inFrame('data-plugin-dialog-popover')).toEqual(['Escape']);
  });
});

describe('shouldShow context', () => {
  it('leaves host callbacks out instead of failing to post them', async () => {
    const inst = booted(createBackgroundInstance({ plugin: plugin(), code: '', locale: 'en', tier: 'untrusted' }));
    instances.push(inst);
    const sent = vi.spyOn(inst.iframe.contentWindow!, 'postMessage');

    void inst.evaluateShouldShow('composer-attachment-source', { onAttach: () => {}, nested: { cb: () => {}, n: 1 } });

    const msg = sent.mock.calls.map(([m]) => m as { type: string; context?: unknown }).find((m) => m.type === 'slot-should-show');
    expect(msg?.context).toEqual({ deviceType: 'desktop', nested: { n: 1 } });
  });

  it('tells every slot which device the app is laid out for, unless the slot says it itself', async () => {
    const { useUIStore } = await import('@/stores/ui-store');
    const inst = booted(createBackgroundInstance({ plugin: plugin(), code: '', locale: 'en', tier: 'untrusted' }));
    instances.push(inst);
    const sent = vi.spyOn(inst.iframe.contentWindow!, 'postMessage');
    useUIStore.setState({ isMobile: true, isCompact: false });
    try {
      void inst.evaluateShouldShow('sidebar-widget', {});
      void inst.evaluateShouldShow('email-banner', { deviceType: 'tablet' });
      void inst.evaluateShouldShow('settings-section', undefined);
      const contexts = sent.mock.calls.map(([m]) => m as { type: string; context?: unknown }).filter((m) => m.type === 'slot-should-show').map((m) => m.context);
      expect(contexts).toEqual([{ deviceType: 'mobile' }, { deviceType: 'tablet' }, { deviceType: 'mobile' }]);
    } finally {
      useUIStore.setState({ isMobile: false, isCompact: false });
    }
  });
});

describe('host bookkeeping', () => {
  it('fails a hook call whose arguments cannot be sent, without keeping it pending', async () => {
    const inst = booted(createBackgroundInstance({ plugin: plugin(), code: '', locale: 'en', tier: 'untrusted' }));
    instances.push(inst);
    vi.spyOn(inst.iframe.contentWindow!, 'postMessage').mockImplementation(() => { throw new DOMException('no clone', 'DataCloneError'); });

    await expect(inst.invokeHook('onEmailOpen', [() => {}])).rejects.toThrow(/no clone/);
    expect((inst as unknown as { pendingHookInvokes: Map<string, unknown> }).pendingHookInvokes.size).toBe(0);
  });

  it('drops callbacks of props that were replaced', () => {
    const inst = createSlotInstance({
      plugin: plugin(), slot: 'email-banner', code: '', locale: 'en', tier: 'untrusted', extraProps: { a: () => 1 },
      hostContainer: document.body, onResize: () => {},
    });
    instances.push(inst);
    const table = (inst as unknown as { callbackTable: Map<string, unknown> }).callbackTable;

    for (let i = 0; i < 50; i++) inst.updateProps({ onAttach: () => i });

    expect(table.size).toBe(1);
  });

  it('boots a slot with the props updated before init, whose callbacks still answer', async () => {
    // The update used to drop the callbacks init was still going to carry,
    // so the slot's first call got "unknown callback" (#1266).
    const inst = createSlotInstance({
      plugin: plugin(), slot: 'calendar-event-actions', code: '', locale: 'en', tier: 'untrusted',
      extraProps: { setVirtualLocation: () => 'old' }, hostContainer: document.body, onResize: () => {},
    });
    instances.push(inst);
    const sent = vi.spyOn(inst.iframe.contentWindow!, 'postMessage');
    inst.updateProps({ setVirtualLocation: () => 'new' });

    postFrom(inst.iframe.contentWindow, 'null', { type: 'sandbox-ready' });
    await new Promise((r) => setTimeout(r, 0));
    type Msg = { type: string; payload?: { extraProps: { setVirtualLocation: { __pluginCallback: string } } } };
    const messages = () => sent.mock.calls.map(([m]) => m as Msg);
    const callbackId = messages().find((m) => m.type === 'init')!.payload!.extraProps.setVirtualLocation.__pluginCallback;
    postFrom(inst.iframe.contentWindow, 'null', { type: 'callback-invoke', id: 'c1', callbackId, args: [] });
    await new Promise((r) => setTimeout(r, 0));

    expect(messages().find((m) => m.type === 'callback-response')).toEqual({ type: 'callback-response', id: 'c1', ok: true, result: 'new' });
    expect(messages().map((m) => m.type)).not.toContain('props-update');
  });
});

describe('plugin frame permissions', () => {
  it('may write to the clipboard and use forms, nothing more', () => {
    const inst = createBackgroundInstance({ plugin: plugin(), code: '', locale: 'en', tier: 'untrusted' });
    try {
      expect(inst.iframe.getAttribute('allow')).toBe(`clipboard-write; ${FEATURES_OFF}`);
      expect(inst.iframe.getAttribute('sandbox')?.split(' ').sort()).toEqual(
        process.env.NODE_ENV === 'development' ? ['allow-same-origin', 'allow-scripts'] : ['allow-forms', 'allow-scripts'],
      );
    } finally {
      inst.destroy();
    }
  });
});

describe('plugin frame color scheme', () => {
  // A frame whose document says dark while the iframe element says light (or
  // the other way round) gets an opaque canvas from the browser: a white
  // panel in a dark page.
  function slot() {
    const inst = createSlotInstance({
      plugin: plugin(), slot: 'plugin-dialog', code: '', locale: 'en', tier: 'untrusted', extraProps: {},
      hostContainer: document.body, onResize: () => {},
    });
    instances.push(inst);
    return inst;
  }

  it('starts with the color-scheme of the theme the frame boots with', async () => {
    document.documentElement.classList.add('dark');
    try {
      expect(slot().iframe.style.colorScheme).toBe('dark');
    } finally {
      document.documentElement.classList.remove('dark');
      // Let the page-theme watcher settle before the next test's frames.
      await new Promise((r) => setTimeout(r, 50));
    }
  });

  it('keeps a slot frame hidden until it has booted with the theme', () => {
    // Before init the document (about:blank, then the bare sandbox page)
    // declares no color-scheme, so a dark-theme panel showed white.
    const inst = slot();
    expect(inst.iframe.style.visibility).toBe('hidden');
    postFrom(inst.iframe.contentWindow, 'null', { type: 'sandbox-ready' });
    expect(inst.iframe.style.visibility).toBe('hidden');
    postFrom(inst.iframe.contentWindow, 'null', { type: 'init-done', hooks: [], slots: [], shortcuts: [] });
    expect(inst.iframe.style.visibility).toBe('');
  });

  it('does not hide background frames', () => {
    const inst = createBackgroundInstance({ plugin: plugin(), code: '', locale: 'en', tier: 'untrusted' });
    instances.push(inst);
    expect(inst.iframe.style.visibility).toBe('');
  });

  it('boots with a theme that changed before the frame was ready', async () => {
    const inst = slot();
    const sent: unknown[] = [];
    vi.spyOn(inst.iframe.contentWindow!, 'postMessage').mockImplementation((msg: unknown) => { sent.push(msg); });
    inst.setTheme({ dark: true, fontFamily: 'sans-serif', vars: {} });
    expect(inst.iframe.style.colorScheme).toBe('dark');

    postFrom(inst.iframe.contentWindow, 'null', { type: 'sandbox-ready' });
    await new Promise((r) => setTimeout(r, 0));
    const init = sent.find((m) => (m as { type: string }).type === 'init') as { payload: { theme: { dark: boolean } } };
    expect(init.payload.theme.dark).toBe(true);
    expect(sent.some((m) => (m as { type: string }).type === 'theme-change')).toBe(false);
  });

  it('switches the element only once the frame has applied a theme change', async () => {
    const inst = slot();
    vi.spyOn(inst.iframe.contentWindow!, 'postMessage').mockImplementation(() => {});
    postFrom(inst.iframe.contentWindow, 'null', { type: 'sandbox-ready' });
    await new Promise((r) => setTimeout(r, 0));
    postFrom(inst.iframe.contentWindow, 'null', { type: 'init-done', hooks: [], slots: [], shortcuts: [] });
    expect(inst.iframe.style.colorScheme).toBe('light');

    inst.setTheme({ dark: true, fontFamily: 'sans-serif', vars: {} });
    // The frame's document is still light: a dark element now means white.
    expect(inst.iframe.style.colorScheme).toBe('light');
    postFrom(inst.iframe.contentWindow, 'null', { type: 'theme-applied', dark: true });
    expect(inst.iframe.style.colorScheme).toBe('dark');
  });
});

describe('plugin frames follow the page theme', () => {
  // The theme can change without the theme store: settings synced from the
  // server after load, a custom theme's stylesheet. Frames must follow what
  // the page shows, or a dark page gets light frames.
  it('pushes the new theme to open frames when the page root turns dark', async () => {
    const inst = createSlotInstance({
      plugin: plugin(), slot: 'plugin-dialog', code: '', locale: 'en', tier: 'untrusted', extraProps: {},
      hostContainer: document.body, onResize: () => {},
    });
    instances.push(inst);
    expect(inst.iframe.style.colorScheme).toBe('light');
    document.documentElement.classList.add('dark');
    try {
      await new Promise((r) => setTimeout(r, 50));
      expect(inst.iframe.style.colorScheme).toBe('dark');
    } finally {
      document.documentElement.classList.remove('dark');
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(inst.iframe.style.colorScheme).toBe('light');
  });
});

describe('plugin translations in frames', () => {
  const locales = {
    en: { hello: 'Hello' },
    de: { hello: 'Hallo' },
    fr: { hello: 'Bonjour' },
    ja: { hello: 'こんにちは' },
  };

  it('sends a frame only the tables of its locale, and the next ones with a locale change', async () => {
    const inst = createSlotInstance({
      plugin: { ...plugin(), locales }, slot: 'plugin-dialog', code: '', locale: 'de', tier: 'untrusted', extraProps: {},
      hostContainer: document.body, onResize: () => {},
    });
    instances.push(inst);
    const sent: Array<Record<string, unknown>> = [];
    vi.spyOn(inst.iframe.contentWindow!, 'postMessage').mockImplementation((msg: unknown) => { sent.push(msg as Record<string, unknown>); });
    postFrom(inst.iframe.contentWindow, 'null', { type: 'sandbox-ready' });
    await new Promise((r) => setTimeout(r, 0));

    const init = sent.find((m) => m.type === 'init') as { payload: { manifest: { locales: Record<string, unknown> } } };
    expect(Object.keys(init.payload.manifest.locales).sort()).toEqual(['de', 'en']);

    inst.setLocale('fr');
    const change = sent.find((m) => m.type === 'locale-change') as { locale: string; locales: Record<string, unknown> };
    expect(change.locale).toBe('fr');
    expect(change.locales).toEqual({ fr: { hello: 'Bonjour' }, en: { hello: 'Hello' } });
  });

  it('does the same for background frames', async () => {
    const inst = createBackgroundInstance({ plugin: { ...plugin(), locales }, code: '', locale: 'ja', tier: 'untrusted' });
    instances.push(inst);
    const sent: Array<Record<string, unknown>> = [];
    vi.spyOn(inst.iframe.contentWindow!, 'postMessage').mockImplementation((msg: unknown) => { sent.push(msg as Record<string, unknown>); });
    postFrom(inst.iframe.contentWindow, 'null', { type: 'sandbox-ready' });
    await new Promise((r) => setTimeout(r, 0));

    const init = sent.find((m) => m.type === 'init') as { payload: { manifest: { locales: Record<string, unknown> } } };
    expect(Object.keys(init.payload.manifest.locales).sort()).toEqual(['en', 'ja']);
  });
});

describe('a composer send the frame answers after the host stopped waiting', () => {
  it('still says when the handler is done, or the frame is gone', async () => {
    const lateAnswer = async (end: (inst: ReturnType<typeof createBackgroundInstance>, id: string) => void) => {
      const inst = createBackgroundInstance({ plugin: plugin(), code: '', locale: 'en', tier: 'untrusted' });
      instances.push(inst);
      const sent: Array<{ type: string; id?: string }> = [];
      vi.spyOn(inst.iframe.contentWindow!, 'postMessage').mockImplementation((m: unknown) => { sent.push(m as { type: string }); });
      booted(inst);
      await inst.initPromise;
      vi.useFakeTimers();
      try {
        const call = inst.invokeHook('onComposeSend', [{}]).catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(11 * 60_000);
        const error = await call as HookNoAnswerError;
        expect(error).toBeInstanceOf(HookNoAnswerError);
        let done = false;
        void error.answered.then(() => { done = true; });
        await vi.advanceTimersByTimeAsync(0);
        expect(done).toBe(false);
        end(inst, sent.find((m) => m.type === 'hook-invoke')!.id!);
        await vi.advanceTimersByTimeAsync(0);
        expect(done).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    };
    await lateAnswer((inst, id) => postFrom(inst.iframe.contentWindow, 'null', { type: 'hook-result', id, ok: true, result: false }));
    await lateAnswer((inst) => inst.destroy());
  });
});

describe('calls before the background frame has booted', () => {
  // A plugin offering the slots remembered from its last start is in the
  // registry while its frame boots; a message posted before init is lost.
  it('holds shouldShow and hook calls until init-done', async () => {
    const inst = createBackgroundInstance({ plugin: plugin(), code: '', locale: 'en', tier: 'untrusted' });
    instances.push(inst);
    const sent: Array<{ type: string; id?: string }> = [];
    vi.spyOn(inst.iframe.contentWindow!, 'postMessage').mockImplementation((m: unknown) => { sent.push(m as { type: string }); });

    const show = inst.evaluateShouldShow('email-banner', {});
    const hook = inst.invokeHook('onAction', [{ actionId: 'x' }]);
    await new Promise((r) => setTimeout(r, 0));
    expect(sent.filter((m) => m.type === 'slot-should-show' || m.type === 'hook-invoke')).toEqual([]);

    booted(inst);
    await new Promise((r) => setTimeout(r, 0));
    const ask = sent.find((m) => m.type === 'slot-should-show')!;
    const call = sent.find((m) => m.type === 'hook-invoke')!;
    postFrom(inst.iframe.contentWindow, 'null', { type: 'slot-should-show-result', id: ask.id, show: true });
    postFrom(inst.iframe.contentWindow, 'null', { type: 'hook-result', id: call.id, ok: true, result: 'done' });
    await expect(show).resolves.toBe(true);
    await expect(hook).resolves.toBe('done');
  });

  it('gives up on them when the frame is destroyed first', async () => {
    const inst = createBackgroundInstance({ plugin: plugin(), code: '', locale: 'en', tier: 'untrusted' });
    const show = inst.evaluateShouldShow('email-banner', {});
    const hook = inst.invokeHook('onAction', []);
    inst.destroy();

    await expect(show).resolves.toBe(false);
    await expect(hook).rejects.toThrow(/destroyed/);
    await expect(inst.initPromise).rejects.toThrow(/destroyed/);
    expect(inst.closed).toBe(true);
  });
});

describe('input in a frame', () => {
  /** sandbox-ready as the runtime posts it, with its activity port. */
  function ready(inst: { iframe: HTMLIFrameElement }, port: MessagePort): void {
    const ev = new MessageEvent('message', { data: { type: 'sandbox-ready' }, origin: 'null', source: inst.iframe.contentWindow });
    Object.defineProperty(ev, 'ports', { value: [port] });
    window.dispatchEvent(ev);
  }
  const delivered = () => new Promise((r) => setTimeout(r, 20));
  const channels: MessageChannel[] = [];
  afterEach(() => {
    for (const c of channels.splice(0)) { c.port1.close(); c.port2.close(); }
  });
  function channel(): MessageChannel {
    const c = new MessageChannel();
    channels.push(c);
    return c;
  }

  it('gives the keyboard back to the field in use when the runtime says a script took it, which is no activity of the user', async () => {
    const heard = vi.fn();
    const off = onFrameActivity(heard);
    const field = document.body.appendChild(document.createElement('textarea'));
    try {
      const inst = createSlotInstance({
        plugin: plugin(), slot: 'app-page', code: '', locale: 'en', tier: 'untrusted', extraProps: {},
        hostContainer: document.body, onResize: () => {},
      });
      instances.push(inst);
      const runtime = channel();
      ready(inst, runtime.port2);
      field.focus();
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'H', bubbles: true }));
      inst.iframe.tabIndex = 0;
      inst.iframe.focus();
      expect(document.activeElement).toBe(inst.iframe);
      runtime.port1.postMessage('script-focus');
      await vi.waitFor(() => expect(document.activeElement).toBe(field));
      expect(heard).not.toHaveBeenCalled();
    } finally {
      off();
      field.remove();
    }
  });

  it('counts for the idle timeout what the runtime reports through its port', async () => {
    const heard = vi.fn();
    const off = onFrameActivity(heard);
    try {
      const inst = createSlotInstance({
        plugin: plugin(), slot: 'app-page', code: '', locale: 'en', tier: 'untrusted', extraProps: {},
        hostContainer: document.body, onResize: () => {},
      });
      instances.push(inst);
      const runtime = channel();
      ready(inst, runtime.port2);
      runtime.port1.postMessage(null);
      await delivered();
      expect(heard).toHaveBeenCalledTimes(1);

      // A second sandbox-ready is not the runtime's: its port is ignored.
      const forged = channel();
      ready(inst, forged.port2);
      forged.port1.postMessage(null);
      await delivered();
      expect(heard).toHaveBeenCalledTimes(1);

      // Nor does a frame that is gone count.
      inst.destroy();
      runtime.port1.postMessage(null);
      await delivered();
      expect(heard).toHaveBeenCalledTimes(1);
    } finally {
      off();
    }
  });
});

// PLUGIN_FRAME_SUBDOMAIN (frame-origin.ts): a privileged frame loads from
// <label>.<webmail host>, so the browser keeps the webmail's scripts out of
// it. The bridge then talks to that origin and to no other.
describe('a privileged frame on the plugin origin', () => {
  const PLUGIN_ORIGIN = window.location.origin.replace('://', '://plugins.');

  async function privilegedFrame(label: string | null) {
    const { setPluginFrameLabel } = await import('../plugin-sandbox/frame-origin');
    setPluginFrameLabel(label);
    const inst = createBackgroundInstance({ plugin: plugin(), code: 'CODE', locale: 'en', tier: 'privileged' });
    instances.push(inst);
    return inst;
  }

  afterEach(async () => {
    const { setPluginFrameLabel } = await import('../plugin-sandbox/frame-origin');
    setPluginFrameLabel(null);
  });

  it('loads from the plugin origin, with WebAuthn passed down by name', async () => {
    const inst = await privilegedFrame('plugins');

    expect(inst.iframe.src).toBe(`${PLUGIN_ORIGIN}/plugin-sandbox-privileged`);
    expect(inst.iframe.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');
    expect(inst.iframe.getAttribute('allow')).toBe(`clipboard-write; publickey-credentials-get; publickey-credentials-create; ${FEATURES_OFF}`);
  });

  it('answers the frame posting from the plugin origin', async () => {
    const inst = await privilegedFrame('plugins');

    postFrom(inst.iframe.contentWindow, PLUGIN_ORIGIN, { type: 'api-request', id: '1', method: 'storage.keys', args: [] });
    await new Promise((r) => setTimeout(r, 0));

    expect(dispatchApiCall).toHaveBeenCalledTimes(1);
  });

  it.each([window.location.origin, 'null', 'https://attacker.example'])(
    'ignores the frame posting from %s', async (origin) => {
      const inst = await privilegedFrame('plugins');

      postFrom(inst.iframe.contentWindow, origin, { type: 'api-request', id: '1', method: 'storage.keys', args: [] });
      await new Promise((r) => setTimeout(r, 0));

      expect(dispatchApiCall).not.toHaveBeenCalled();
    },
  );

  it('sends the bundle to the plugin origin only', async () => {
    const inst = await privilegedFrame('plugins');
    const send = vi.spyOn(inst.iframe.contentWindow!, 'postMessage').mockImplementation(() => {});

    postFrom(inst.iframe.contentWindow, PLUGIN_ORIGIN, { type: 'sandbox-ready' });
    await new Promise((r) => setTimeout(r, 0));

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ type: 'init', payload: { code: 'CODE' } });
    expect(send.mock.calls[0][1]).toBe(PLUGIN_ORIGIN);
  });

  it('stays on the webmail origin while the setting is off', async () => {
    const inst = await privilegedFrame('');

    expect(inst.iframe.getAttribute('src')).toBe('/plugin-sandbox-privileged');
    expect(inst.iframe.getAttribute('allow')).toBe(`clipboard-write; ${FEATURES_OFF}`);
    postFrom(inst.iframe.contentWindow, window.location.origin, { type: 'api-request', id: '1', method: 'storage.keys', args: [] });
    await new Promise((r) => setTimeout(r, 0));
    expect(dispatchApiCall).toHaveBeenCalledTimes(1);
  });

  it('leaves the untrusted tier where it was', async () => {
    const { setPluginFrameLabel } = await import('../plugin-sandbox/frame-origin');
    setPluginFrameLabel('plugins');
    const inst = createBackgroundInstance({ plugin: plugin(), code: '', locale: 'en', tier: 'untrusted' });
    instances.push(inst);

    expect(inst.iframe.getAttribute('src')).toBe('/plugin-sandbox');
    expect(inst.iframe.getAttribute('allow')).toBe(`clipboard-write; ${FEATURES_OFF}`);
  });
});

async function startedBackground() {
  const bg = createBackgroundInstance({ plugin: plugin(), code: '', locale: 'en', tier: 'untrusted' });
  instances.push(bg);
  post(bg.iframe.contentWindow, { type: 'init-done', hooks: [], slots: [], shortcuts: [] });
  await bg.initPromise;
  return bg;
}

describe('shouldShow', () => {
  it('gives up on a background frame that never answers, and forgets the question', async () => {
    const bg = await startedBackground();
    vi.useFakeTimers();
    const answer = bg.evaluateShouldShow('email-banner', {});
    const result = expect(answer).rejects.toMatchObject({ code: 'should-show-timeout' });
    vi.advanceTimersByTime(SHOULD_SHOW_ANSWER_MS);
    await result;
    expect((bg as unknown as { pendingShouldShow: Map<string, unknown> }).pendingShouldShow.size).toBe(0);
  });
});

describe('a frame that starts during a change', () => {
  it.each(['slot', 'background'] as const)('boots a %s frame with the settings and language of the moment it starts', async (mode) => {
    const p = { ...plugin(), locales: { en: { hi: 'Hello' }, de: { hi: 'Hallo' } } };
    const inst = mode === 'slot'
      ? createSlotInstance({ plugin: p, slot: 'email-banner', code: '', locale: 'en', tier: 'untrusted', extraProps: {}, hostContainer: document.body, onResize: () => {} })
      : createBackgroundInstance({ plugin: p, code: '', locale: 'en', tier: 'untrusted' });
    instances.push(inst);
    const posted = vi.spyOn(inst.iframe.contentWindow!, 'postMessage');

    // Before the frame's runtime listens: these used to be posted and lost.
    inst.setSettings({ zone: 'Asia/Tokyo' });
    inst.setLocale('de', { locale: 'de', dateLocale: 'de', hour12: false, timeZone: 'Europe/Berlin', firstDayOfWeek: 1 });
    expect(posted).not.toHaveBeenCalled();

    post(inst.iframe.contentWindow, { type: 'sandbox-ready' });
    await vi.waitFor(() => expect(posted).toHaveBeenCalled());
    const init = posted.mock.calls[0][0] as { type: string; payload: { locale: string; regional: { timeZone: string }; manifest: { settings: Record<string, unknown>; locales: Record<string, unknown> } } };
    expect(init.type).toBe('init');
    expect(init.payload.manifest.settings).toEqual({ zone: 'Asia/Tokyo' });
    expect(init.payload.locale).toBe('de');
    expect(init.payload.regional.timeZone).toBe('Europe/Berlin');
    expect(init.payload.manifest.locales.de).toEqual({ hi: 'Hallo' });
  });
});

describe('frame marks', () => {
  it('marks each frame with its plugin and slot, whatever its title says', () => {
    const slot = createSlotInstance({ plugin: plugin(), slot: 'email-banner', code: '', locale: 'en', tier: 'untrusted', extraProps: {}, hostContainer: document.body, onResize: () => {} });
    const bg = createBackgroundInstance({ plugin: plugin(), code: '', locale: 'en', tier: 'untrusted' });
    instances.push(slot, bg);
    expect(slot.iframe.dataset).toMatchObject({ pluginFrame: 'p1', pluginFrameSlot: 'email-banner' });
    expect(bg.iframe.dataset).toMatchObject({ pluginFrame: 'p1', pluginFrameSlot: 'background' });
  });
});

describe('Escape in a frame outside a dialog', () => {
  it('reaches the panel around the frame as its own event, not as a key for the page', () => {
    const panel = document.createElement('div');
    document.body.appendChild(panel);
    const slot = createSlotInstance({
      plugin: plugin(), slot: 'side-panel', code: '', locale: 'en', tier: 'untrusted', extraProps: {},
      hostContainer: panel, onResize: () => {},
    });
    instances.push(slot);
    const onEscape = vi.fn();
    const onKey = vi.fn();
    panel.addEventListener(FRAME_ESCAPE_EVENT, onEscape);
    document.addEventListener('keydown', onKey);
    post(slot.iframe.contentWindow, { type: 'frame-escape' });
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(onKey).not.toHaveBeenCalled();
    document.removeEventListener('keydown', onKey);
    panel.remove();
  });
});

describe('a slot that fails to render', () => {
  it('tells the slot, which draws the line in its place', () => {
    const onSlotError = vi.fn();
    const slot = createSlotInstance({
      plugin: plugin(), slot: 'email-banner', code: '', locale: 'en', tier: 'untrusted', extraProps: {},
      hostContainer: document.body, onResize: () => {}, onSlotError,
    });
    instances.push(slot);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    post(slot.iframe.contentWindow, { type: 'slot-error', error: 'boom' });
    expect(onSlotError).toHaveBeenCalledWith('boom');
  });
});


describe('hooks of a background frame', () => {
  it('can be called once the frame has run the bundle, before activate() is done', async () => {
    const bg = createBackgroundInstance({ plugin: plugin(), code: '', locale: 'en', tier: 'untrusted' });
    instances.push(bg);
    const posted = vi.spyOn(bg.iframe.contentWindow!, 'postMessage');
    post(bg.iframe.contentWindow, { type: 'sandbox-ready' });
    const call = bg.invokeHook('onNewEmailReceived', [{ id: 'm1' }]);
    await new Promise((r) => setTimeout(r, 0));
    expect(posted.mock.calls.map(([m]) => (m as { type: string }).type)).not.toContain('hook-invoke');
    expect(bg.hooksReady).toBe(false);
    // The bundle ran; activate() still runs (no init-done).
    post(bg.iframe.contentWindow, { type: 'hooks-declared', hooks: ['onNewEmailReceived'] });
    await expect(bg.hooksDeclared).resolves.toEqual(['onNewEmailReceived']);
    expect(bg.hooksReady).toBe(true);
    await vi.waitFor(() => expect(posted.mock.calls.map(([m]) => m as { type: string; hookName?: string })).toContainEqual(expect.objectContaining({ type: 'hook-invoke', hookName: 'onNewEmailReceived' })));
    const id = (posted.mock.calls.map(([m]) => m as { type: string; id?: string }).find((m) => m.type === 'hook-invoke'))!.id;
    post(bg.iframe.contentWindow, { type: 'hook-result', id, ok: true, result: null });
    await expect(call).resolves.toBeNull();
  });
});

/**
 * Host side of a kept slot frame (frame-keeper.ts): parked, it gets nothing
 * new (no answers to its API calls, no callbacks of the place it was in, its
 * sizes and lists ignored); taken back, it gets the new props as a remount
 * and stays hidden until it says it has drawn them.
 */
async function startedSlot(onResize = vi.fn(), extraProps: Record<string, unknown> = {}) {
  const inst = createSlotInstance({ plugin: plugin(), slot: 'email-banner', code: '', locale: 'en', tier: 'untrusted', extraProps, hostContainer: document.body, onResize });
  instances.push(inst);
  post(inst.iframe.contentWindow, { type: 'sandbox-ready' });
  post(inst.iframe.contentWindow, { type: 'init-done', hooks: [], slots: [], shortcuts: [] });
  await inst.initPromise;
  return inst;
}

type Sent = { type: string; props?: Record<string, unknown>; remount?: number; id?: string };

describe('a parked slot frame', () => {
  it('is hidden, unmounted in the frame, and its sizes are ignored', async () => {
    const onResize = vi.fn();
    const inst = await startedSlot(onResize);
    const posted = vi.spyOn(inst.iframe.contentWindow!, 'postMessage');
    inst.park();
    expect(inst.iframe.style.visibility).toBe('hidden');
    expect((posted.mock.calls.at(-1)![0] as Sent).type).toBe('slot-park');
    post(inst.iframe.contentWindow, { type: 'slot-resize', height: 300 });
    expect(onResize).not.toHaveBeenCalled();
    expect(inst.iframe.style.height).not.toBe('300px');
  });

  it('gets no answer to an API call until it is shown again', async () => {
    const inst = await startedSlot();
    const posted = vi.spyOn(inst.iframe.contentWindow!, 'postMessage');
    inst.park();
    post(inst.iframe.contentWindow, { type: 'api-request', id: 'r1', method: 'email.get', args: ['m2'] });
    await new Promise((r) => setTimeout(r, 10));
    expect(dispatchApiCall).not.toHaveBeenCalled();
    expect(posted.mock.calls.map(([m]) => (m as Sent).type)).not.toContain('api-response');

    void inst.reuse({ label: 'next' }, { onResize: vi.fn() });
    await vi.waitFor(() => expect(posted.mock.calls.map(([m]) => m as Sent)).toContainEqual(expect.objectContaining({ type: 'api-response', id: 'r1' })));
  });

  // A parked frame's calls used to pile up without a limit (review L4).
  it('keeps at most 32 calls waiting and refuses the rest at once, in order', async () => {
    const inst = await startedSlot();
    const posted = vi.spyOn(inst.iframe.contentWindow!, 'postMessage');
    inst.park();
    for (let i = 0; i < 40; i++) post(inst.iframe.contentWindow, { type: 'api-request', id: `r${i}`, method: 'email.get', args: [] });
    const answers = () => posted.mock.calls.map(([m]) => m as Sent & { ok?: boolean; error?: string }).filter((m) => m.type === 'api-response');
    expect(answers().map((m) => m.id)).toEqual(['r32', 'r33', 'r34', 'r35', 'r36', 'r37', 'r38', 'r39']);
    expect(answers().every((m) => m.ok === false && /parked; at most 32 calls wait/.test(m.error ?? ''))).toBe(true);
    expect(dispatchApiCall).not.toHaveBeenCalled();

    void inst.reuse({ label: 'next' }, { onResize: vi.fn() });
    await vi.waitFor(() => expect(dispatchApiCall).toHaveBeenCalledTimes(32));
    await vi.waitFor(() => expect(answers().filter((m) => m.ok)).toHaveLength(32));
    expect(answers().filter((m) => m.ok).map((m) => m.id)).toEqual(Array.from({ length: 32 }, (_, i) => `r${i}`));
  });

  it('can no longer call the callbacks of the place it was in', async () => {
    const insert = vi.fn();
    const inst = await startedSlot(vi.fn(), { insert });
    const posted = vi.spyOn(inst.iframe.contentWindow!, 'postMessage');
    const callbackId = [...(inst as unknown as { callbackTable: Map<string, unknown> }).callbackTable.keys()][0];
    expect(callbackId).toBeTruthy();
    inst.park();
    post(inst.iframe.contentWindow, { type: 'callback-invoke', id: 'c1', callbackId, args: ['text'] });
    await new Promise((r) => setTimeout(r, 10));
    expect(insert).not.toHaveBeenCalled();
    expect(posted.mock.calls.map(([m]) => m as Sent)).toContainEqual(expect.objectContaining({ type: 'callback-response', id: 'c1', ok: false }));
  });

  it('is taken back with a remount of the new props and shows once it has drawn them', async () => {
    const inst = await startedSlot();
    inst.park();
    const posted = vi.spyOn(inst.iframe.contentWindow!, 'postMessage');
    const onResize = vi.fn();
    let drawn = false;
    void inst.reuse({ label: 'next' }, { onResize }).then(() => { drawn = true; });
    const update = posted.mock.calls.map(([m]) => m as Sent).find((m) => m.type === 'props-update')!;
    expect(update.props).toEqual({ label: 'next' });
    expect(typeof update.remount).toBe('number');
    expect(inst.iframe.style.visibility).toBe('hidden');

    // Its size first, then word that it has drawn: an old number doesn't count.
    post(inst.iframe.contentWindow, { type: 'slot-resize', height: 52 });
    expect(onResize).toHaveBeenCalledWith(52, undefined);
    post(inst.iframe.contentWindow, { type: 'props-drawn', seq: update.remount! - 1 });
    await new Promise((r) => setTimeout(r, 0));
    expect(inst.iframe.style.visibility).toBe('hidden');
    post(inst.iframe.contentWindow, { type: 'props-drawn', seq: update.remount });
    await vi.waitFor(() => expect(drawn).toBe(true));
    expect(inst.iframe.style.visibility).toBe('');
  });

  it('ignores props updates while parked', async () => {
    const inst = await startedSlot();
    inst.park();
    const posted = vi.spyOn(inst.iframe.contentWindow!, 'postMessage');
    inst.updateProps({ label: 'other message' });
    expect(posted).not.toHaveBeenCalled();
  });

  it('started ahead of need, stays hidden and parked after it has started', async () => {
    const onResize = vi.fn();
    const inst = createSlotInstance({ plugin: plugin(), slot: 'email-banner', code: '', locale: 'en', tier: 'untrusted', extraProps: {}, parked: true, hostContainer: document.body, onResize });
    instances.push(inst);
    post(inst.iframe.contentWindow, { type: 'sandbox-ready' });
    post(inst.iframe.contentWindow, { type: 'init-done', hooks: [], slots: [], shortcuts: [] });
    await inst.initPromise;
    expect(inst.iframe.style.visibility).toBe('hidden');
    post(inst.iframe.contentWindow, { type: 'slot-resize', height: 80 });
    expect(onResize).not.toHaveBeenCalled();
    post(inst.iframe.contentWindow, { type: 'api-request', id: 'r9', method: 'email.get', args: [] });
    await new Promise((r) => setTimeout(r, 10));
    expect(dispatchApiCall).not.toHaveBeenCalled();
  });
});

// A plugin's hidden background frame must not widen the page. Parked at
// left -9999px it made a right-to-left page (Arabic, Hebrew, Persian)
// 9999px wider on the left, with blank space to scroll into.
describe('the background frame', () => {
  it('sits in the page, invisible and out of the way, without a far-off position', () => {
    const inst = createBackgroundInstance({ plugin: plugin(), code: '', locale: 'en', tier: 'untrusted' });
    instances.push(inst);
    const { style } = inst.iframe;
    expect(style.position).toBe('fixed');
    expect(style.left).toBe('0px');
    expect(style.top).toBe('0px');
    expect(style.width).toBe('1px');
    expect(style.opacity).toBe('0');
    expect(style.pointerEvents).toBe('none');
    expect(inst.iframe.getAttribute('aria-hidden')).toBe('true');
    expect(inst.iframe.tabIndex).toBe(-1);
  });
});

// The `app-top-banner` slot is a banner across the top of every page. The app's pages are a column
// as tall as the window, so a banner taller than the window would leave nothing of the app on
// screen, Settings included. The rule: the top banner is at most 120 px tall, whatever height the
// plugin reports (a few lines of text). The banners in the reader and over the message list are at
// most 400 px; a plugin's own page and its dialog keep the general limit.
const TOP_BANNER_MAX = 120;
const READER_BANNER_MAX = 400;

function bannerPlugin(id = 'p1'): InstalledPlugin {
  return {
    id, name: 'P', version: '1.0.0', author: '', description: '', type: 'ui-extension',
    permissions: ['ui:app-top-banner', 'ui:app-page', 'ui:email-banner', 'ui:message-list'], entrypoint: 'index.js', enabled: true, status: 'running', settings: {},
  };
}

/** A started frame of `slot`, and what the host last told the page about its height. */
function frameOf(slot: SlotName, pluginId = 'p1'): { inst: SandboxInstance; told: () => number | null } {
  const container = document.createElement('div');
  document.body.appendChild(container);
  let told: number | null = null;
  const inst = createSlotInstance({
    plugin: bannerPlugin(pluginId), slot, code: '', locale: 'en', tier: 'untrusted', extraProps: {},
    hostContainer: container, onResize: (h) => { told = h; },
  });
  instances.push(inst);
  post(inst.iframe.contentWindow, { type: 'init-done', hooks: [], slots: [], shortcuts: [] });
  return { inst, told: () => told };
}

/** The frame of `slot` after the plugin reported `height`: what the host made the frame, and what it told the page. */
function reported(slot: SlotName, height: number): { frame: number; told: number | null } {
  const { inst, told } = frameOf(slot);
  post(inst.iframe.contentWindow, { type: 'slot-resize', height });
  return { frame: parseFloat(inst.iframe.style.height), told: told() };
}

describe('how tall a plugin\'s top banner may get', () => {
  it.each([2000, 121])('keeps the top banner to the limit when the plugin reports %i px', (height) => {
    const { frame, told } = reported('app-top-banner', height);
    expect(frame).toBeLessThanOrEqual(TOP_BANNER_MAX);
    expect(told).not.toBeNull();
    expect(told!).toBeLessThanOrEqual(TOP_BANNER_MAX);
  });

  // Control.
  it('shows a banner at the limit as it is', () => {
    const { frame, told } = reported('app-top-banner', TOP_BANNER_MAX);
    expect(frame).toBe(TOP_BANNER_MAX);
    expect(told).toBe(TOP_BANNER_MAX);
  });

  it('leaves a plugin\'s dialog frame as tall as it reports (up to the general limit)', () => {
    const { frame } = reported('plugin-dialog', 1800);
    expect(frame).toBe(1800);
  });

  it('lets a banner taller than the limit scroll inside its frame, with the scrollbar shown', () => {
    // impersonation-notice with both buttons needs 195 px at 390 px width and 275 px at 360.
    const { inst } = frameOf('app-top-banner');
    post(inst.iframe.contentWindow, { type: 'slot-resize', height: 275 });
    expect(parseFloat(inst.iframe.style.height)).toBe(TOP_BANNER_MAX);
    expect(inst.iframe.getAttribute('scrolling')).toBe('yes');
    // Once the content fits again, the frame scrolls only as it needs.
    post(inst.iframe.contentWindow, { type: 'slot-resize', height: 49 });
    expect(inst.iframe.getAttribute('scrolling')).toBe('auto');
  });
});

describe('how tall a banner in the reader or over the message list may get', () => {
  const slots: SlotName[] = ['reader-header', 'reader-below-subject', 'email-banner', 'reader-above-quote', 'message-list-header'];

  it.each(slots)('keeps %s to its limit', (slot) => {
    const { frame, told } = reported(slot, 2000);
    expect(frame).toBe(READER_BANNER_MAX);
    expect(told).toBe(READER_BANNER_MAX);
  });
});

// A slot iframe of 300x100 px; messages come from its own (null-origin) window.
function dropdownSlot() {
  const onFloatingDropdown = vi.fn();
  const inst = createSlotInstance({
    plugin: plugin(), slot: 'plugin-dialog', code: '', locale: 'en', tier: 'untrusted', extraProps: {},
    hostContainer: document.body, onResize: vi.fn(), onFloatingDropdown,
  });
  instances.push(inst);
  inst.iframe.getBoundingClientRect = () => ({ left: 0, top: 0, right: 300, bottom: 100, width: 300, height: 100, x: 0, y: 0, toJSON: () => ({}) });
  const post = (data: unknown) =>
    window.dispatchEvent(new MessageEvent('message', { data, origin: 'null', source: inst.iframe.contentWindow }));
  return { onFloatingDropdown, post };
}

const goodRect = { left: 10, top: 20, bottom: 50, width: 200, height: 30 };

describe('floating dropdown messages from a plugin', () => {
  it('passes a well-formed open message through', () => {
    const { onFloatingDropdown, post } = dropdownSlot();
    post({
      type: 'floating-dropdown-open', id: 'x-listbox', rect: goodRect,
      options: [{ value: 'a', label: 'A' }], selectedValues: [], highlightedIndex: 0,
    });
    expect(onFloatingDropdown).toHaveBeenCalledTimes(1);
    expect(onFloatingDropdown.mock.calls[0][0]).toMatchObject({ id: 'x-listbox', rect: goodRect, options: [{ value: 'a', label: 'A' }] });
  });

  it('drops an open message whose options are not a list, so the host never renders it', () => {
    const { onFloatingDropdown, post } = dropdownSlot();
    post({ type: 'floating-dropdown-open', id: 'x', rect: goodRect, options: 'boom', selectedValues: [], highlightedIndex: 0 });
    expect(onFloatingDropdown).not.toHaveBeenCalled();
  });

  it('keeps only options with string labels and fills in missing selectedValues', () => {
    const { onFloatingDropdown, post } = dropdownSlot();
    post({
      type: 'floating-dropdown-open', id: 'x', rect: goodRect, highlightedIndex: 0,
      options: [{ value: 'a', label: { $$typeof: 'x' } }, { value: 'b', label: 'B' }, null],
    });
    const msg = onFloatingDropdown.mock.calls[0][0];
    expect(msg.options).toEqual([{ value: 'b', label: 'B' }]);
    expect(msg.selectedValues).toEqual([]);
  });

  it('clamps the anchor rect to the plugin frame', () => {
    const { onFloatingDropdown, post } = dropdownSlot();
    post({
      type: 'floating-dropdown-open', id: 'x', options: [], selectedValues: [], highlightedIndex: -1,
      rect: { left: -900, top: 5000, bottom: 6000, width: 99999, height: 1000 },
    });
    expect(onFloatingDropdown.mock.calls[0][0].rect).toEqual({ left: 0, top: 100, bottom: 100, width: 300, height: 0 });
  });

  it('ignores a bad rect in an update but keeps the rest', () => {
    const { onFloatingDropdown, post } = dropdownSlot();
    post({ type: 'floating-dropdown-update', id: 'x', rect: { left: 'a' }, highlightedIndex: 2 });
    expect(onFloatingDropdown.mock.calls[0][0]).toEqual({ type: 'floating-dropdown-update', id: 'x', highlightedIndex: 2 });
  });
});
