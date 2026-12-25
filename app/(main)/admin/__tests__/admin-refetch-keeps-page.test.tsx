import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAdminUnsavedStore } from '@/stores/admin-unsaved-store';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => {
  const { createTranslator } = await import('use-intl/core');
  const messages = (await import('@/locales/en/common.json')).default;
  return {
    useTranslations: (namespace?: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }),
    useLocale: () => 'en',
    useFormatter: () => ({ dateTime: (d: Date | string) => String(d), relativeTime: (d: Date | string) => String(d), number: (n: number) => String(n) }),
  };
});

// Saving, uploading or checking reloads the page's data. The pages used to
// put the loading skeleton back for that reload, which unmounted the whole
// page and dropped the admin back at the top of it.

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch,
  withBasePath: (p: string) => p,
  getPathPrefix: () => '',
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('@/stores/toast-store', () => ({ toast, useToastStore: () => [] }));
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));

import { BrandingPage } from '../_pages/branding';
import { MonitoringPage } from '../_pages/monitoring';
import { SettingsPage } from '../_pages/settings';
import { VersionPage } from '../_pages/version';

// The Updates page also asks for the host updater, which these servers don't
// have; that answer comes at once and isn't one of the page's loads.
const NO_UPDATER = { configured: false, present: false, heartbeat: null, status: null, history: [], settingsLocked: false };
const isUpdaterCall = (url: unknown) => String(url).startsWith('/api/admin/updater');
const pageCalls = () => apiFetch.mock.calls.filter(([url]) => !isUpdaterCall(url)).length;

// Answers the first load at once and holds every later one until released,
// so the test can look at the page while it reloads.
function holdReloads(answer: (init?: RequestInit) => unknown) {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let loads = 0;
  apiFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (isUpdaterCall(url)) return json(NO_UPDATER);
    if (init?.method && init.method !== 'GET') return json({ ok: true });
    if (loads++ > 0) await held;
    return json(answer(init));
  });
  return { release: () => act(async () => { release(); }) };
}

const config = () => ({
  appName: { source: 'admin', value: 'Mail' },
  domainBranding: { source: 'admin', value: [] },
});

async function startReload(button: RegExp) {
  fireEvent.click(screen.getByRole('button', { name: button }));
  await waitFor(() => expect(pageCalls()).toBe(3));
  await act(async () => {});
}

afterEach(() => {
  apiFetch.mockReset();
  useAdminUnsavedStore.setState({ dirty: {}, pendingLeave: null, pendingScope: null });
});

describe('admin pages keep their content while reloading', () => {
  it('settings: the field stays mounted through the reload after a save', async () => {
    const { release } = holdReloads(config);
    render(<SettingsPage />);
    const name = await screen.findByRole('textbox', { name: 'Application name' });
    fireEvent.change(name, { target: { value: 'Mail2' } });
    await startReload(/Save changes/);
    expect(name).toBeInTheDocument();
    await release();
    expect(screen.getByRole('textbox', { name: 'Application name' })).toBe(name);
  });

  it('settings: a save refused with a page that is not JSON says so and does not keep saving', async () => {
    apiFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') return new Response('<html>Bad Gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } });
      return json(config());
    });
    render(<SettingsPage />);
    const name = await screen.findByRole('textbox', { name: 'Application name' });
    fireEvent.change(name, { target: { value: 'Mail2' } });
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to save'));
    expect(screen.getByRole('button', { name: /Save changes/ })).not.toBeDisabled();
  });

  it('settings: a save whose request fails says so and does not keep saving', async () => {
    apiFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') throw new TypeError('Failed to fetch');
      return json(config());
    });
    render(<SettingsPage />);
    const name = await screen.findByRole('textbox', { name: 'Application name' });
    fireEvent.change(name, { target: { value: 'Mail2' } });
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to save'));
    expect(screen.getByRole('button', { name: /Save changes/ })).not.toBeDisabled();
  });

  it.each([
    ['branding', BrandingPage, 'Company name'],
    ['monitoring', MonitoringPage, 'Environment'],
  ])('%s: a save without a connection says so, keeps the text and can be tried again', async (_page, Page, field) => {
    apiFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') throw new TypeError('Failed to fetch');
      return json(config());
    });
    toast.error.mockClear();
    render(<Page />);
    const input = await screen.findByRole('textbox', { name: field });
    fireEvent.change(input, { target: { value: 'Acme' } });
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to save'));
    expect(screen.getByRole('button', { name: /Save changes/ })).not.toBeDisabled();
    expect(input).toHaveValue('Acme');
  });

  it.each([
    ['branding', BrandingPage, 'loginCompanyName'],
    ['monitoring', MonitoringPage, 'errorReportingEnvironment'],
  ])('%s: a refused revert says why', async (_page, Page, key) => {
    apiFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') return new Response('{"error":"The configuration is read-only"}', { status: 409 });
      return json({ ...config(), [key]: { source: 'admin', value: 'Acme' } });
    });
    toast.error.mockClear();
    render(<Page />);
    fireEvent.click(await screen.findByRole('button', { name: /Revert/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The configuration is read-only'));
  });

  it('branding: the field stays mounted through the reload after a save', async () => {
    const { release } = holdReloads(config);
    render(<BrandingPage />);
    const company = await screen.findByRole('textbox', { name: 'Company name' });
    fireEvent.change(company, { target: { value: 'Acme' } });
    await startReload(/Save changes/);
    expect(company).toBeInTheDocument();
    await release();
    expect(screen.getByRole('textbox', { name: 'Company name' })).toBe(company);
  });

  it('version: the status stays mounted through the reload after "Check now"', async () => {
    const { release } = holdReloads(() => ({
      current: '1.21.0', build: 'abc', endpoint: '', defaultEndpoint: '', disabledByEnv: false,
      lastCheckedAt: null, lastSuccessAt: null, nextScheduledAt: null, status: null,
    }));
    render(<VersionPage />);
    const running = await screen.findByText('1.21.0');
    await startReload(/Check now/);
    expect(running).toBeInTheDocument();
    await release();
    expect(screen.getByText('1.21.0')).toBe(running);
  });
});
