import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key, useLocale: () => 'de' }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ demoMode: false }) }));
vi.mock('@/components/plugins/plugin-iframe-slot', () => ({ PluginIframeSlot: () => null }));

import { PluginSettingsPage } from '../plugins-settings';
import { usePluginStore } from '@/stores/plugin-store';
import { usePolicyStore } from '@/stores/policy-store';
import type { InstalledPlugin } from '@/lib/plugin-types';

// A plugin whose manifest uses every field option the host draws.
const SCHEMA = {
  size: { type: 'number', label: 'Image size', default: 160, min: 16, max: 512, unit: 'unit.px' },
  rating: { type: 'select', label: 'Rating', default: 'g', options: [{ value: 'g', label: 'rating.g' }, { value: 'pg', label: 'rating.pg' }, 'x'] },
  domains: { type: 'list', label: 'Safe domains', default: [], items: 'domain', placeholder: 'example.org' },
  name: { type: 'string', label: 'Folder', default: 'Mail', placeholder: 'Mail attachments', pattern: '[^/]+', error: 'folder.error' },
  notify: { type: 'boolean', label: 'Notify', default: false },
  days: { type: 'number', label: 'Days before', default: 3, min: 0, max: 30, visibleWhen: { notify: true } },
  token: { type: 'secret', label: 'Token', default: '' },
  intro: { type: 'string', label: 'Intro', default: '', multiline: true, group: 'group.texts', help: { text: 'intro.help', url: 'https://example.org/help' } },
};

const PLUGIN = {
  id: 'demo', name: 'Demo', version: '1.2.3', author: 'Bulwark', description: 'd', type: 'hook', permissions: [], entrypoint: 'index.js',
  enabled: true, status: 'running', managed: true, settings: {},
  settingsSchema: SCHEMA,
  locales: { de: { 'unit.px': 'Pixel', 'rating.g': 'Für alle', 'group.texts': 'Texte', 'folder.error': 'Ohne Schrägstrich schreiben.' } },
} as unknown as InstalledPlugin;

function stored(): Record<string, unknown> {
  return usePluginStore.getState().plugins[0].settings;
}

function rowOf(label: string): HTMLElement {
  return screen.getByText(label).closest('[data-search-label]') as HTMLElement;
}

beforeEach(() => {
  usePolicyStore.setState({ loaded: true, isFeatureEnabled: () => true, isPluginForceEnabled: () => false } as never);
  usePluginStore.setState({ plugins: [{ ...PLUGIN, settings: {} }], initialized: true, initializePlugins: vi.fn() } as never);
});

