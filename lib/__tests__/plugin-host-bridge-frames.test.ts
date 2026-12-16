/**
 * Host side of slot frames: a slot that fails says so, and a plugin that
 * never answers shouldShow doesn't leave the slot waiting for ever.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';

vi.mock('../plugin-sandbox/host-api', () => ({
  dispatchApiCall: vi.fn(async () => 'ok'),
}));

import { createBackgroundInstance, createSlotInstance, SHOULD_SHOW_ANSWER_MS } from '../plugin-sandbox/host-bridge';
import { FRAME_ESCAPE_EVENT } from '../plugin-sandbox/frame-escape';

function plugin(): InstalledPlugin {
  return {
    id: 'p1', name: 'Parcels', version: '1.0.0', author: '', description: '', type: 'hook',
    permissions: [], entrypoint: 'index.js', enabled: true, status: 'running', settings: {},
  };
}

function post(source: Window | null, data: unknown) {
  window.dispatchEvent(new MessageEvent('message', { data, origin: 'null', source }));
}

const instances: Array<{ destroy(): void }> = [];
afterEach(() => {
  for (const i of instances.splice(0)) i.destroy();
  vi.useRealTimers();
  vi.restoreAllMocks();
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

  it('still takes an answer that comes in time', async () => {
    const bg = await startedBackground();
    const posted = vi.spyOn(bg.iframe.contentWindow!, 'postMessage');
    const answer = bg.evaluateShouldShow('email-banner', {});
    const id = (posted.mock.calls.at(-1)![0] as { id: string }).id;
    post(bg.iframe.contentWindow, { type: 'slot-should-show-result', id, show: true });
    await expect(answer).resolves.toBe(true);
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
