import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash } from 'node:crypto';
import type { InstalledPlugin } from '../plugin-types';

const mocks = vi.hoisted(() => ({
  getCode: vi.fn(),
  saveCode: vi.fn(),
  downloadManagedBundle: vi.fn(),
  createBackgroundInstance: vi.fn(),
  registerShortcuts: vi.fn((..._args: unknown[]) => () => {}),
  setLocale: vi.fn(),
}));

vi.mock('../plugin-storage', () => ({
  pluginStorage: {
    getCode: (...args: unknown[]) => mocks.getCode(...args),
    saveCode: (...args: unknown[]) => mocks.saveCode(...args),
    deleteCode: vi.fn(),
  },
}));
vi.mock('../plugin-sandbox/bundle-fetch', () => ({
  downloadManagedBundle: (...args: unknown[]) => mocks.downloadManagedBundle(...args),
}));
vi.mock('../plugin-sandbox/host-bridge', () => ({
  createBackgroundInstance: (...args: unknown[]) => mocks.createBackgroundInstance(...args),
  forEachInstance: (_id: string | null, fn: (i: { setLocale: (l: string, r?: unknown) => void }) => void) => fn({ setLocale: mocks.setLocale }),
  snapshotRegionalSettings: vi.fn((locale: string) => ({
    locale,
    dateLocale: locale,
    hour12: false,
    timeZone: 'UTC',
    firstDayOfWeek: 1,
  })),
}));
vi.mock('../plugin-sandbox/shortcuts', () => ({
  registerShortcuts: (...args: unknown[]) => mocks.registerShortcuts(...args),
}));

import { forgetSlotOffers, loadSandboxedPlugin, unloadSandboxedPlugin, setSandboxStoreAccessor, setSandboxLocale } from '../plugin-sandbox/loader';
import { rememberSlotSize } from '../plugin-sandbox/slot-heights';
import { get as getActive, offersForSlot } from '../plugin-sandbox/registry';

const CODE = 'export default { activate() {} }';
const HASH = createHash('sha256').update(CODE, 'utf-8').digest('hex');

function plugin(overrides: Partial<InstalledPlugin> = {}): InstalledPlugin {
  return {
    id: 'managed-plugin',
    name: 'Managed plugin',
    version: '1.0.0',
    author: 'admin',
    description: '',
    type: 'hook',
    permissions: [],
    entrypoint: 'index.js',
    enabled: true,
    status: 'enabled',
    settings: {},
    managed: true,
    adminApproved: true,
    bundleHash: HASH,
    ...overrides,
  };
}

function fakeBackground() {
  const bg = {
    initPromise: Promise.resolve({ hooks: [], slots: [], shortcuts: [] }) as Promise<unknown>,
    // The frame has run the bundle (hooks-declared); the hooks come with init here.
    hooksDeclared: Promise.resolve([] as string[]),
    hooksReady: true,
    invokeHook: vi.fn(),
    closed: false,
    destroy: vi.fn(() => { bg.closed = true; }),
  };
  return bg;
}

let statuses: Array<{ id: string; status: string; error?: string }>;

beforeEach(() => {
  statuses = [];
  setSandboxStoreAccessor({
    setPluginStatus: (id, status, error) => { statuses.push({ id, status, error }); },
  });
  mocks.getCode.mockReset().mockResolvedValue(null);
  mocks.saveCode.mockReset().mockResolvedValue(undefined);
  mocks.downloadManagedBundle.mockReset();
  mocks.createBackgroundInstance.mockReset().mockImplementation(() => fakeBackground());
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  unloadSandboxedPlugin('managed-plugin');
  unloadSandboxedPlugin('user-plugin');
  vi.restoreAllMocks();
});

function lastStatus() {
  return statuses[statuses.length - 1];
}

// Whatever starts it (the start of the page, the user turning it on), a plugin the server's
// last answer refused doesn't run until a sync takes it back (plugin-store.ts).
describe('loadSandboxedPlugin for a plugin the server refused', () => {
  it('starts nothing, and says why', async () => {
    mocks.getCode.mockResolvedValue(CODE);
    await loadSandboxedPlugin(plugin({ refusedByServer: 'the server refuses it' }));
    expect(lastStatus()).toMatchObject({ id: 'managed-plugin', status: 'error', error: 'server-refused' });
    expect(mocks.createBackgroundInstance).not.toHaveBeenCalled();
    expect(mocks.getCode).not.toHaveBeenCalled();
  });

  it('starts nothing this page could not check', async () => {
    mocks.getCode.mockResolvedValue(CODE);
    await loadSandboxedPlugin(plugin({ signatureUnchecked: 'unchecked' }));
    expect(lastStatus()).toMatchObject({ id: 'managed-plugin', status: 'error', error: 'signature-unchecked' });
    await loadSandboxedPlugin(plugin({ signatureUnchecked: 'key-gone' }));
    expect(lastStatus()).toMatchObject({ id: 'managed-plugin', status: 'error', error: 'signing-key-gone' });
    await loadSandboxedPlugin(plugin({ signatureUnchecked: 'key-changed' }));
    expect(lastStatus()).toMatchObject({ id: 'managed-plugin', status: 'error', error: 'signing-key-changed' });
    await loadSandboxedPlugin(plugin({ signatureUnchecked: 'key-not-pinned' }));
    expect(lastStatus()).toMatchObject({ id: 'managed-plugin', status: 'error', error: 'signing-key-not-pinned' });
    expect(mocks.createBackgroundInstance).not.toHaveBeenCalled();
  });
});

