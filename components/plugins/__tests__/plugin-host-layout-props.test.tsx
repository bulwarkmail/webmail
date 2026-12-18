/**
 * A plugin page or panel hears the host's layout: deviceType, and whether the
 * host's own header shows the title right above it (hostShowsTitle), so the
 * kit's PageHeader doesn't repeat it. Plugins used to check matchMedia
 * themselves for that.
 */
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { InstalledPlugin } from '@/lib/plugin-types';

const createSlotInstance = vi.fn((opts: { extraProps: Record<string, unknown> }) => {
  void opts;
  return { destroy: vi.fn(), updateProps: vi.fn(), setTheme: vi.fn(), initPromise: new Promise(() => {}) };
});
vi.mock('@/lib/plugin-sandbox/host-bridge', () => ({
  createSlotInstance: (opts: { extraProps: Record<string, unknown> }) => createSlotInstance(opts),
}));
vi.mock('@/lib/plugin-sandbox/host-theme', () => ({ snapshotHostTheme: () => ({}) }));

const plugin: InstalledPlugin = {
  id: 'docs', name: 'Docs', version: '1.0.0', author: '', description: '', type: 'ui-extension',
  permissions: ['ui:app-page', 'ui:email-banner'], grantedPermissions: ['ui:app-page', 'ui:email-banner'], entrypoint: 'index.js',
  enabled: true, status: 'running', settings: {},
};
vi.mock('@/lib/plugin-sandbox/registry', () => ({
  subscribe: () => () => {},
  get: () => ({
    plugin, code: '', tier: 'untrusted', background: { evaluateShouldShow: vi.fn(async () => true) },
    slotOffers: [{ name: 'app-page', hasShouldShow: false, order: 100 }, { name: 'email-banner', hasShouldShow: false, order: 100 }],
  }),
}));

const { PluginIframeSlot } = await import('../plugin-iframe-slot');
const { useUIStore } = await import('@/stores/ui-store');
const kit = await import('@/lib/plugin-sandbox/ui-kit');

beforeEach(() => {
  createSlotInstance.mockClear();
  useUIStore.setState({ isMobile: true, isCompact: false });
});

const startedWith = () => (createSlotInstance.mock.calls.at(-1)![0]).extraProps;

describe('the host layout of a page or panel', () => {
  it('reaches a plugin page with the device type and whether the host shows its title', async () => {
    render(<PluginIframeSlot pluginId="docs" slot="app-page" extraProps={{ pageId: 'home' }} hostShowsTitle />);
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalled());
    expect(startedWith()).toMatchObject({ pageId: 'home', deviceType: 'mobile', hostShowsTitle: true });
  });

  it('is not added to slots that are no page or panel', async () => {
    render(<PluginIframeSlot pluginId="docs" slot="email-banner" extraProps={{}} />);
    await waitFor(() => expect(createSlotInstance).toHaveBeenCalled());
    expect(startedWith()).not.toHaveProperty('hostShowsTitle');
  });
});

describe('the kit PageHeader', () => {
  const header = (hostShowsTitle: boolean, extra: { description?: string; actions?: React.ReactNode } = {}) => (
    <kit.SlotPropsContext.Provider value={{ hostShowsTitle }}>
      <kit.PageHeader title="Documents" {...extra} />
    </kit.SlotPropsContext.Provider>
  );

  it('shows its title where the host does not', () => {
    render(header(false));
    expect(screen.getByRole('heading', { name: 'Documents' })).toBeInTheDocument();
  });

  it('leaves the title out where the host header shows it, keeping the actions', () => {
    render(header(true, { actions: <button type="button">Upload</button> }));
    expect(screen.queryByRole('heading', { name: 'Documents' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Upload' })).toBeInTheDocument();
  });

  it('draws nothing when the title was all it had', () => {
    const { container } = render(header(true));
    expect(container.innerHTML).toBe('');
  });
});
