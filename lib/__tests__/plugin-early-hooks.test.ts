/**
 * A plugin's hooks are on the host's buses from the moment its frame exists,
 * not only once activate() has resolved: a plugin that waits for something in
 * activate() used to miss new mail or a reply-all in the meantime. Calls that
 * come before the frame has run the bundle: an observer is delivered once it
 * has, an intercept waits for it, a transform goes on without it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash } from 'node:crypto';
import type { InstalledPlugin } from '../plugin-types';

const mocks = vi.hoisted(() => ({ getCode: vi.fn(), createBackgroundInstance: vi.fn() }));
vi.mock('../plugin-storage', () => ({ pluginStorage: { getCode: (...a: unknown[]) => mocks.getCode(...a), saveCode: vi.fn(), deleteCode: vi.fn() } }));
vi.mock('../plugin-sandbox/bundle-fetch', () => ({ downloadManagedBundle: vi.fn() }));
vi.mock('../plugin-sandbox/host-bridge', () => ({
  createBackgroundInstance: (...a: unknown[]) => mocks.createBackgroundInstance(...a),
  forEachInstance: () => {},
  snapshotRegionalSettings: vi.fn(() => ({})),
  SandboxInstance: class {},
}));
vi.mock('../plugin-sandbox/shortcuts', () => ({ registerShortcuts: () => () => {} }));

import { loadSandboxedPlugin, unloadSandboxedPlugin, setSandboxStoreAccessor } from '../plugin-sandbox/loader';
import { rememberDeclaredHooks } from '../plugin-send-guards';
import { emailHooks } from '../plugin-hooks';

const CODE = 'module.exports = {}';
const HASH = createHash('sha256').update(CODE, 'utf-8').digest('hex');
const plugin: InstalledPlugin = {
  id: 'early', name: 'Early', version: '1.0.0', author: '', description: '', type: 'hook',
  permissions: ['email:read', 'email:render-takeover'], grantedPermissions: ['email:read', 'email:render-takeover'],
  entrypoint: 'index.js', enabled: true, status: 'enabled', settings: {}, managed: true, adminApproved: true, bundleHash: HASH,
};

/** A frame that has not run the bundle yet, and whose activate() hasn't returned. */
let delivered: string[] = [];

function startingFrame() {
  let declare!: (hooks: string[]) => void;
  let finish!: (info: unknown) => void;
  const bg = {
    hooksReady: false,
    hooksDeclared: new Promise<string[]>((resolve) => { declare = resolve; }),
    initPromise: new Promise((resolve) => { finish = resolve; }),
    // As the bridge does: a call waits until the frame has run the bundle.
    invokeHook: vi.fn(async (name: string) => {
      await bg.hooksDeclared;
      delivered.push(name);
      return name === 'onBeforeReplyAll' ? true : undefined;
    }),
    closed: false,
    destroy: vi.fn(() => { bg.closed = true; }),
  };
  return {
    bg,
    declare: (hooks: string[]) => { bg.hooksReady = true; declare(hooks); },
    finish: (hooks: string[]) => finish({ hooks, slots: [], shortcuts: [] }),
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
// The loader hashes the bundle with WebCrypto before it makes the frame, which
// takes as long as the machine lets it: wait for the frame, not for a tick.
const frameStarted = async () => {
  await vi.waitFor(() => expect(mocks.createBackgroundInstance).toHaveBeenCalled());
  await flush();
};

beforeEach(() => {
  delivered = [];
  localStorage.clear();
  setSandboxStoreAccessor({ setPluginStatus: () => {} });
  mocks.getCode.mockReset().mockResolvedValue(CODE);
  mocks.createBackgroundInstance.mockReset();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  unloadSandboxedPlugin('early');
  vi.restoreAllMocks();
});

describe('hooks of a plugin that is still starting', () => {
  it('are called once the frame has run the bundle, while activate() still runs', async () => {
    const frame = startingFrame();
    mocks.createBackgroundInstance.mockReturnValue(frame.bg);
    const started = loadSandboxedPlugin(plugin);
    await frameStarted();
    frame.declare(['onNewEmailReceived']);
    await flush();
    // activate() hasn't returned: new mail still reaches the plugin.
    await emailHooks.onNewEmailReceived.emit({ id: 'm1' });
    expect(delivered).toEqual(['onNewEmailReceived']);
    frame.finish(['onNewEmailReceived']);
    await started;
  });

  it('from the last start are wired at once: an observer waits for the frame, an intercept waits, a transform only once the frame declares it', async () => {
    rememberDeclaredHooks(plugin, HASH, ['onNewEmailReceived', 'onEmailsFetched', 'onBeforeReplyAll']);
    const frame = startingFrame();
    mocks.createBackgroundInstance.mockReturnValue(frame.bg);
    const started = loadSandboxedPlugin(plugin);
    await frameStarted();

    // Before the frame has even run the bundle.
    await emailHooks.onNewEmailReceived.emit({ id: 'm1' });
    const rows = [{ id: 'r1' }];
    // Not even on the bus yet: a list never asks a plugin that can't answer.
    expect(emailHooks.onEmailsFetched.size).toBe(0);
    await expect(emailHooks.onEmailsFetched.transform(rows)).resolves.toBe(rows);
    const replyAll = emailHooks.onBeforeReplyAll.intercept({ emailId: 'm1' });
    await flush();
    expect(delivered).toEqual([]);

    frame.declare(['onNewEmailReceived', 'onEmailsFetched', 'onBeforeReplyAll']);
    await expect(replyAll).resolves.toBe(true);
    expect(emailHooks.onEmailsFetched.size).toBe(1);
    await vi.waitFor(() => expect([...delivered].sort()).toEqual(['onBeforeReplyAll', 'onNewEmailReceived']), { timeout: 5000 });
    frame.finish(['onNewEmailReceived', 'onEmailsFetched', 'onBeforeReplyAll']);
    await started;
  });

  it('take down a remembered hook the new start no longer declares', async () => {
    rememberDeclaredHooks(plugin, HASH, ['onNewEmailReceived']);
    const frame = startingFrame();
    mocks.createBackgroundInstance.mockReturnValue(frame.bg);
    const started = loadSandboxedPlugin(plugin);
    await frameStarted();
    frame.declare([]);
    await flush();
    await emailHooks.onNewEmailReceived.emit({ id: 'm1' });
    await flush();
    expect(delivered).toEqual([]);
    frame.finish([]);
    await started;
  });

  it('go when the start fails', async () => {
    rememberDeclaredHooks(plugin, HASH, ['onNewEmailReceived']);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const frame = startingFrame();
    frame.bg.initPromise = Promise.reject(new Error('activate threw'));
    frame.bg.initPromise.catch(() => {});
    mocks.createBackgroundInstance.mockReturnValue(frame.bg);
    await loadSandboxedPlugin(plugin);
    expect(emailHooks.onNewEmailReceived.size).toBe(0);
  });
});
