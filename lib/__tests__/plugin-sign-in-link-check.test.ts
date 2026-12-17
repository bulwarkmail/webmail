// A plugin's sign-in flow (proxy.connect in `signin` mode, Nextcloud's Login
// Flow v2): the user approves the server in the host's Connect dialog, then
// the plugin opens that server's sign-in page with ui.openExternalUrl. Other
// plugins' link checks (External Link Warning) used to ask about that page
// again, showing its one-time token, and the sign-in window never opened in
// time. They still see every other link.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '@/lib/plugin-types';

const registry = await import('@/lib/plugin-sandbox/registry');
const { dispatchApiCall } = await import('@/lib/plugin-sandbox/host-api');
const { requestConnect, currentConnect, cancelConnectFor } = await import('@/lib/plugin-sandbox/connect-dialog');
const { clearAllHooks, uiHooks } = await import('@/lib/plugin-hooks');

function plugin(id: string): InstalledPlugin {
  return {
    id, name: `Plugin ${id}`, version: '1.0.0', author: '', description: '', type: 'ui-extension', bundleHash: 'abc',
    permissions: ['http:proxy'] as InstalledPlugin['permissions'], grantedPermissions: ['http:proxy'] as InstalledPlugin['permissions'],
    entrypoint: 'index.js', enabled: true, status: 'running', settings: {}, managed: true,
  };
}

const cloud = plugin('cloud');
const other = plugin('other');
let checked: string[];
let open: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  for (const p of [cloud, other]) {
    registry.register({ plugin: p, code: '', tier: 'untrusted', background: {} as never, slotOffers: [], hookDisposables: [] });
  }
  checked = [];
  // A link check that stops every link it is asked about.
  uiHooks.onBeforeExternalLink.register('link-check', (ctx: { href: string }) => { checked.push(ctx.href); return false; });
  open = vi.spyOn(window, 'open').mockReturnValue(null);
});

afterEach(() => {
  cancelConnectFor('cloud');
  clearAllHooks();
  for (const id of ['cloud', 'other']) registry.deregister(id);
  vi.restoreAllMocks();
});

async function approveSignIn(pluginId: string, origin: string) {
  const pending = requestConnect({
    pluginId, pluginName: `Plugin ${pluginId}`, credentialId: 'account',
    spec: { label: 'Cloud', scope: 'user', inject: { type: 'basic' } }, mode: 'signin',
  });
  currentConnect()!.resolve({ connected: false, origin });
  await pending;
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('a plugin opening the sign-in page of the server the user just approved', () => {
  it('goes through other plugins\' link checks without an approval', async () => {
    await dispatchApiCall(cloud, 'ui.openExternalUrl', ['https://cloud.example.org/login/v2/flow/t0k3n']);
    await settle();
    expect(checked).toEqual(['https://cloud.example.org/login/v2/flow/t0k3n']);
    expect(open).not.toHaveBeenCalled();
  });

  it('opens it without asking them once the user approved that server for the plugin', async () => {
    await approveSignIn('cloud', 'https://cloud.example.org');
    await dispatchApiCall(cloud, 'ui.openExternalUrl', ['https://cloud.example.org/login/v2/flow/t0k3n']);
    await settle();
    expect(checked).toEqual([]);
    expect(open).toHaveBeenCalledTimes(1);
    expect(String(open.mock.calls[0][0])).toBe('https://cloud.example.org/login/v2/flow/t0k3n');
  });

  it('still asks about any other server, and about the same server opened by another plugin', async () => {
    await approveSignIn('cloud', 'https://cloud.example.org');
    await dispatchApiCall(cloud, 'ui.openExternalUrl', ['https://elsewhere.example/phish']);
    await dispatchApiCall(other, 'ui.openExternalUrl', ['https://cloud.example.org/login/v2/flow/t0k3n']);
    await settle();
    expect(checked).toEqual(['https://elsewhere.example/phish', 'https://cloud.example.org/login/v2/flow/t0k3n']);
    expect(open).not.toHaveBeenCalled();
  });
});