describe('a plugin\'s settings page', () => {
  it('saves a number when the field is left, and refuses one out of range with what to type instead', () => {
    render(<PluginSettingsPage pluginId="demo" />);
    const size = within(rowOf('Image size')).getByRole('spinbutton');
    expect(size).toHaveValue(160);
    expect(within(rowOf('Image size')).getByText('Pixel')).toBeInTheDocument();

    fireEvent.change(size, { target: { value: '900' } });
    expect(stored().size).toBeUndefined();
    fireEvent.blur(size);
    expect(stored().size).toBeUndefined();
    expect(within(rowOf('Image size')).getByRole('alert')).toHaveTextContent('error_number_range');
    expect(size).toHaveAttribute('aria-invalid', 'true');

    fireEvent.change(size, { target: { value: '200' } });
    fireEvent.keyDown(size, { key: 'Enter' });
    expect(stored().size).toBe(200);
    expect(within(rowOf('Image size')).queryByRole('alert')).toBeNull();
  });

  it('saves text on leaving the field, not on every key, and keeps what is typed when the page goes away', () => {
    const { unmount } = render(<PluginSettingsPage pluginId="demo" />);
    const folder = within(rowOf('Folder')).getByRole('textbox');
    expect(folder).toHaveAttribute('placeholder', 'Mail attachments');

    fireEvent.change(folder, { target: { value: 'Inbox/Sub' } });
    fireEvent.blur(folder);
    // The plugin's own words say how to fix it.
    expect(within(rowOf('Folder')).getByRole('alert')).toHaveTextContent('Ohne Schrägstrich schreiben.');
    expect(stored().name).toBeUndefined();

    fireEvent.change(folder, { target: { value: 'Attachments' } });
    expect(stored().name).toBeUndefined();
    unmount();
    expect(stored().name).toBe('Attachments');
  });

  it('shows option labels from the plugin\'s translations and stores the value', () => {
    render(<PluginSettingsPage pluginId="demo" />);
    const select = within(rowOf('Rating')).getByRole('combobox');
    expect(within(select).getByRole('option', { name: 'Für alle' })).toBeInTheDocument();
    expect(within(select).getByRole('option', { name: 'rating.pg' })).toBeInTheDocument();
    expect(within(select).getByRole('option', { name: 'x' })).toBeInTheDocument();

    fireEvent.change(select, { target: { value: 'pg' } });
    expect(stored().rating).toBe('pg');
  });

  it('adds the valid entries of a pasted list and leaves the refused one in the field', () => {
    render(<PluginSettingsPage pluginId="demo" />);
    const input = screen.getByLabelText('Safe domains');
    fireEvent.paste(input, { clipboardData: { getData: () => 'a.example, bad entry, b.example' } });
    expect(stored().domains).toEqual(['a.example', 'b.example']);
    expect(input).toHaveValue('bad entry');
    expect(within(rowOf('Safe domains')).getByRole('alert')).toHaveTextContent('error_domain');
  });

  it('takes list entries as tags, tidied, and refuses one that is not a domain', () => {
    render(<PluginSettingsPage pluginId="demo" />);
    const input = screen.getByLabelText('Safe domains');
    expect(input).toHaveAttribute('placeholder', 'example.org');

    fireEvent.change(input, { target: { value: '@Example.org,' } });
    expect(stored().domains).toEqual(['example.org']);
    expect(screen.getByRole('button', { name: 'remove_entry' })).toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'https://bad.example/path' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(within(rowOf('Safe domains')).getByRole('alert')).toHaveTextContent('error_domain');
    expect(stored().domains).toEqual(['example.org']);

    fireEvent.click(screen.getByRole('button', { name: 'remove_entry' }));
    expect(stored().domains).toEqual([]);
  });

  it('shows a field only while the switch it depends on is on, under that switch', () => {
    render(<PluginSettingsPage pluginId="demo" />);
    expect(screen.queryByText('Days before')).toBeNull();

    fireEvent.click(within(rowOf('Notify')).getByRole('switch'));
    expect(stored().notify).toBe(true);
    expect(rowOf('Days before').className).toMatch(/ms-4/);
  });

  it('hides a secret until asked and draws grouped fields under their heading, with help and a link', () => {
    render(<PluginSettingsPage pluginId="demo" />);
    const token = within(rowOf('Token')).getByLabelText('Token');
    expect(token).toHaveAttribute('type', 'password');
    fireEvent.click(within(rowOf('Token')).getByRole('button', { name: 'show_secret' }));
    expect(token).toHaveAttribute('type', 'text');

    const texts = screen.getByRole('heading', { name: 'Texte' }).closest('[data-settings-section]') as HTMLElement;
    const intro = within(texts).getByLabelText('Intro');
    expect(intro.tagName).toBe('TEXTAREA');
    expect(within(texts).getByRole('button', { name: 'help_label' })).toHaveAccessibleDescription('intro.help');
    expect(within(texts).getByRole('link', { name: 'learn_more' })).toHaveAttribute('href', 'https://example.org/help');
  });

  it('puts every setting back to its default from the details', async () => {
    usePluginStore.setState({ plugins: [{ ...PLUGIN, settings: { size: 300, rating: 'pg', domains: ['a.org'] } }] } as never);
    render(<PluginSettingsPage pluginId="demo" />);
    expect(within(rowOf('Image size')).getByRole('spinbutton')).toHaveValue(300);

    fireEvent.click(screen.getByRole('button', { name: 'reset_button' }));
    const question = await screen.findByRole('group', { name: 'reset_title reset_message' });
    await act(async () => { fireEvent.click(within(question).getByRole('button', { name: 'reset_button' })); });

    expect(stored()).toMatchObject({ size: 160, rating: 'g', domains: [] });
    expect(within(rowOf('Image size')).getByRole('spinbutton')).toHaveValue(160);
    expect(screen.queryByRole('button', { name: 'reset_button' })).toBeNull();
  });
});