// The copy in IndexedDB may predate the pin (pinned-signing-keys.ts).
describe('loadSandboxedPlugin in a build that pins its signing keys', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it('runs a managed plugin from a verified download, not from IndexedDB', async () => {
    vi.stubEnv('NEXT_PUBLIC_PLUGIN_SIGNING_KEYS', Buffer.alloc(32, 7).toString('base64'));
    mocks.getCode.mockResolvedValue(CODE);
    mocks.downloadManagedBundle.mockResolvedValue(CODE);
    await loadSandboxedPlugin(plugin());
    expect(lastStatus()).toMatchObject({ id: 'managed-plugin', status: 'running' });
    expect(mocks.getCode).not.toHaveBeenCalled();
    expect(mocks.downloadManagedBundle).toHaveBeenCalledTimes(1);
  });

  it('shows the translated card error when the server key is not pinned', async () => {
    vi.stubEnv('NEXT_PUBLIC_PLUGIN_SIGNING_KEYS', Buffer.alloc(32, 7).toString('base64'));
    const cause = Object.assign(new Error('the server signs plugins with a key this webmail does not pin'), { name: 'SigningKeyNotPinnedError' });
    mocks.downloadManagedBundle.mockRejectedValue(new Error('Refusing the bundle', { cause }));
    await loadSandboxedPlugin(plugin());
    expect(lastStatus()).toMatchObject({ id: 'managed-plugin', status: 'error', error: 'signing-key-not-pinned' });
    expect(mocks.createBackgroundInstance).not.toHaveBeenCalled();
  });
});

describe('loadSandboxedPlugin under the OS policy of the device', () => {
  it('starts nothing the policy refuses: no frame, no download', async () => {
    const { EMPTY_POLICY_LAYERS, resolvePolicies } = await import('../desktop/policy-schema');
    const snapshot = (forcedMachine: Record<string, unknown>) => resolvePolicies({ ...EMPTY_POLICY_LAYERS, forcedMachine });
    const bridgeWith = (current: ReturnType<typeof snapshot>) => ({ version: 1, platform: 'win32' as const, policy: { get: () => current, onChange: () => () => {} } });
    window.bulwarkDesktop = bridgeWith(snapshot({ PluginsMode: 'allowlist', PluginAllowlist: ['other-plugin'] }));
    mocks.getCode.mockResolvedValue(CODE);
    try {
      await loadSandboxedPlugin(plugin());
      expect(lastStatus()).toMatchObject({ id: 'managed-plugin', status: 'error', error: 'device-policy' });
      expect(mocks.createBackgroundInstance).not.toHaveBeenCalled();
      expect(mocks.downloadManagedBundle).not.toHaveBeenCalled();
      expect(mocks.getCode).not.toHaveBeenCalled();

      window.bulwarkDesktop = bridgeWith(snapshot({ PluginsMode: 'allowlist', PluginAllowlist: ['managed-plugin'] }));
      await loadSandboxedPlugin(plugin());
      expect(lastStatus()).toMatchObject({ id: 'managed-plugin', status: 'running' });
      unloadSandboxedPlugin('managed-plugin');

      // The same id on a package of the user's own doesn't pass.
      mocks.createBackgroundInstance.mockClear();
      await loadSandboxedPlugin(plugin({ managed: false }));
      expect(lastStatus()).toMatchObject({ id: 'managed-plugin', status: 'error', error: 'device-policy' });
      expect(mocks.createBackgroundInstance).not.toHaveBeenCalled();
    } finally {
      window.bulwarkDesktop = undefined;
    }
  });
});

