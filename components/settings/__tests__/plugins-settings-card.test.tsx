import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key, useLocale: () => 'en' }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ demoMode: false }) }));

import { PluginSettingsPage, PluginsSettings } from '../plugins-settings';
import { usePluginStore } from '@/stores/plugin-store';
import { usePolicyStore } from '@/stores/policy-store';
import type { InstalledPlugin } from '@/lib/plugin-types';

const plugin = (overrides: Partial<InstalledPlugin>) => ({
  id: 'send-checks', name: 'Send Checks', version: '1.0.0', author: 'Bulwark',
  description: 'Checks for IBAN and card numbers before a message is sent.',
  type: 'hook', permissions: [], entrypoint: 'index.js', enabled: false, status: 'installed', managed: true, settings: {},
  ...overrides,
}) as InstalledPlugin;

function show(plugins: InstalledPlugin[]) {
  usePolicyStore.setState({ loaded: true, isFeatureEnabled: () => true, isPluginForceEnabled: () => false } as never);
  usePluginStore.setState({ plugins, initialized: true, initializePlugins: vi.fn() } as never);
  render(<PluginsSettings />);
}

describe('a plugin in the user\'s list', () => {
  it('says what it does without opening it', () => {
    show([plugin({})]);
    expect(screen.getByTestId('plugin-description')).toHaveTextContent('Checks for IBAN and card numbers before a message is sent.');
  });

  it('has no "Off" or "On" word next to its switch', () => {
    show([plugin({}), plugin({ id: 'b', name: 'B', enabled: true, status: 'running' })]);
    expect(screen.queryByText('status_installed')).toBeNull();
    expect(screen.queryByText('status_running')).toBeNull();
    expect(screen.getAllByRole('switch')).toHaveLength(2);
  });

  it('still says when something is wrong, and what', () => {
    show([plugin({ status: 'error', error: 'auto-disabled' })]);
    expect(screen.getByText('error_auto_disabled')).toBeInTheDocument();
  });

  it('says there is a problem when it has no words for it', () => {
    show([plugin({ status: 'error' })]);
    expect(screen.getByText('status_error')).toBeInTheDocument();
  });

  it('opens the page of the plugin from its row', () => {
    const opened: unknown[] = [];
    const listener = (e: Event) => opened.push((e as CustomEvent).detail);
    window.addEventListener('settings-tab-change', listener);
    try {
      show([plugin({})]);
      fireEvent.click(screen.getByRole('button', { name: 'open' }));
      expect(opened).toEqual(['plugin:send-checks']);
    } finally {
      window.removeEventListener('settings-tab-change', listener);
    }
  });

  // A plugin the server refuses, or whose signature this page couldn't check: the card's own words.
  it.each(['server-refused', 'signature-unchecked', 'signing-key-gone', 'signing-key-changed'])('says %s in the language of the app', (error) => {
    show([plugin({ status: 'error', error, managed: true })]);
    expect(screen.getByText(`error_${error.replace(/-/g, '_')}`)).toBeInTheDocument();
  });
});

// #2274: what the admin can't decide for this person, and the way to take it back.
describe('the page of a plugin that asks this person for their devices', () => {
  const openPage = (overrides: Partial<InstalledPlugin>) => {
    const setUserPermission = vi.fn();
    usePolicyStore.setState({ loaded: true, isFeatureEnabled: () => true, isPluginForceEnabled: () => false } as never);
    usePluginStore.setState({
      plugins: [plugin({ tier: 'privileged', permissions: ['crypto:full', 'media:microphone', 'media:camera'], ...overrides })],
      initialized: true, initializePlugins: vi.fn(async () => {}), setUserPermission,
    } as never);
    render(<PluginSettingsPage pluginId="send-checks" />);
    return setUserPermission;
  };

  it('shows each answer as a switch that changes it', () => {
    const setUserPermission = openPage({ grantedPermissions: ['media:microphone'] });
    const microphone = screen.getByRole('switch', { name: 'media_microphone.title' });
    const camera = screen.getByRole('switch', { name: 'media_camera.title' });
    expect(microphone).toBeChecked();
    expect(camera).not.toBeChecked();
    fireEvent.click(microphone);
    fireEvent.click(camera);
    expect(setUserPermission.mock.calls).toEqual([['send-checks', 'media:microphone', false], ['send-checks', 'media:camera', true]]);
  });

  it('has no such part for a plugin that asks for none', () => {
    openPage({ permissions: ['crypto:full', 'email:read'] });
    expect(screen.queryByText('allowed_heading')).toBeNull();
  });
});
