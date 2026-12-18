import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { clearAllPluginStorage, clearPluginStorageForAccount } from '../storage-scope';
import { avatarHandlersChanged, pluginAvatarFor, resetAvatarResolve, setAvatarAsker, watchAvatar } from '../avatar-resolve';
import { setKnownPlugins } from '../known-plugins';
import { AVATARS_PREFIX, forgetAllPluginHostKeys } from '../host-keys';
import { register as registerActive, deregister as deregisterActive } from '../registry';
import { readerMessageKey, readerNoticesFor, resetReaderNotices, setReaderNotices } from '../reader-notices';

// A sign-out cleared api.storage of the account, but the sender pictures
// plugins resolved (up to 500 of the account's correspondents, in plain text)
// stayed in localStorage for the next person at the browser, and in memory,
// where a write still waiting put them back. So did what plugins said about
// the account's messages in the reader.

function plugin(id: string, permissions: string[] = []): InstalledPlugin {
  return {
    id, name: id, version: '1.5.0', author: 't', description: '', type: 'hook', permissions: permissions as never, grantedPermissions: permissions as never,
    entrypoint: 'index.js', enabled: true, status: 'running', settings: {}, managed: true,
  } as InstalledPlugin;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PICTURE = 'https://www.gravatar.com/avatar/zoe';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  setAvatarAsker(null);
  setKnownPlugins([], false);
  resetAvatarResolve();
  resetReaderNotices();
  deregisterActive('notes');
});

async function resolvedPicture(account: string, answer: () => Promise<unknown>): Promise<void> {
  setKnownPlugins([plugin('gravatar')], true);
  setAvatarAsker(answer);
  avatarHandlersChanged(['gravatar']);
  await vi.advanceTimersByTimeAsync(350);
  watchAvatar(account, 'zoe@corp.example.net');
}

describe('sender pictures at sign-out', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('go from memory and storage, with the write that was still waiting', async () => {
    await resolvedPicture('acc-1', async () => PICTURE);
    await vi.advanceTimersByTimeAsync(10);
    expect(pluginAvatarFor('acc-1', 'zoe@corp.example.net')).toBe(PICTURE);

    clearPluginStorageForAccount('acc-1');
    expect(pluginAvatarFor('acc-1', 'zoe@corp.example.net')).toBeNull();
    await vi.advanceTimersByTimeAsync(2100);
    expect(localStorage.getItem(AVATARS_PREFIX + 'acc-1')).toBeNull();
  });

  it('an answer that arrives after the sign-out is not kept', async () => {
    let answer: (url: string) => void = () => {};
    await resolvedPicture('acc-1', () => new Promise((resolve) => { answer = resolve; }));
    clearPluginStorageForAccount('acc-1');
    answer(PICTURE);
    await vi.advanceTimersByTimeAsync(2100);
    expect(pluginAvatarFor('acc-1', 'zoe@corp.example.net')).toBeNull();
    expect(localStorage.getItem(AVATARS_PREFIX + 'acc-1')).toBeNull();
  });

  it('go from storage also when nothing loaded them on this page; other accounts keep theirs until everyone signs out', () => {
    localStorage.setItem(AVATARS_PREFIX + 'acc-1', '{"sig":"x","resolvers":["gravatar"],"entries":{"zoe@corp.example.net":["https://x",1]}}');
    localStorage.setItem(AVATARS_PREFIX + 'acc-2', '{"sig":"x","resolvers":["gravatar"],"entries":{"bob@corp.example.net":["https://y",1]}}');
    clearPluginStorageForAccount('acc-1');
    expect(localStorage.getItem(AVATARS_PREFIX + 'acc-1')).toBeNull();
    expect(localStorage.getItem(AVATARS_PREFIX + 'acc-2')).not.toBeNull();
    clearAllPluginStorage();
    expect(localStorage.getItem(AVATARS_PREFIX + 'acc-2')).toBeNull();
  });
});

describe('reader notices at sign-out', () => {
  it('go with the account', () => {
    registerActive({ plugin: plugin('notes', ['ui:email-banner']), code: '', tier: 'untrusted', background: {}, slotOffers: [], hookDisposables: [] } as never);
    setReaderNotices('notes', { id: 'm1', accountId: 'c' }, [{ id: 'n1', title: 'Contract with Eve' }]);
    expect(readerNoticesFor(readerMessageKey('m1', 'c')).map((n) => n.title)).toEqual(['Contract with Eve']);
    clearPluginStorageForAccount('acc-1');
    expect(readerNoticesFor(readerMessageKey('m1', 'c'))).toEqual([]);
  });
});

describe('detail rows at sign-out', () => {
  it('go with the account', async () => {
    const { emailHooks } = await import('@/lib/plugin-hooks');
    const { askDetailRows, detailGroupsFor, resetDetailRows } = await import('../detail-rows');
    registerActive({ plugin: plugin('notes', ['ui:email-details']), code: '', tier: 'untrusted', background: {}, slotOffers: [], hookDisposables: [] } as never);
    const handle = emailHooks.onEmailDetailRows.register('notes', (() => [{ id: 'g', rows: [{ label: 'Case', value: 'Eve v. Bob' }] }]) as never);
    try {
      askDetailRows('c/m1', () => ({ id: 'm1' }) as never);
      await wait(50);
      expect(detailGroupsFor('c/m1').flatMap((g) => g.rows.map((r) => r.value))).toEqual(['Eve v. Bob']);
      clearPluginStorageForAccount('acc-1');
      expect(detailGroupsFor('c/m1')).toEqual([]);
    } finally {
      handle.dispose();
      resetDetailRows();
    }
  });
});

describe('a wipe of the whole device', () => {
  it('takes every key of the plugin system but the installed list, which its store empties', () => {
    const keys = ['plugin-avatars:acc-1', 'plugin:notes:@acc-1:x', 'plugin-sync:@acc-1', 'plugin-slot-heights:a', 'plugin-should-show:a',
      'plugin-pages-order', 'bulwark:sieve-removed-plugins', 'server-managed-plugin-ids', 'pluginSidePanelWidth', 'plugin-sidebar-calendar-colors'];
    for (const key of [...keys, 'plugin-storage', 'settings-storage']) localStorage.setItem(key, '1');
    forgetAllPluginHostKeys();
    expect(keys.filter((key) => localStorage.getItem(key) !== null)).toEqual([]);
    expect(localStorage.getItem('plugin-storage')).toBe('1');
    expect(localStorage.getItem('settings-storage')).toBe('1');
  });
});