describe('loadSandboxedPlugin in the no-third-party mode (#903)', () => {
  it('refuses a plugin that declares network access and runs one that does not', async () => {
    const { setNoThirdPartyTraffic } = await import('../third-party-mode');
    mocks.getCode.mockResolvedValue(CODE);
    setNoThirdPartyTraffic(true);
    try {
      await loadSandboxedPlugin(plugin({ permissions: ['http:fetch'], httpOrigins: ['https://api.vendor.example'] }));
      expect(lastStatus()).toMatchObject({ id: 'managed-plugin', status: 'error', error: 'third-party-off' });
      expect(mocks.createBackgroundInstance).not.toHaveBeenCalled();
      expect(getActive('managed-plugin')).toBeUndefined();

      await loadSandboxedPlugin(plugin({ permissions: ['email:read'] }));
      expect(lastStatus()).toMatchObject({ id: 'managed-plugin', status: 'running' });
    } finally {
      setNoThirdPartyTraffic(false);
    }
  });
});

describe('loadSandboxedPlugin when a frame is slow to boot', () => {
  const hung = () => ({ ...fakeBackground(), initPromise: new Promise(() => {}) });

  // The bundle check runs on real promises and crypto: wait for the frame
  // that is due before moving the clock past its timeout. A clock moved
  // before the frame exists leaves its timeout unfired and the load hanging,
  // so the wait is bounded by real time, not by a number of turns.
  const framesStarted = async (count: number) => {
    const deadline = performance.now() + 10_000;
    while (mocks.createBackgroundInstance.mock.calls.length < count) {
      if (performance.now() > deadline) throw new Error(`frame ${count} did not start`);
      await new Promise((resolve) => setImmediate(resolve));
    }
    await new Promise((resolve) => setImmediate(resolve));
  };

  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
  afterEach(() => { vi.useRealTimers(); });

  it('tries once more after the init timeout and runs when the second frame answers', async () => {
    mocks.getCode.mockResolvedValue(CODE);
    const first = hung();
    mocks.createBackgroundInstance.mockReturnValueOnce(first);

    const run = loadSandboxedPlugin(plugin());
    await framesStarted(1);
    await vi.advanceTimersByTimeAsync(30_000);
    await framesStarted(2);
    await run;

    expect(first.destroy).toHaveBeenCalled();
    expect(mocks.createBackgroundInstance).toHaveBeenCalledTimes(2);
    expect(statuses.some((s) => s.status === 'error')).toBe(false);
    expect(lastStatus()).toMatchObject({ id: 'managed-plugin', status: 'running' });
  });

  it('reports the error when the second try times out too, and stops there', async () => {
    mocks.getCode.mockResolvedValue(CODE);
    mocks.createBackgroundInstance.mockImplementation(() => hung());

    const run = loadSandboxedPlugin(plugin());
    await framesStarted(1);
    await vi.advanceTimersByTimeAsync(30_000);
    await framesStarted(2);
    await vi.advanceTimersByTimeAsync(30_000);
    await run;

    expect(mocks.createBackgroundInstance).toHaveBeenCalledTimes(2);
    expect(lastStatus()).toMatchObject({ id: 'managed-plugin', status: 'error' });
    expect(lastStatus().error).toMatch(/timed out/);
  });

  it('does not try again when the plugin was turned off while it started', async () => {
    mocks.getCode.mockResolvedValue(CODE);
    mocks.createBackgroundInstance.mockImplementation(() => hung());

    const run = loadSandboxedPlugin(plugin());
    await framesStarted(1);
    unloadSandboxedPlugin('managed-plugin');
    await vi.advanceTimersByTimeAsync(30_000);
    await run;

    expect(mocks.createBackgroundInstance).toHaveBeenCalledTimes(1);
  });

  it('does not retry a plugin that fails for another reason', async () => {
    mocks.getCode.mockResolvedValue(CODE);
    mocks.createBackgroundInstance.mockImplementationOnce(() => ({
      ...fakeBackground(),
      initPromise: Promise.reject(new Error('bundle threw')),
    }));

    await loadSandboxedPlugin(plugin());

    expect(mocks.createBackgroundInstance).toHaveBeenCalledTimes(1);
    expect(lastStatus()).toMatchObject({ status: 'error', error: 'bundle threw' });
  });

  it('shows no error and leaves no frame when a plugin turned off while starting times out', async () => {
    mocks.getCode.mockResolvedValue(CODE);
    const frame = hung();
    mocks.createBackgroundInstance.mockReturnValueOnce(frame);

    const run = loadSandboxedPlugin(plugin());
    await framesStarted(1);
    unloadSandboxedPlugin('managed-plugin');
    await vi.advanceTimersByTimeAsync(30_000);
    await run;

    expect(frame.destroy).toHaveBeenCalled();
    expect(statuses.some((s) => s.status === 'error')).toBe(false);
    expect(lastStatus()).toMatchObject({ id: 'managed-plugin', status: 'disabled' });
  });
});

