// A frame on the plugin origin whose code never says it is ready (its
// document and its code came from instances of different versions while an
// update rolls out): the host gives up after a while, with a message the
// user can act on, instead of leaving the plugin starting for ever.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';

vi.mock('../plugin-sandbox/host-api', () => ({ dispatchApiCall: vi.fn(async () => 'ok') }));
vi.mock('../plugin-sandbox/frame-origin', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../plugin-sandbox/frame-origin')>()),
  privilegedFramePlace: () => ({ kind: 'separate', origin: 'https://plugins.mail.example.org' }),
}));

import { createBackgroundInstance } from '../plugin-sandbox/host-bridge';

const PLUGIN: InstalledPlugin = {
  id: 'vault', name: 'Vault', version: '1.0.0', author: '', description: '', type: 'hook',
  permissions: ['crypto:full'], entrypoint: 'index.js', enabled: true, status: 'running', settings: {}, tier: 'privileged',
};

const instances: Array<{ destroy(): void }> = [];

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  for (const i of instances.splice(0)) i.destroy();
  vi.useRealTimers();
});

describe('a frame on the plugin origin that never starts', () => {
  it('fails its start with a message about the update instead of waiting for ever', async () => {
    const inst = createBackgroundInstance({ plugin: PLUGIN, code: '', locale: 'en', tier: 'privileged' });
    instances.push(inst);
    const settled = inst.initPromise.then(() => 'started', (err: Error) => err.message);
    inst.iframe.dispatchEvent(new Event('load'));

    await vi.advanceTimersByTimeAsync(19_000);
    await Promise.resolve();
    expect(await Promise.race([settled, Promise.resolve('pending')])).toBe('pending');

    await vi.advanceTimersByTimeAsync(2_000);
    expect(await settled).toMatch(/did not start.*reload the page once the update is done/);
  });

  it('is left alone once it said it is ready', async () => {
    const inst = createBackgroundInstance({ plugin: PLUGIN, code: '', locale: 'en', tier: 'privileged' });
    instances.push(inst);
    const settled = inst.initPromise.then(() => 'started', (err: Error) => err.message);
    inst.iframe.dispatchEvent(new Event('load'));
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'sandbox-ready' }, origin: 'https://plugins.mail.example.org', source: inst.iframe.contentWindow }));

    await vi.advanceTimersByTimeAsync(30_000);
    expect(await Promise.race([settled, Promise.resolve('pending')])).toBe('pending');
  });
});
