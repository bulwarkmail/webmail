import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '@/lib/plugin-types';

vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ devMode: false }) }));

import { Avatar } from '../avatar';
import { avatarHooks } from '@/lib/plugin-hooks';
import { pluginErrorTracker } from '@/lib/plugin-hook-bus';
import { setKnownPlugins } from '@/lib/plugin-sandbox/known-plugins';
import { FAILED_TTL_MS, MAX_ENTRIES, pluginAvatarFor, resetAvatarResolve, watchAvatar } from '@/lib/plugin-sandbox/avatar-resolve';
import { AVATARS_PREFIX, forgetHostKeysOf } from '@/lib/plugin-sandbox/host-keys';
import { useAuthStore } from '@/stores/auth-store';

// Plugin avatars (onAvatarResolve, Gravatar and Libravatar): asked while an
// avatar is shown, asked again when a resolving plugin starts or changes,
// remembered per account for the next page load.

function plugin(id: string, settings: Record<string, unknown> = {}, extra: Partial<InstalledPlugin> = {}): InstalledPlugin {
  return {
    id, name: id, version: '1.5.0', author: 't', description: '', type: 'hook', permissions: [], grantedPermissions: [],
    entrypoint: 'index.js', enabled: true, status: 'running', settings, managed: true, ...extra,
  } as InstalledPlugin;
}

// The settle delay and the delayed write to storage run on fake timers.
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const src = (container: HTMLElement) => container.querySelector('img')?.getAttribute('src') ?? null;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  localStorage.clear();
  useAuthStore.setState({ activeAccountId: 'acc-1' } as never);
});

afterEach(() => {
  avatarHooks.onAvatarResolve.clear();
  pluginErrorTracker.resetAll();
  setKnownPlugins([]);
  resetAvatarResolve();
  vi.useRealTimers();
});

