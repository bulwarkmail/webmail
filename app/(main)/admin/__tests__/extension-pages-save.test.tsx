import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAdminUnsavedStore } from '@/stores/admin-unsaved-store';

vi.mock('next-intl', async () => {
  const { createTranslator } = await import('use-intl/core');
  const messages = (await import('@/locales/en/common.json')).default;
  return {
    useTranslations: (namespace?: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }),
    useLocale: () => 'en',
    useFormatter: () => ({ dateTime: (d: Date | string) => String(d), relativeTime: (d: Date | string) => String(d), number: (n: number) => String(n) }),
  };
});

// What the plugins, themes and policy pages send when Save is pressed, and
// what they report: the policy goes back with the version the page loaded,
// a refused switch or policy names what failed.

type Call = { url: string; method: string; body: Record<string, unknown>; headers: Record<string, string> };
const calls: Call[] = [];
const routes: Record<string, unknown> = {};
const refuse: Record<string, { status: number; body: unknown }> = {};
const offline = new Set<string>();
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock('@/stores/toast-store', () => ({ toast: toasts }));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const path = url.split('?')[0];
    calls.push({ url: path, method, body: JSON.parse(String(init?.body ?? '{}')), headers: (init?.headers ?? {}) as Record<string, string> });
    if (offline.has(`${method} ${path}`)) throw new TypeError('Failed to fetch');
    const refused = refuse[`${method} ${path}`];
    if (refused) return new Response(JSON.stringify(refused.body), { status: refused.status, headers: { 'content-type': 'application/json' } });
    if (method === 'GET') {
      return new Response(JSON.stringify(routes[path] ?? {}), {
        status: 200,
        headers: { 'content-type': 'application/json', ...(path === '/api/admin/policy' ? { ETag: '"v1"' } : {}) },
      });
    }
    if (method === 'PUT' && path === '/api/admin/policy') {
      return new Response(JSON.stringify({ policy: init?.body ? JSON.parse(String(init.body)) : {} }), {
        status: 200, headers: { 'content-type': 'application/json', ETag: '"v2"' },
      });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  }),
  withBasePath: (p: string) => p,
}));
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../_pages/plugin-approvals-panel', () => ({ PluginApprovalsPanel: () => null }));
vi.mock('../_pages/use-extension-icons', () => ({ useExtensionIcons: () => () => null }));

import { PluginsPage } from '../_pages/plugins';
import { ThemesPage } from '../_pages/themes';
import { PolicyPage } from '../_pages/policy';
import { OrgLabelsPage } from '../_pages/org-labels';

const writes = () => calls.filter((c) => c.method !== 'GET');

beforeEach(() => {
  calls.length = 0;
  for (const key of Object.keys(refuse)) delete refuse[key];
  offline.clear();
  toasts.success.mockReset();
  toasts.error.mockReset();
  routes['/api/admin/plugins'] = [
    { id: 'jitsi', name: 'Jitsi', version: '1.0.0', enabled: true, author: 'x', description: '', permissions: [] },
    { id: 'notes', name: 'Notes', version: '1.0.0', enabled: true, author: 'x', description: '', permissions: [] },
  ];
  routes['/api/admin/themes'] = [
    { id: 'dusk', name: 'Dusk', version: '1.0.0', enabled: true, author: 'x', description: '' },
  ];
  routes['/api/admin/policy'] = { features: { pluginsEnabled: true }, themePolicy: {} };
});
afterEach(() => {
  useAdminUnsavedStore.setState({ dirty: {}, pendingLeave: null, pendingScope: null });
});

describe('plugins page save', () => {
  it('sends the switches, then the policy with the version it loaded', async () => {
    render(<PluginsPage />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Jitsi enabled' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Users may upload plugins' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    expect(writes().map((c) => `${c.method} ${c.url}`)).toEqual(['PATCH /api/admin/plugins', 'PUT /api/admin/policy']);
    expect(writes()[1].headers['If-Match']).toBe('"v1"');
    expect(writes()[1].body).toMatchObject({ features: { pluginsEnabled: true, pluginsUploadEnabled: true } });
    expect(toasts.success).toHaveBeenCalledWith('Plugins saved. Users get the change when they next open or reload Bulwark.');
    await waitFor(() => expect(useAdminUnsavedStore.getState().dirty).toEqual({}));
  });

  it('names each refused switch and the refused policy', async () => {
    refuse['PATCH /api/admin/plugins'] = { status: 500, body: { error: 'disk full' } };
    refuse['PUT /api/admin/policy'] = { status: 409, body: {} };
    render(<PluginsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Disable all/ }));
    fireEvent.click(screen.getByRole('switch', { name: 'Users may upload plugins' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(toasts.error).toHaveBeenCalled());
    expect(toasts.error).toHaveBeenCalledWith("Couldn't save everything. Jitsi: disk full; Notes: disk full; Could not save the plugin policy");
  });
});

describe('a policy that could not be loaded', () => {
  it.each([
    ['Plugins', PluginsPage, 'Users may upload plugins'],
    ['Themes', ThemesPage, 'Themes'],
    ['Features', PolicyPage, 'Calendar'],
    ['Labels', OrgLabelsPage, null],
  ])('is said on the %s page, which can\'t save the defaults over it and can try again', async (_page, Page, control) => {
    refuse['GET /api/admin/policy'] = { status: 503, body: {} };
    render(<Page />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the policy');
    if (control) expect(screen.queryByRole('switch', { name: control })).toBeNull();
    delete refuse['GET /api/admin/policy'];
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    if (control) expect(screen.getByRole('switch', { name: control })).toBeInTheDocument();
    expect(writes()).toEqual([]);
  });
});

describe('themes page save', () => {
  it('sends the switch and the theme policy, filled in with its defaults', async () => {
    render(<ThemesPage />);
    fireEvent.click(await screen.findByRole('switch', { name: "Dusk enabled" }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    expect(writes().map((c) => `${c.method} ${c.url}`)).toEqual(['PATCH /api/admin/themes']);
    expect(writes()[0].body).toEqual({ id: 'dusk', enabled: false });
    expect(toasts.success).toHaveBeenCalledWith('Themes saved. Users get the change when they next open or reload Bulwark.');
  });

  it('reports a refused theme switch by name', async () => {
    refuse['PATCH /api/admin/themes'] = { status: 400, body: {} };
    render(<ThemesPage />);
    fireEvent.click(await screen.findByRole('switch', { name: "Dusk enabled" }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("Couldn't save everything. Dusk: Could not change the theme"));
  });
});

describe('a switch whose request fails', () => {
  it('ends the save and names the switch', async () => {
    offline.add('PATCH /api/admin/plugins');
    render(<PluginsPage />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Jitsi enabled' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("Couldn't save everything. Jitsi: Could not change the plugin"));
    // Saving is over: the switches take clicks again.
    expect((screen.getByRole('switch', { name: 'Jitsi enabled' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