describe('a plugin turned off during its first start, with no remembered slots', () => {
  function startingFrame() {
    let finish!: (info: unknown) => void;
    let fail!: (err: Error) => void;
    const bg = fakeBackground();
    bg.initPromise = new Promise((res, rej) => { finish = res; fail = rej; });
    mocks.createBackgroundInstance.mockImplementation(() => bg);
    return { bg, finish, fail };
  }
  const INFO = { hooks: [], slots: [{ name: 'sidebar-section', hasShouldShow: false, order: 100 }], shortcuts: [] };
  const started = () => vi.waitFor(() => expect(mocks.createBackgroundInstance).toHaveBeenCalled());

  beforeEach(() => {
    localStorage.clear();
    mocks.getCode.mockResolvedValue(CODE);
  });

  it('does not come up running when its init then succeeds', async () => {
    const { bg, finish } = startingFrame();
    const load = loadSandboxedPlugin(plugin());
    await started();

    unloadSandboxedPlugin('managed-plugin');
    finish(INFO);
    await load;

    expect(bg.destroy).toHaveBeenCalled();
    expect(getActive('managed-plugin')).toBeUndefined();
    expect(statuses.some((s) => s.status === 'running')).toBe(false);
    expect(lastStatus()).toMatchObject({ id: 'managed-plugin', status: 'disabled' });
  });

  it('shows no error when its init then fails', async () => {
    const { bg, fail } = startingFrame();
    const load = loadSandboxedPlugin(plugin());
    await started();

    unloadSandboxedPlugin('managed-plugin');
    fail(new Error('bundle threw'));
    await load;

    expect(bg.destroy).toHaveBeenCalled();
    expect(statuses.some((s) => s.status === 'error')).toBe(false);
    expect(lastStatus()).toMatchObject({ id: 'managed-plugin', status: 'disabled' });
  });

  it('shows an error when the frame navigated away', async () => {
    const { bg, fail } = startingFrame();
    const load = loadSandboxedPlugin(plugin());
    await started();

    // As the host bridge does it: the start fails, then the frame is closed.
    fail(new Error('sandbox frame navigated away'));
    bg.closed = true;
    await load;

    expect(lastStatus()).toMatchObject({ id: 'managed-plugin', status: 'error', error: 'sandbox frame navigated away' });
  });

  it('runs after all when it is turned back on while still starting', async () => {
    const { bg, finish } = startingFrame();
    const load = loadSandboxedPlugin(plugin());
    await started();

    unloadSandboxedPlugin('managed-plugin');
    const again = loadSandboxedPlugin(plugin());
    finish(INFO);
    await Promise.all([load, again]);

    expect(bg.destroy).not.toHaveBeenCalled();
    expect(mocks.createBackgroundInstance).toHaveBeenCalledTimes(1);
    expect(getActive('managed-plugin')).toBeDefined();
    expect(lastStatus()).toMatchObject({ id: 'managed-plugin', status: 'running' });
  });

  // #2274: its frame has the microphone it was created with.
  it('starts over, not on, when the user took a permission back while it was starting', async () => {
    const { bg, finish } = startingFrame();
    const calls = { permissions: ['media:microphone'] };
    const load = loadSandboxedPlugin(plugin({ ...calls, grantedPermissions: ['media:microphone'] }));
    await started();

    unloadSandboxedPlugin('managed-plugin');
    const again = loadSandboxedPlugin(plugin(calls));
    finish(INFO);
    await Promise.all([load, again]);

    expect(bg.destroy).toHaveBeenCalled();
    expect(mocks.createBackgroundInstance).toHaveBeenCalledTimes(2);
    const [{ plugin: restarted }] = mocks.createBackgroundInstance.mock.lastCall as [{ plugin: InstalledPlugin }];
    expect(restarted.grantedPermissions).toBeUndefined();
  });

  it('stays off when it is turned off again before it could start over', async () => {
    const { finish } = startingFrame();
    const calls = { permissions: ['media:microphone'] };
    const load = loadSandboxedPlugin(plugin({ ...calls, grantedPermissions: ['media:microphone'] }));
    await started();

    unloadSandboxedPlugin('managed-plugin');
    const again = loadSandboxedPlugin(plugin(calls));
    unloadSandboxedPlugin('managed-plugin');
    finish(INFO);
    await Promise.all([load, again]);

    expect(mocks.createBackgroundInstance).toHaveBeenCalledTimes(1);
    expect(getActive('managed-plugin')).toBeUndefined();
  });
});

