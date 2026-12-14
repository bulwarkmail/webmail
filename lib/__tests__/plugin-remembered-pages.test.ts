import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';

// A plugin's pages (api.ui.setPages) are known only once its frame has booted
// and run activate(), a second or more after the rail is drawn, so on every
// page load the rail's plugin entries popped in after the built-in apps. The
// pages a plugin declared are kept per bundle and drawn from the first render;
// the plugin's own call, when its start gets there, replaces them.

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
const preloadIcons = vi.hoisted(() => vi.fn((_names: Iterable<string | null | undefined>): Promise<void> | null => null));
vi.mock('@/components/icons/named', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/icons/named')>()),
  preloadIcons,
}));

import { dispatchApiCall } from '../plugin-sandbox/host-api';
import {
  allPages, clearPluginPages, dropRememberedPages, findPage, isRememberedOnly, resetPages, setPluginPages, showRememberedPages, subscribePages,
} from '../plugin-sandbox/pages';
import {
  forgetRememberedPages, REMEMBERED_PAGES_GRACE_MS, rememberedPagesOf, rememberPages, settleRememberedPages, showRememberedPagesOf,
} from '../plugin-sandbox/remembered-pages';

const HASH = 'a'.repeat(64);

function plugin(overrides: Partial<InstalledPlugin> = {}): InstalledPlugin {
  return {
    id: 'p1', name: 'Plugin One', version: '1.0.0', author: '', description: '', type: 'ui-extension',
    permissions: ['ui:app-page'], entrypoint: 'index.js', enabled: true, status: 'enabled', settings: {}, managed: true,
    bundleHash: HASH,
    ...overrides,
  };
}

const ids = () => allPages().map((p) => `${p.pluginId}/${p.id}`);

