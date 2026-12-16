import { beforeEach, describe, expect, it, vi } from 'vitest';

// Settings lists a plugin's connected accounts. When the plugin connects or
// disconnects from its own frame on that page (or a sign-in flow finishes on
// the server), the list must follow without a reload.

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('../browser-navigation', async (load) => ({ ...await load<typeof import('../browser-navigation')>(), apiFetch }));

import { credentialOverview, deleteCredentials, requestConnect, subscribeConnectedAccounts } from '../plugin-sandbox/connect-dialog';

let accounts: Array<{ credentialId: string; connected: boolean; origin: string }>;
beforeEach(() => {
  accounts = [];
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') return new Response('{}', { status: 200 });
    return new Response(JSON.stringify({ credentials: accounts, admin: [] }), { status: 200 });
  });
});

describe('connected accounts change', () => {
  it('tells the list when the server answers with other accounts than before', async () => {
    const heard: string[] = [];
    const off = subscribeConnectedAccounts((id) => heard.push(id));
    await credentialOverview('immich');
    expect(heard).toEqual([]);
    accounts = [{ credentialId: 'personal', connected: true, origin: 'https://photos.example.com' }];
    await credentialOverview('immich');
    expect(heard).toEqual(['immich']);
    // The list reads again: same answer, no second notice.
    await credentialOverview('immich');
    expect(heard).toEqual(['immich']);
    off();
  });

  it('tells the list when an account is connected in the Connect dialog or removed', async () => {
    const heard: string[] = [];
    const off = subscribeConnectedAccounts((id) => heard.push(id));
    const pending = requestConnect({
      pluginId: 'papra', pluginName: 'Papra', credentialId: 'personal', mode: 'password',
      spec: { label: 'Papra', scope: 'user', inject: { type: 'header', name: 'Authorization' } },
    });
    const { currentConnect } = await import('../plugin-sandbox/connect-dialog');
    currentConnect()!.resolve({ connected: true });
    await pending;
    expect(heard).toEqual(['papra']);
    await deleteCredentials('papra', 'personal');
    expect(heard).toEqual(['papra', 'papra']);
    off();
  });
});
