import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Disconnect in a plugin's Settings page: the plugin's onDisconnect may take
// up to 5 s before the credential goes. Meanwhile the button says it is busy
// and can't be pressed again.

vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ demoMode: false }) }));
vi.mock('@/components/plugins/plugin-iframe-slot', () => ({ PluginIframeSlot: () => null }));

const forget = vi.hoisted(() => ({
  resolve: null as null | ((ok: boolean) => void),
  accounts: [{ credentialId: 'nc', label: 'Nextcloud', origin: 'https://cloud.example', username: 'alice', connected: true }] as unknown[],
  renamed: false,
  changed: null as null | ((pluginId: string) => void),
  /** When set, list reads wait here and are answered by the test, in any order. */
  pending: null as null | Array<(accounts: unknown[]) => void>,
}));
vi.mock('@/lib/plugin-sandbox/connect-dialog', () => ({
  credentialOverview: () => (forget.pending ? new Promise<unknown[]>((resolve) => { forget.pending!.push(resolve); }) : Promise.resolve(forget.accounts)).then((credentials) => ({ credentials, admin: [], adminOrigins: [], renamed: forget.renamed })),
  forgetCredentials: () => new Promise<boolean>((resolve) => { forget.resolve = resolve; }),
  subscribeConnectedAccounts: (fn: (pluginId: string) => void) => { forget.changed = fn; return () => { forget.changed = null; }; },
}));

import { PluginSettingsPage } from '../plugins-settings';
import { usePluginStore } from '@/stores/plugin-store';
import { usePolicyStore } from '@/stores/policy-store';
import type { InstalledPlugin } from '@/lib/plugin-types';

const plugin = {
  id: 'nextcloud', name: 'Nextcloud', version: '1.0.0', author: 'Bulwark', description: '',
  type: 'ui-extension', permissions: ['http:proxy'], entrypoint: 'index.js', enabled: true, status: 'running', managed: true, settings: {},
  credentials: { nc: { scope: 'user', label: 'Nextcloud' } },
} as unknown as InstalledPlugin;

describe('Disconnect of a connected account', () => {
  it('is busy while the plugin and the server take the account down, and the row goes after', async () => {
    usePolicyStore.setState({ loaded: true, isFeatureEnabled: () => true, isPluginForceEnabled: () => false } as never);
    usePluginStore.setState({ plugins: [plugin], initialized: true, initializePlugins: vi.fn() } as never);
    render(<PluginSettingsPage pluginId="nextcloud" />);
    const button = await screen.findByRole('button', { name: 'disconnect' });
    expect(button).not.toBeDisabled();

    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');

    // A plugin that hasn't started is started first (it isn't here), then the credential goes.
    await waitFor(() => expect(forget.resolve).not.toBeNull());
    await act(async () => { forget.resolve?.(true); });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'disconnect' })).toBeNull());
  });

  it('shows an account the plugin connected from its own part of the page, without a reload', async () => {
    forget.accounts = [];
    usePolicyStore.setState({ loaded: true, isFeatureEnabled: () => true, isPluginForceEnabled: () => false } as never);
    usePluginStore.setState({ plugins: [plugin], initialized: true, initializePlugins: vi.fn() } as never);
    render(<PluginSettingsPage pluginId="nextcloud" />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole('button', { name: 'disconnect' })).toBeNull();

    forget.accounts = [{ credentialId: 'nc', label: 'Nextcloud', origin: 'https://cloud.example', username: 'alice', connected: true }];
    await act(async () => { forget.changed?.('nextcloud'); });
    expect(await screen.findByRole('button', { name: 'disconnect' })).toBeInTheDocument();
  });

  it('says to connect again when accounts from before can\'t show here', async () => {
    Object.assign(forget, { accounts: [], renamed: true });
    usePolicyStore.setState({ loaded: true, isFeatureEnabled: () => true, isPluginForceEnabled: () => false } as never);
    usePluginStore.setState({ plugins: [plugin], initialized: true, initializePlugins: vi.fn() } as never);
    const page = render(<PluginSettingsPage pluginId="nextcloud" />);
    expect(await screen.findByText('connect_again')).toBeInTheDocument();
    page.unmount();
    forget.accounts = [{ credentialId: 'nc', label: 'Nextcloud', origin: 'https://cloud.example', connected: true }];
    render(<PluginSettingsPage pluginId="nextcloud" />);
    await screen.findByRole('button', { name: 'disconnect' });
    expect(screen.queryByText('connect_again')).toBeNull();
    forget.renamed = false;
  });

  it('keeps the latest list when a connect and a disconnect answer out of order', async () => {
    forget.accounts = [];
    forget.pending = [];
    usePolicyStore.setState({ loaded: true, isFeatureEnabled: () => true, isPluginForceEnabled: () => false } as never);
    usePluginStore.setState({ plugins: [plugin], initialized: true, initializePlugins: vi.fn() } as never);
    render(<PluginSettingsPage pluginId="nextcloud" />);
    await act(async () => { forget.pending![0]([]); });
    const account = { credentialId: 'nc', label: 'Nextcloud', origin: 'https://cloud.example', connected: true };
    // Connected (read 1), then the plugin dropped the key it found wrong (read 2); read 2 answers first.
    await act(async () => { forget.changed?.('nextcloud'); forget.changed?.('nextcloud'); });
    await act(async () => { forget.pending![2]([]); });
    await act(async () => { forget.pending![1]([account]); });
    expect(screen.queryByRole('button', { name: 'disconnect' })).toBeNull();
    forget.pending = null;
  });
});
