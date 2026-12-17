/**
 * Host side of a kept slot frame (frame-keeper.ts): parked, it gets nothing
 * new (no answers to its API calls, no callbacks of the place it was in, its
 * sizes and lists ignored); taken back, it gets the new props as a remount
 * and stays hidden until it says it has drawn them.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';

const dispatchApiCall = vi.fn(async () => 'mail of the next message');
vi.mock('../plugin-sandbox/host-api', () => ({
  dispatchApiCall: (...args: unknown[]) => dispatchApiCall(...(args as [])),
}));

import { createSlotInstance } from '../plugin-sandbox/host-bridge';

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
  vi.restoreAllMocks();
  dispatchApiCall.mockClear();
});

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
    expect(inst.isParked).toBe(true);
    expect(inst.iframe.style.visibility).toBe('hidden');
    post(inst.iframe.contentWindow, { type: 'slot-resize', height: 80 });
    expect(onResize).not.toHaveBeenCalled();
    post(inst.iframe.contentWindow, { type: 'api-request', id: 'r9', method: 'email.get', args: [] });
    await new Promise((r) => setTimeout(r, 10));
    expect(dispatchApiCall).not.toHaveBeenCalled();
  });
});
