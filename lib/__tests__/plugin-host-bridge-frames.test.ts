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