beforeEach(() => {
  localStorage.clear();
  resetPages();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('rememberPages / rememberedPagesOf', () => {
  it('keeps the pages for the bundle they came from', () => {
    rememberPages(plugin(), [{ id: 'board', title: 'Board', icon: 'users' }]);
    expect(rememberedPagesOf(plugin())).toEqual([{ id: 'board', title: 'Board', icon: 'users' }]);
    // Another bundle (an update, a re-upload) may declare other pages.
    expect(rememberedPagesOf(plugin({ bundleHash: 'b'.repeat(64) }))).toBeNull();
  });

  it('goes by the version for a record without a bundle hash', () => {
    rememberPages(plugin({ bundleHash: undefined }), [{ id: 'board', title: 'Board' }]);
    expect(rememberedPagesOf(plugin({ bundleHash: undefined }))).toEqual([{ id: 'board', title: 'Board' }]);
    expect(rememberedPagesOf(plugin({ bundleHash: undefined, version: '1.0.1' }))).toBeNull();
  });

  it('does not keep a count: it would be an old one', () => {
    rememberPages(plugin(), [{ id: 'board', title: 'Board', badge: 4 }]);
    expect(rememberedPagesOf(plugin())).toEqual([{ id: 'board', title: 'Board' }]);
  });

  it('forgets them when the plugin declares none, or is removed', () => {
    rememberPages(plugin(), [{ id: 'board', title: 'Board' }]);
    rememberPages(plugin(), []);
    expect(rememberedPagesOf(plugin())).toBeNull();
    rememberPages(plugin(), [{ id: 'board', title: 'Board' }]);
    forgetRememberedPages('p1');
    expect(rememberedPagesOf(plugin())).toBeNull();
  });

  it('ignores a record that is corrupt or not a valid list of pages', () => {
    localStorage.setItem('plugin-pages:p1', '{');
    expect(rememberedPagesOf(plugin())).toBeNull();
    localStorage.setItem('plugin-pages:p1', JSON.stringify({ hash: HASH, pages: [{ id: 'Bad Id', title: 'x' }] }));
    expect(rememberedPagesOf(plugin())).toBeNull();
  });

  it('carries on when storage is blocked', () => {
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(() => rememberPages(plugin(), [{ id: 'board', title: 'Board' }])).not.toThrow();
    expect(rememberedPagesOf(plugin())).toBeNull();
    set.mockRestore();
    get.mockRestore();
  });
});

describe('ui.setPages', () => {
  it('remembers what the plugin declared, for the next page load', async () => {
    await dispatchApiCall(plugin({ status: 'running' }), 'ui.setPages', [[{ id: 'board', title: 'Board', badge: 2 }]]);
    expect(rememberedPagesOf(plugin())).toEqual([{ id: 'board', title: 'Board' }]);
    await dispatchApiCall(plugin({ status: 'running' }), 'ui.setPages', [[]]);
    expect(rememberedPagesOf(plugin())).toBeNull();
  });

  it('remembers nothing for a list it refused', async () => {
    rememberPages(plugin(), [{ id: 'board', title: 'Board' }]);
    await expect(dispatchApiCall(plugin({ status: 'running' }), 'ui.setPages', [[{ id: 'Bad Id', title: 'x' }]])).rejects.toThrow();
    expect(rememberedPagesOf(plugin())).toEqual([{ id: 'board', title: 'Board' }]);
  });
});

describe('remembered pages in the rail', () => {
  it('are there before the plugins start, for the enabled plugins, in the plugins\' order', () => {
    rememberPages(plugin({ id: 'b', name: 'B' }), [{ id: 'one', title: 'One' }]);
    rememberPages(plugin({ id: 'a', name: 'A' }), [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }]);
    rememberPages(plugin({ id: 'off', name: 'Off' }), [{ id: 'one', title: 'One' }]);
    rememberPages(plugin({ id: 'broken', name: 'Broken' }), [{ id: 'one', title: 'One' }]);
    showRememberedPagesOf([
      plugin({ id: 'b', name: 'B' }),
      plugin({ id: 'off', name: 'Off', enabled: false, status: 'installed' }),
      plugin({ id: 'a', name: 'A' }),
      plugin({ id: 'broken', name: 'Broken', status: 'error' }),
      plugin({ id: 'none', name: 'None' }),
    ]);
    expect(ids()).toEqual(['b/one', 'a/one', 'a/two']);
    expect(findPage('a', 'two')).toMatchObject({ title: 'Two', pluginName: 'A' });
    expect(isRememberedOnly('a')).toBe(true);
  });

  it('are drawn in the order the rail had them last, not reordered on the next load', () => {
    // The first load: the plugins start in their own time, b before a.
    for (const [id, name] of [['b', 'B'], ['a', 'A']]) {
      setPluginPages(id, name, [{ id: 'one', title: 'One' }]);
      rememberPages(plugin({ id, name }), [{ id: 'one', title: 'One' }]);
    }
    expect(ids()).toEqual(['b/one', 'a/one']);
    // The next load lists a first, as the plugin list has it, plus c, not in the rail last time.
    resetPages();
    rememberPages(plugin({ id: 'c', name: 'C' }), [{ id: 'one', title: 'One' }]);
    showRememberedPagesOf([plugin({ id: 'c', name: 'C' }), plugin({ id: 'a', name: 'A' }), plugin({ id: 'b', name: 'B' })]);
    expect(ids()).toEqual(['b/one', 'a/one', 'c/one']);
  });

  it('have their icons loading from the start, so they are drawn with the entries', () => {
    preloadIcons.mockClear();
    rememberPages(plugin({ id: 'a', name: 'A' }), [{ id: 'one', title: 'One', icon: 'hash' }, { id: 'two', title: 'Two' }]);
    rememberPages(plugin({ id: 'b', name: 'B' }), [{ id: 'one', title: 'One', icon: 'signature' }]);
    showRememberedPagesOf([plugin({ id: 'a', name: 'A' }), plugin({ id: 'b', name: 'B' })]);
    expect(preloadIcons).toHaveBeenCalledTimes(1);
    expect([...preloadIcons.mock.calls[0][0]]).toEqual(['hash', 'signature']);
    // Nothing remembered: nothing to load.
    preloadIcons.mockClear();
    showRememberedPagesOf([plugin({ id: 'none', name: 'None' })]);
    expect(preloadIcons).not.toHaveBeenCalled();
  });

  it('are replaced in place by what the plugin declares when it starts', () => {
    showRememberedPages('a', 'A', [{ id: 'one', title: 'One' }]);
    showRememberedPages('b', 'B', [{ id: 'one', title: 'One' }]);
    // b starts first: a keeps its place before it.
    setPluginPages('b', 'B', [{ id: 'one', title: 'One', badge: 3 }]);
    setPluginPages('a', 'A', [{ id: 'one', title: 'Renamed' }]);
    expect(allPages().map((p) => `${p.pluginId}/${p.title}`)).toEqual(['a/Renamed', 'b/One']);
    expect(isRememberedOnly('a')).toBe(false);
    // A plugin that now declares none takes its entry away.
    setPluginPages('b', 'B', []);
    expect(ids()).toEqual(['a/one']);
  });

  it('never stand in for pages the plugin has already declared', () => {
    setPluginPages('a', 'A', [{ id: 'live', title: 'Live' }]);
    showRememberedPages('a', 'A', [{ id: 'old', title: 'Old' }]);
    expect(ids()).toEqual(['a/live']);
  });

  it('are taken down when the plugin is turned off or fails, but declared pages stay', () => {
    showRememberedPages('a', 'A', [{ id: 'one', title: 'One' }]);
    setPluginPages('b', 'B', [{ id: 'one', title: 'One' }]);
    const seen = vi.fn();
    const unsubscribe = subscribePages(seen);
    dropRememberedPages('a');
    dropRememberedPages('b');
    expect(ids()).toEqual(['b/one']);
    expect(seen).toHaveBeenCalledTimes(1);
    dropRememberedPages('a');
    expect(seen).toHaveBeenCalledTimes(1);
    unsubscribe();
    clearPluginPages('b');
    expect(ids()).toEqual([]);
  });
});

describe('settleRememberedPages, once the plugins have started', () => {
  it('takes down at once the remembered pages of a plugin that is not running', () => {
    showRememberedPages('a', 'A', [{ id: 'one', title: 'One' }]);
    settleRememberedPages([plugin({ id: 'a', status: 'enabled' })]);
    expect(ids()).toEqual([]);
  });

  it('gives a running plugin a while to declare its pages, then takes the remembered ones down', () => {
    vi.useFakeTimers();
    showRememberedPages('a', 'A', [{ id: 'one', title: 'One' }]);
    showRememberedPages('b', 'B', [{ id: 'one', title: 'One' }]);
    settleRememberedPages([plugin({ id: 'a', status: 'running' }), plugin({ id: 'b', status: 'running' })]);
    expect(ids()).toEqual(['a/one', 'b/one']);
    // b answers late, after an await in its activate().
    vi.advanceTimersByTime(REMEMBERED_PAGES_GRACE_MS - 1);
    setPluginPages('b', 'B', [{ id: 'one', title: 'One' }]);
    vi.advanceTimersByTime(1);
    expect(ids()).toEqual(['b/one']);
  });

  it('leaves alone the plugins with nothing remembered', () => {
    setPluginPages('a', 'A', [{ id: 'one', title: 'One' }]);
    settleRememberedPages([plugin({ id: 'a', status: 'enabled' }), plugin({ id: 'c', status: 'running' })]);
    expect(ids()).toEqual(['a/one']);
  });
});
