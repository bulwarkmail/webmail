import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAdminUnsavedStore } from '@/stores/admin-unsaved-store';

// The admin's plugin config is drawn by the same field renderer as a user's
// plugin settings: lists as tags, checks with the field's own error, groups
// under headings, and option labels from the plugin's translations.

const calls: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
const routes: Record<string, unknown> = {};
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: JSON.parse(String(init?.body ?? '{}')) });
    const data = method === 'GET' ? routes[url.split('?')[0]] ?? {} : { ok: true };
    return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
  }),
  withBasePath: (p: string) => p,
}));
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../_pages/use-extension-icons', () => ({ useExtensionIcons: () => () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.mock('@/components/plugins/plugin-iframe-slot', () => ({ PluginIframeSlot: () => null }));

import { ExtensionDetailPage } from '../_pages/extension-detail';

const saves = () => calls.filter((c) => c.method !== 'GET');

beforeEach(() => {
  calls.length = 0;
  routes['/api/admin/plugins'] = [{
    id: 'link-check', name: 'Link check', version: '2.0.0', enabled: true, author: 'x', description: '', permissions: [],
    configSchema: {
      trustedDomains: { type: 'list', label: 'Trusted domains', items: 'domain', placeholder: 'example.org' },
      lookup: { type: 'select', label: 'Check links', default: 'off', options: ['off', { value: 'endpoint', label: 'lookup.endpoint' }] },
      endpointUrl: { type: 'string', label: 'Service URL', pattern: 'https://.+', error: 'Starts with https://', visibleWhen: { lookup: 'endpoint' }, group: 'Service' },
    },
    locales: { en: { 'lookup.endpoint': 'Your own service' } },
  }];
  routes['/api/admin/plugins/link-check/config'] = { trustedDomains: ['corp.example'] };
});
afterEach(() => {
  useAdminUnsavedStore.setState({ dirty: {}, pendingLeave: null, pendingScope: null });
});

describe('a plugin\'s config in the admin dashboard', () => {
  it('edits a list as tags and saves it as a list', async () => {
    render(<ExtensionDetailPage kind="plugin" id="link-check" />);
    const input = await screen.findByLabelText('Trusted domains');
    await screen.findByText('corp.example');

    fireEvent.change(input, { target: { value: 'Example.org;' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saves()).toEqual([
      expect.objectContaining({ method: 'PUT', body: { key: 'trustedDomains', value: ['corp.example', 'example.org'] } }),
    ]));
  });

  it('shows a dependent field under its group only for the chosen option, and refuses a value its pattern rejects', async () => {
    render(<ExtensionDetailPage kind="plugin" id="link-check" />);
    await screen.findByText('Check links');
    const select = within(screen.getByText('Check links').closest('[data-search-label]') as HTMLElement).getByRole('combobox');
    expect(within(select).getByRole('option', { name: 'Your own service' })).toBeInTheDocument();
    expect(screen.queryByText('Service URL')).toBeNull();

    fireEvent.change(select, { target: { value: 'endpoint' } });
    expect(screen.getByRole('heading', { name: 'Service' })).toBeInTheDocument();
    const url = screen.getByRole('textbox', { name: 'Service URL' });
    fireEvent.change(url, { target: { value: 'http://plain.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.getByText('Starts with https://')).toBeInTheDocument());
    expect(saves()).toEqual([]);

    fireEvent.change(url, { target: { value: 'https://check.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saves()).toEqual(expect.arrayContaining([
      expect.objectContaining({ body: { key: 'lookup', value: 'endpoint' } }),
      expect.objectContaining({ body: { key: 'endpointUrl', value: 'https://check.example' } }),
    ])));
  });
});
