// Links a plugin names that the host draws (a row in a message's details, a
// settings field's "Learn more") met the user's link checks only on a plain
// left click: a middle click or the browser's "Open in new tab" went straight
// to the address. While a check listens they now point at the open-link
// page, as the page's own links do, so every way of opening them is checked.
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { clearAllHooks, uiHooks } from '@/lib/plugin-hooks';
import { resetLinkGateHolder } from '@/lib/link-gate-holder';
import { AUTH_DETAIL_GRID_CLASS, PluginDetailAuthRows } from '../plugin-detail-rows';
import { PluginFieldRow } from '@/components/settings/plugin-fields';

afterEach(() => {
  clearAllHooks();
  resetLinkGateHolder();
  vi.restoreAllMocks();
});

describe('links the host draws for a plugin', () => {
  it('a detail row\'s link goes through the check on every way of opening it', async () => {
    uiHooks.onBeforeExternalLink.register('checker', () => true);
    render(
      <ul className={AUTH_DETAIL_GRID_CLASS}>
        <PluginDetailAuthRows
          groups={[{
            id: 'g', key: 'p:g', pluginId: 'p', pluginName: 'P', category: 'authentication_security',
            rows: [{ label: 'Report', value: 'Open report', link: 'https://report.example/r/1' }],
          }]}
        />
      </ul>,
    );
    const link = screen.getByRole('link', { name: 'Open report' });
    await waitFor(() => expect(link.getAttribute('href')).toMatch(/\/open-link#[0-9a-f]{32}$/));
    expect(link.getAttribute('data-link-href')).toBe('https://report.example/r/1');
  });

  it('a settings field\'s help link too', async () => {
    uiHooks.onBeforeExternalLink.register('checker', () => true);
    render(
      <PluginFieldRow
        id="f"
        field={{ type: 'string', label: 'Server', help: { text: 'Where it runs.', url: 'https://docs.example/setup' } } as never}
        value=""
        onChange={() => {}}
        translate={(s: string) => s}
        commit="change"
        stored={false}
      />,
    );
    const link = screen.getByRole('link', { name: 'learn_more' });
    await waitFor(() => expect(link.getAttribute('href')).toMatch(/\/open-link#[0-9a-f]{32}$/));
    expect(link.getAttribute('data-link-href')).toBe('https://docs.example/setup');
  });
});