describe('loadSandboxedPlugin bundle sourcing', () => {
  it('runs a managed plugin from IndexedDB when the cached copy verifies', async () => {
    mocks.getCode.mockResolvedValue(CODE);
    await loadSandboxedPlugin(plugin());
    expect(lastStatus()).toMatchObject({ id: 'managed-plugin', status: 'running' });
    expect(mocks.downloadManagedBundle).not.toHaveBeenCalled();
    expect(mocks.createBackgroundInstance).toHaveBeenCalledWith(expect.objectContaining({ code: CODE }));
    expect(getActive('managed-plugin')).toBeDefined();
  });

  it('refills a missing managed bundle from the server (#636)', async () => {
    mocks.getCode.mockResolvedValue(null);
    mocks.downloadManagedBundle.mockResolvedValue(CODE);
    await loadSandboxedPlugin(plugin());
    expect(mocks.downloadManagedBundle).toHaveBeenCalledWith(expect.objectContaining({ id: 'managed-plugin', bundleHash: HASH }));
    expect(mocks.saveCode).toHaveBeenCalledWith('managed-plugin', CODE);
    expect(lastStatus()).toMatchObject({ status: 'running' });
    expect(getActive('managed-plugin')?.code).toBe(CODE);
  });

  it('replaces a cached managed bundle that fails the hash check', async () => {
    mocks.getCode.mockResolvedValue('stale or tampered copy');
    mocks.downloadManagedBundle.mockResolvedValue(CODE);
    await loadSandboxedPlugin(plugin());
    expect(mocks.downloadManagedBundle).toHaveBeenCalledTimes(1);
    expect(mocks.saveCode).toHaveBeenCalledWith('managed-plugin', CODE);
    expect(lastStatus()).toMatchObject({ status: 'running' });
  });

  it('fails when the server copy does not match the record hash either', async () => {
    mocks.getCode.mockResolvedValue(null);
    mocks.downloadManagedBundle.mockResolvedValue('something else entirely');
    await loadSandboxedPlugin(plugin());
    expect(lastStatus()).toMatchObject({ status: 'error', error: expect.stringMatching(/integrity mismatch/) });
    expect(mocks.saveCode).not.toHaveBeenCalled();
    expect(mocks.createBackgroundInstance).not.toHaveBeenCalled();
    expect(getActive('managed-plugin')).toBeUndefined();
  });

  it('surfaces the download failure on the plugin', async () => {
    mocks.downloadManagedBundle.mockRejectedValue(
      new Error('Could not download the bundle for plugin "managed-plugin" (HTTP 404)'),
    );
    await loadSandboxedPlugin(plugin());
    expect(lastStatus()).toMatchObject({ status: 'error', error: expect.stringMatching(/HTTP 404/) });
    expect(mocks.createBackgroundInstance).not.toHaveBeenCalled();
  });

  it('accepts a managed bundle without a recorded hash (older records)', async () => {
    mocks.downloadManagedBundle.mockResolvedValue(CODE);
    await loadSandboxedPlugin(plugin({ bundleHash: undefined }));
    expect(mocks.downloadManagedBundle).toHaveBeenCalledWith(expect.objectContaining({ id: 'managed-plugin', bundleHash: undefined }));
    expect(lastStatus()).toMatchObject({ status: 'running' });
  });

  it('still runs a managed plugin when the cache cannot be written', async () => {
    mocks.downloadManagedBundle.mockResolvedValue(CODE);
    mocks.saveCode.mockRejectedValue(new Error('QuotaExceededError'));
    await loadSandboxedPlugin(plugin());
    expect(lastStatus()).toMatchObject({ status: 'running' });
  });

  it('still runs a managed plugin when IndexedDB cannot be read', async () => {
    mocks.getCode.mockRejectedValue(new Error('InvalidStateError'));
    mocks.downloadManagedBundle.mockResolvedValue(CODE);
    await loadSandboxedPlugin(plugin());
    expect(lastStatus()).toMatchObject({ status: 'running' });
  });

  it('does not consult the server for a user-uploaded plugin', async () => {
    mocks.getCode.mockResolvedValue(null);
    await loadSandboxedPlugin(plugin({ id: 'user-plugin', managed: false }));
    expect(mocks.downloadManagedBundle).not.toHaveBeenCalled();
    expect(lastStatus()).toMatchObject({
      id: 'user-plugin',
      status: 'error',
      error: expect.stringMatching(/No bundle in storage.*Reinstall/),
    });
  });

  it('fails a user-uploaded plugin whose cached copy does not verify', async () => {
    mocks.getCode.mockResolvedValue('tampered');
    await loadSandboxedPlugin(plugin({ id: 'user-plugin', managed: false }));
    expect(mocks.downloadManagedBundle).not.toHaveBeenCalled();
    expect(lastStatus()).toMatchObject({ status: 'error', error: expect.stringMatching(/integrity mismatch/) });
  });
});

