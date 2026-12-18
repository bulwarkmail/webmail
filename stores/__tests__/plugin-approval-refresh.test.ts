// After an administrator approved a plugin a user installed, the user's list
// kept "Waiting for approval" until the user flipped the switch again,
// through reloads. The next policy refresh now asks the server about the
// plugins still waiting.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '@/lib/plugin-types';

vi.mock('@/lib/announce', () => ({ announce: vi.fn() }));
const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: (...args: unknown[]) => mocks.apiFetch(...args),
}));
vi.mock('@/lib/plugin-sandbox/host-api-app', () => ({
  messagesFor: async () => ({ plugins: { settings: { toast_approved: 'Your administrator approved {name}. Turn it on to use it.', toast_approved_turn_on: 'Turn on' } } }),
}));

import { usePluginStore } from '@/stores/plugin-store';
import { usePolicyStore } from '@/stores/policy-store';
import { useToastStore } from '@/stores/toast-store';

function waiting(overrides: Partial<InstalledPlugin> = {}): InstalledPlugin {
  return {
    id: 'timezones', name: 'Time zone helper', version: '1.2.0', author: '', description: '', type: 'ui-extension',
    entrypoint: 'index.js', permissions: [], enabled: false, status: 'error', error: 'approval-pending',
    approvalStatus: 'pending', approvalHash: 'h1', settings: {},
    ...overrides,
  } as InstalledPlugin;
}

function answer(status: string) {
  mocks.apiFetch.mockImplementation(async (url: string) => {
    if (String(url).startsWith('/api/plugin-approval-status?pluginId=timezones&bundleHash=h1')) {
      return new Response(JSON.stringify({ status }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  });
}

/** A policy fetch lands, as on the tab coming back into view. */
async function policyRefresh() {
  usePolicyStore.setState({ fetching: true });
  usePolicyStore.setState({ fetching: false });
  await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 20));
}

beforeEach(() => {
  mocks.apiFetch.mockReset();
  useToastStore.setState({ toasts: [], waiting: [] });
  usePluginStore.setState({ plugins: [waiting()] });
});

describe('a plugin waiting for approval', () => {
  it('learns of the approval at the next policy refresh, without a reload', async () => {
    answer('approved');
    await policyRefresh();
    const plugin = usePluginStore.getState().plugins[0];
    expect(plugin).toMatchObject({ approvalStatus: 'approved', status: 'disabled', enabled: false });
    expect(plugin.error).toBeUndefined();
    await vi.waitFor(() => expect(useToastStore.getState().toasts.map((t) => t.title)).toEqual(['Your administrator approved Time zone helper. Turn it on to use it.']));
    expect(useToastStore.getState().toasts[0].action?.label).toBe('Turn on');
  });

  it('shows a denial as one', async () => {
    answer('denied');
    await policyRefresh();
    expect(usePluginStore.getState().plugins[0]).toMatchObject({ approvalStatus: 'denied', error: 'approval-denied' });
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it('stays waiting while the server says so', async () => {
    answer('pending');
    await policyRefresh();
    expect(usePluginStore.getState().plugins[0]).toMatchObject({ approvalStatus: 'pending', error: 'approval-pending' });
  });
});