describe('plugin avatars', () => {
  it('appear on an avatar drawn before the plugin started', async () => {
    setKnownPlugins([plugin('gravatar')]);
    const { container } = render(<Avatar name="Zoe" email="zoe@corp.example.net" disableFavicon />);
    expect(src(container)).toBeNull();
    const handler = vi.fn(async () => 'https://www.gravatar.com/avatar/zoe');
    avatarHooks.onAvatarResolve.register('gravatar', handler as never);
    await wait(400);
    expect(src(container)).toBe('https://www.gravatar.com/avatar/zoe');
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('ask once per address however many avatars show it', async () => {
    setKnownPlugins([plugin('gravatar')]);
    const handler = vi.fn(async () => 'https://www.gravatar.com/avatar/zoe');
    avatarHooks.onAvatarResolve.register('gravatar', handler as never);
    await wait(400);
    const { container } = render(<div>{[1, 2, 3].map((i) => <Avatar key={i} name="Zoe" email="Zoe@corp.example.net" />)}</div>);
    await wait(50);
    expect([...container.querySelectorAll('img')].map((i) => i.getAttribute('src'))).toEqual(Array(3).fill('https://www.gravatar.com/avatar/zoe'));
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('are drawn from the first render of the next page load, before the plugin starts', async () => {
    setKnownPlugins([plugin('gravatar')]);
    avatarHooks.onAvatarResolve.register('gravatar', (async () => 'https://www.gravatar.com/avatar/zoe') as never);
    await wait(400);
    render(<Avatar name="Zoe" email="zoe@corp.example.net" disableFavicon />).unmount();
    await wait(2100);
    expect(localStorage.getItem(AVATARS_PREFIX + 'acc-1')).toContain('gravatar.com/avatar/zoe');

    // A new page: nothing in memory, the plugin has not started.
    avatarHooks.onAvatarResolve.clear();
    resetAvatarResolve();
    setKnownPlugins([plugin('gravatar', {}, { status: 'enabled' })]);
    const { container } = render(<Avatar name="Zoe" email="zoe@corp.example.net" disableFavicon />);
    expect(src(container)).toBe('https://www.gravatar.com/avatar/zoe');
    // Another account of this browser has its own.
    expect(pluginAvatarFor('acc-2', 'zoe@corp.example.net')).toBeNull();
  });

  it('are not drawn once the plugin is off, and go with the plugin', async () => {
    setKnownPlugins([plugin('gravatar')]);
    avatarHooks.onAvatarResolve.register('gravatar', (async () => 'https://www.gravatar.com/avatar/zoe') as never);
    await wait(400);
    render(<Avatar name="Zoe" email="zoe@corp.example.net" disableFavicon />).unmount();
    await wait(2100);
    avatarHooks.onAvatarResolve.clear();
    resetAvatarResolve();
    setKnownPlugins([plugin('gravatar', {}, { enabled: false, status: 'installed' })]);
    const { container } = render(<Avatar name="Zoe" email="zoe@corp.example.net" disableFavicon />);
    expect(src(container)).toBeNull();

    forgetHostKeysOf('gravatar');
    expect(localStorage.getItem(AVATARS_PREFIX + 'acc-1')).toBeNull();
  });

  /** What `id` gave for zoe on this account, with these settings, on an earlier page. */
  async function remembered(account: string, id: string, settings: Record<string, unknown> = {}): Promise<void> {
    useAuthStore.setState({ activeAccountId: account } as never);
    setKnownPlugins([plugin(id, settings)]);
    avatarHooks.onAvatarResolve.register(id, (async () => `https://${id}.example/zoe`) as never);
    await wait(400);
    render(<Avatar name="Zoe" email="zoe@corp.example.net" disableFavicon />).unmount();
    await wait(2100);
    avatarHooks.onAvatarResolve.clear();
    resetAvatarResolve();
  }

  it('of a plugin turned off since are not drawn on another account, also while another plugin answers', async () => {
    await remembered('acc-2', 'libravatar');
    setKnownPlugins([plugin('libravatar', {}, { enabled: false, status: 'installed' }), plugin('gravatar')]);
    avatarHooks.onAvatarResolve.register('gravatar', (async () => null) as never);
    await wait(400);
    expect(pluginAvatarFor('acc-2', 'zoe@corp.example.net')).toBeNull();
  });

  it('go when their plugin is turned off while another one answers', async () => {
    setKnownPlugins([plugin('libravatar'), plugin('gravatar')]);
    avatarHooks.onAvatarResolve.register('libravatar', (async () => 'https://libravatar.example/zoe') as never);
    avatarHooks.onAvatarResolve.register('gravatar', (async () => null) as never);
    await wait(400);
    render(<Avatar name="Zoe" email="zoe@corp.example.net" disableFavicon />).unmount();
    await wait(50);
    expect(pluginAvatarFor('acc-1', 'zoe@corp.example.net')).toBe('https://libravatar.example/zoe');
    setKnownPlugins([plugin('libravatar', {}, { enabled: false, status: 'installed' }), plugin('gravatar')]);
    expect(pluginAvatarFor('acc-1', 'zoe@corp.example.net')).toBeNull();
  });

  it('from other settings are asked for again on an account opened while the plugin runs', async () => {
    await remembered('acc-2', 'gravatar', { size: 80 });
    setKnownPlugins([plugin('gravatar', { size: 200 })]);
    const handler = vi.fn(async () => 'https://gravatar.example/zoe?s=200');
    avatarHooks.onAvatarResolve.register('gravatar', handler as never);
    await wait(400);
    const { container } = render(<Avatar name="Zoe" email="zoe@corp.example.net" disableFavicon />);
    expect(src(container)).toBe('https://gravatar.example/zoe');
    await wait(50);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(src(container)).toBe('https://gravatar.example/zoe?s=200');
  });

  it('are asked again when the plugin\'s settings change, keeping the old picture until the answer', async () => {
    setKnownPlugins([plugin('gravatar', { size: 80 })]);
    let size = 80;
    let release: () => void = () => {};
    const handler = vi.fn(async () => {
      if (size !== 80) await new Promise<void>((r) => { release = r; });
      return `https://www.gravatar.com/avatar/zoe?s=${size}`;
    });
    avatarHooks.onAvatarResolve.register('gravatar', handler as never);
    await wait(400);
    const { container } = render(<Avatar name="Zoe" email="zoe@corp.example.net" disableFavicon />);
    await wait(50);
    expect(src(container)).toBe('https://www.gravatar.com/avatar/zoe?s=80');
    size = 200;
    act(() => setKnownPlugins([plugin('gravatar', { size: 200 })]));
    await wait(400);
    expect(handler).toHaveBeenCalledTimes(2);
    expect(src(container)).toBe('https://www.gravatar.com/avatar/zoe?s=80');
    release();
    await wait(20);
    expect(src(container)).toBe('https://www.gravatar.com/avatar/zoe?s=200');
  });

  /** An avatar for zoe comes on screen and goes again. */
  const show = async () => {
    render(<Avatar name="Zoe" email="zoe@corp.example.net" disableFavicon />).unmount();
    await wait(6000);
  };

  it.each([
    ['failed', () => Promise.reject(new Error('network'))],
    ['ran out of time', () => new Promise(() => {})],
  ])('are asked for again minutes after a lookup that %s, also on the next page', async (_name, noAnswer) => {
    setKnownPlugins([plugin('gravatar')]);
    const handler = vi.fn<() => Promise<unknown>>(noAnswer);
    avatarHooks.onAvatarResolve.register('gravatar', handler as never);
    await wait(400);
    await show();
    expect(localStorage.getItem(AVATARS_PREFIX + 'acc-1')).toBeNull();
    await show();
    expect(handler).toHaveBeenCalledTimes(1);

    handler.mockImplementation(async () => 'https://www.gravatar.com/avatar/zoe');
    await wait(FAILED_TTL_MS);
    await show();
    expect(handler).toHaveBeenCalledTimes(2);
    expect(pluginAvatarFor('acc-1', 'zoe@corp.example.net')).toBe('https://www.gravatar.com/avatar/zoe');
  });

  it('leave the plugin on when several lookups fail in a minute, and are asked for again later', async () => {
    const turnedOff = vi.fn();
    pluginErrorTracker.setAutoDisableCallback(turnedOff);
    setKnownPlugins([plugin('gravatar')]);
    const handler = vi.fn(async (_url: unknown, { email }: { email: string }): Promise<string> => { throw new Error(`no network for ${email}`); });
    avatarHooks.onAvatarResolve.register('gravatar', handler as never);
    await wait(400);
    const people = ['ann', 'ben', 'cleo', 'dan'].map((name) => `${name}@corp.example.net`);
    const showAll = async () => {
      render(<>{people.map((email) => <Avatar key={email} name={email} email={email} disableFavicon />)}</>).unmount();
      await wait(1000);
    };
    await showAll();
    expect(handler).toHaveBeenCalledTimes(4);
    expect(turnedOff).not.toHaveBeenCalled();
    expect(pluginErrorTracker.isDisabled('gravatar')).toBe(false);

    await wait(FAILED_TTL_MS);
    await showAll();
    expect(handler).toHaveBeenCalledTimes(8);
  });

  it.each([null, undefined])('are not asked for again within the day after the answer %s', async (none) => {
    setKnownPlugins([plugin('gravatar')]);
    const handler = vi.fn(async () => none);
    avatarHooks.onAvatarResolve.register('gravatar', handler as never);
    await wait(400);
    await show();
    await wait(FAILED_TTL_MS);
    await show();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('stay when asking for them again fails', async () => {
    await remembered('acc-1', 'gravatar', { size: 80 });
    setKnownPlugins([plugin('gravatar', { size: 200 })]);
    const handler = vi.fn(async () => { throw new Error('network'); });
    avatarHooks.onAvatarResolve.register('gravatar', handler as never);
    await wait(400);
    await show();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(pluginAvatarFor('acc-1', 'zoe@corp.example.net')).toBe('https://gravatar.example/zoe');
  });

  it('keep at most MAX_ENTRIES addresses per account', async () => {
    setKnownPlugins([plugin('gravatar')]);
    avatarHooks.onAvatarResolve.register('gravatar', (async (_: unknown, { email }: { email: string }) => `https://g.example/${email}`) as never);
    await wait(400);
    const emails = Array.from({ length: MAX_ENTRIES + 5 }, (_, i) => `p${i}@corp.example.net`);
    // What each avatar on screen does (usePluginAvatar), without drawing 505 of them.
    const shown = emails.map((e) => watchAvatar('acc-1', e));
    await wait(100);
    shown.forEach((gone) => gone());
    expect(pluginAvatarFor('acc-1', emails[0])).toBeNull();
    expect(pluginAvatarFor('acc-1', emails[MAX_ENTRIES + 4])).toBe(`https://g.example/${emails[MAX_ENTRIES + 4]}`);
  });
});