describe('plugin shortcuts', () => {
  const SHORTCUT = [{ id: 'new', keys: 'Alt+N', label: 'New' }];
  function withShortcuts() {
    return { ...fakeBackground(), initPromise: Promise.resolve({ hooks: [], slots: [], shortcuts: SHORTCUT }) };
  }

  it('does not install shortcuts for a plugin without ui:keyboard', async () => {
    mocks.getCode.mockResolvedValue(CODE);
    mocks.createBackgroundInstance.mockImplementation(withShortcuts);
    mocks.registerShortcuts.mockClear();

    await loadSandboxedPlugin(plugin());

    expect(mocks.registerShortcuts).not.toHaveBeenCalled();
  });

  it('installs them with ui:keyboard', async () => {
    mocks.getCode.mockResolvedValue(CODE);
    mocks.createBackgroundInstance.mockImplementation(withShortcuts);
    mocks.registerShortcuts.mockClear();

    await loadSandboxedPlugin(plugin({ permissions: ['ui:keyboard'] }));

    // The plugin too: its handler gets the context its permissions allow (app-context.ts).
    expect(mocks.registerShortcuts).toHaveBeenCalledWith(expect.anything(), SHORTCUT, expect.objectContaining({ id: expect.any(String) }));
  });
});

describe('setSandboxLocale', () => {
  it('switches running plugins to the new language', () => {
    // Running plugins used to keep the old language until a reload.
    setSandboxLocale('en');
    mocks.setLocale.mockClear();

    setSandboxLocale('de');

    expect(mocks.setLocale).toHaveBeenCalledWith('de', expect.anything());
  });
});

describe('failing hooks', () => {
  it('turns a plugin off on its third failure, not its second', async () => {
    const { emailHooks } = await import('../plugin-hooks');
    const { pluginErrorTracker } = await import('../plugin-hook-bus');
    const { setupSandboxAutoDisable } = await import('../plugin-sandbox/loader');
    const markAutoDisabled = vi.fn();
    setSandboxStoreAccessor({ setPluginStatus: () => {}, markAutoDisabled });
    setupSandboxAutoDisable();
    pluginErrorTracker.reset('managed-plugin');
    mocks.getCode.mockResolvedValue(CODE);
    mocks.createBackgroundInstance.mockImplementation(() => ({
      ...fakeBackground(),
      initPromise: Promise.resolve({ hooks: ['onEmailOpen'], slots: [], shortcuts: [] }),
      invokeHook: vi.fn(() => Promise.reject(new Error('boom'))),
    }));
    await loadSandboxedPlugin(plugin({ permissions: ['email:read'] }));

    await emailHooks.onEmailOpen.emit({});
    await emailHooks.onEmailOpen.emit({});
    expect(markAutoDisabled).not.toHaveBeenCalled();
    await emailHooks.onEmailOpen.emit({});
    expect(markAutoDisabled).toHaveBeenCalledWith('managed-plugin');
  });

  describe('with calls still waiting for an answer', () => {
    /** Loads the plugin with a hook that fails while `failing` and else waits until the frame goes. */
    async function withPending(init?: Promise<unknown>) {
      const { emailHooks } = await import('../plugin-hooks');
      const { pluginErrorTracker } = await import('../plugin-hook-bus');
      const { setupSandboxAutoDisable } = await import('../plugin-sandbox/loader');
      const markAutoDisabled = vi.fn();
      setSandboxStoreAccessor({ setPluginStatus: (id, status, error) => { statuses.push({ id, status, error }); }, markAutoDisabled });
      setupSandboxAutoDisable();
      const state = { failing: false };
      const hooks = ['onEmailOpen'];
      mocks.getCode.mockResolvedValue(CODE);
      mocks.createBackgroundInstance.mockImplementation(() => {
        const waiting: ((error: Error) => void)[] = [];
        const bg = fakeBackground();
        return Object.assign(bg, {
          initPromise: init ?? Promise.resolve({ hooks, slots: [], shortcuts: [] }),
          hooksDeclared: Promise.resolve(hooks),
          invokeHook: vi.fn(() => (state.failing ? Promise.reject(new Error('boom')) : new Promise((_, reject) => { waiting.push(reject); }))),
          destroy: vi.fn(() => { bg.closed = true; for (const reject of waiting.splice(0)) reject(new Error('sandbox destroyed')); }),
        });
      });
      const loaded = loadSandboxedPlugin(plugin({ permissions: ['email:read'] }));
      await vi.waitFor(() => expect(emailHooks.onEmailOpen.size).toBe(1));
      if (!init) await loaded;
      return {
        markAutoDisabled,
        loaded,
        call: (count: number, failing: boolean) => {
          state.failing = failing;
          return Array.from({ length: count }, () => emailHooks.onEmailOpen.emit({}));
        },
        disabled: () => pluginErrorTracker.isDisabled('managed-plugin'),
      };
    }

    it('turns the plugin off once, and one turned on again works', async () => {
      const { call, markAutoDisabled, disabled } = await withPending();
      const waiting = call(4, false);
      await Promise.all([...call(3, true), ...waiting]);
      expect(markAutoDisabled).toHaveBeenCalledTimes(1);
      expect(disabled()).toBe(false);
      await loadSandboxedPlugin(plugin({ permissions: ['email:read'] }));
      await Promise.all(call(2, true));
      expect(markAutoDisabled).toHaveBeenCalledTimes(1);
    });

    it('works again too when it was turned off while it started', async () => {
      let start!: (info: unknown) => void;
      const { call, loaded, markAutoDisabled, disabled } = await withPending(new Promise((resolve) => { start = resolve; }));
      const waiting = call(4, false);
      await Promise.all(call(3, true));
      expect(markAutoDisabled).toHaveBeenCalledTimes(1);
      start({ hooks: ['onEmailOpen'], slots: [], shortcuts: [] });
      await Promise.all([loaded, ...waiting]);
      expect(markAutoDisabled).toHaveBeenCalledTimes(1);
      expect(disabled()).toBe(false);
    });

    it('counts nothing against one the user turned off', async () => {
      const { call, markAutoDisabled, disabled } = await withPending();
      const waiting = call(4, false);
      unloadSandboxedPlugin('managed-plugin');
      await Promise.all(waiting);
      expect(markAutoDisabled).not.toHaveBeenCalled();
      expect(disabled()).toBe(false);
    });

    it('counts nothing against the new frame of one that starts again straight away', async () => {
      const { call, markAutoDisabled, disabled } = await withPending();
      const waiting = call(4, false);
      unloadSandboxedPlugin('managed-plugin');
      await Promise.all([loadSandboxedPlugin(plugin({ permissions: ['email:read'] })), ...waiting]);
      expect(markAutoDisabled).not.toHaveBeenCalled();
      expect(disabled()).toBe(false);
      await Promise.all(call(2, true));
      expect(markAutoDisabled).not.toHaveBeenCalled();
      await Promise.all(call(1, true));
      expect(markAutoDisabled).toHaveBeenCalledTimes(1);
    });
  });
});

describe('loading the same plugin twice', () => {
  it('starts one background instance, also when the loads overlap', async () => {
    mocks.getCode.mockResolvedValue(CODE);
    await Promise.all([loadSandboxedPlugin(plugin()), loadSandboxedPlugin(plugin())]);
    await loadSandboxedPlugin(plugin());

    expect(mocks.createBackgroundInstance).toHaveBeenCalledTimes(1);
  });
});

describe('slots remembered from the last start', () => {
  const OFFERS = [{ name: 'sidebar-section', hasShouldShow: false, order: 100 }];
  const perms = { permissions: ['ui:sidebar-widget'], grantedPermissions: ['ui:sidebar-widget'] } as Partial<InstalledPlugin>;

  function startingBackground() {
    let finish!: (info: unknown) => void;
    let fail!: (err: Error) => void;
    const bg = fakeBackground();
    bg.initPromise = new Promise((res, rej) => { finish = res; fail = rej; });
    mocks.createBackgroundInstance.mockImplementation(() => bg);
    return { finish, fail };
  }

  beforeEach(() => {
    localStorage.clear();
    mocks.getCode.mockResolvedValue(CODE);
  });

  it('offers them while the background frame is still booting, then the real list', async () => {
    // A slot frame used to start only after the plugin's own frame had booted.
    localStorage.setItem('plugin-slot-offers:managed-plugin', JSON.stringify({ hash: HASH, slots: OFFERS }));
    const { finish } = startingBackground();

    const load = loadSandboxedPlugin(plugin(perms));
    await vi.waitFor(() => expect(offersForSlot('sidebar-section').map((o) => o.pluginId)).toEqual(['managed-plugin']));
    expect(lastStatus()?.status).not.toBe('running');

    finish({ hooks: [], slots: [{ name: 'sidebar-section', hasShouldShow: true, order: 5 }], shortcuts: [] });
    await load;
    expect(offersForSlot('sidebar-section')).toEqual([{ pluginId: 'managed-plugin', order: 5, hasShouldShow: true }]);
    expect(lastStatus()).toMatchObject({ status: 'running' });
  });

  it('remembers the list for the bundle it came from only', async () => {
    mocks.createBackgroundInstance.mockImplementation(() => ({ ...fakeBackground(), initPromise: Promise.resolve({ hooks: [], slots: OFFERS, shortcuts: [] }) }));
    await loadSandboxedPlugin(plugin(perms));
    expect(JSON.parse(localStorage.getItem('plugin-slot-offers:managed-plugin')!)).toEqual({ hash: HASH, slots: OFFERS });
    unloadSandboxedPlugin('managed-plugin');

    // Another bundle: wait for its own list.
    localStorage.setItem('plugin-slot-offers:managed-plugin', JSON.stringify({ hash: 'f'.repeat(64), slots: OFFERS }));
    const { fail } = startingBackground();
    const load = loadSandboxedPlugin(plugin(perms));
    await new Promise((r) => setTimeout(r, 20));
    expect(offersForSlot('sidebar-section')).toEqual([]);
    fail(new Error('done'));
    await load;
  });

  it('does not offer a remembered slot the plugin may not use', async () => {
    localStorage.setItem('plugin-slot-offers:managed-plugin', JSON.stringify({ hash: HASH, slots: OFFERS }));
    const { fail } = startingBackground();
    const load = loadSandboxedPlugin(plugin());
    await new Promise((r) => setTimeout(r, 20));
    expect(offersForSlot('sidebar-section')).toEqual([]);
    fail(new Error('done'));
    await load;
  });

  it('keeps them as failed when the plugin fails to start, so each says so instead of vanishing', async () => {
    localStorage.setItem('plugin-slot-offers:managed-plugin', JSON.stringify({ hash: HASH, slots: OFFERS }));
    const { fail } = startingBackground();
    const load = loadSandboxedPlugin(plugin(perms));
    await vi.waitFor(() => expect(offersForSlot('sidebar-section')).toHaveLength(1));

    fail(new Error('boom'));
    await load;
    expect(offersForSlot('sidebar-section')).toEqual([{ pluginId: 'managed-plugin', order: 100, hasShouldShow: false, failed: true }]);
    expect(getActive('managed-plugin')?.failed).toBe('boom');
    expect(lastStatus()).toMatchObject({ status: 'error' });

    // Turned on again (or the page asks again): a fresh start, not the failed entry.
    mocks.createBackgroundInstance.mockImplementation(() => ({ ...fakeBackground(), initPromise: Promise.resolve({ hooks: [], slots: OFFERS, shortcuts: [] }) }));
    await loadSandboxedPlugin(plugin(perms));
    expect(getActive('managed-plugin')?.failed).toBeUndefined();
    expect(offersForSlot('sidebar-section')).toEqual([{ pluginId: 'managed-plugin', order: 100, hasShouldShow: false }]);
    unloadSandboxedPlugin('managed-plugin');
  });

  it('offers nothing when a plugin with no slots from before fails to start', async () => {
    const { fail } = startingBackground();
    const load = loadSandboxedPlugin(plugin(perms));
    await new Promise((r) => setTimeout(r, 20));
    fail(new Error('boom'));
    await load;
    expect(getActive('managed-plugin')).toBeUndefined();
  });

  it('is not marked failed when it was turned off while starting', async () => {
    localStorage.setItem('plugin-slot-offers:managed-plugin', JSON.stringify({ hash: HASH, slots: OFFERS }));
    const { fail } = startingBackground();
    const load = loadSandboxedPlugin(plugin(perms));
    await vi.waitFor(() => expect(getActive('managed-plugin')).toBeDefined());

    unloadSandboxedPlugin('managed-plugin');
    // What destroy() does to a starting frame.
    fail(new Error('sandbox destroyed'));
    await load;
    expect(lastStatus()).toMatchObject({ status: 'disabled' });
  });
});

describe('frame heights', () => {
  const perms = { permissions: ['ui:email-banner', 'ui:side-panel'], grantedPermissions: ['ui:email-banner', 'ui:side-panel'] } as Partial<InstalledPlugin>;
  beforeEach(() => {
    localStorage.clear();
    mocks.getCode.mockResolvedValue(CODE);
  });

  it('keeps the height a plugin declares for the first run of a slot, within the limit of the slot, with the bundle it came from', async () => {
    mocks.createBackgroundInstance.mockImplementation(() => ({ ...fakeBackground(), initPromise: Promise.resolve({ hooks: [], shortcuts: [], slots: [
      { name: 'email-banner', hasShouldShow: false, order: 100, placeholderHeight: 9000 },
      { name: 'side-panel', hasShouldShow: false, order: 100, fill: true, placeholderHeight: 300 },
    ] }) }));
    await loadSandboxedPlugin(plugin(perms));
    const entry = getActive('managed-plugin')!;
    expect(entry.bundleHash).toBe(HASH);
    expect(entry.slotOffers.find((o) => o.name === 'email-banner')?.placeholderHeight).toBe(400);
    // A frame that fills its panel has the panel's height.
    expect(entry.slotOffers.find((o) => o.name === 'side-panel')?.placeholderHeight).toBeUndefined();
    unloadSandboxedPlugin('managed-plugin');
  });

  it('forgets the remembered heights with the remembered slots when the plugin is removed', () => {
    rememberSlotSize('managed-plugin', HASH, 'email-banner', 'desktop', { height: 40 });
    forgetSlotOffers('managed-plugin');
    expect(localStorage.getItem('plugin-slot-heights:managed-plugin')).toBeNull();
  });
});
