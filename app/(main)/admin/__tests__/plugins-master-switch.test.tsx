import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

// Usability 2026-11-04, settings-17 and settings-20: the switch that turns
// plugins on for users at all comes first, with a banner while it is off,
// and the switches that depend on it don't look on while it is off.

const calls: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
const routes: Record<string, unknown> = {};
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const raw = init?.body;
    calls.push({ url, method, body: typeof raw === 'string' ? JSON.parse(raw) : {} });
    const data = method === 'GET'
      ? routes[url.split('?')[0]] ?? {}
      : url === '/api/admin/plugins' && method === 'POST' ? { plugin: { name: 'Send Checks' } } : { ok: true };
    return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
  }),
  withBasePath: (p: string) => p,
}));
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../_pages/plugin-approvals-panel', () => ({ PluginApprovalsPanel: () => null }));
vi.mock('../_pages/use-extension-icons', () => ({ useExtensionIcons: () => () => null }));

import { PluginsPage } from '../_pages/plugins';
import { DEFAULT_FEATURE_GATES } from '@/lib/admin/types';

const writes = () => calls.filter((c) => c.method !== 'GET');

beforeEach(() => {
  calls.length = 0;
  routes['/api/admin/plugins'] = [];
});
afterEach(() => {
  useAdminUnsavedStore.setState({ dirty: {}, pendingLeave: null, pendingScope: null });
});

describe('the plugins master switch', () => {
  it('leaves user uploads off unless the admin turns them on', () => {
    expect(DEFAULT_FEATURE_GATES.pluginsUploadEnabled).toBe(false);
  });

  it('comes first, with a banner while plugins are off, and its sub-switches off and disabled', async () => {
    routes['/api/admin/policy'] = { features: { pluginsEnabled: false, pluginsUploadEnabled: true, requirePluginApproval: true }, themePolicy: {} };
    render(<PluginsPage />);
    const banner = await screen.findByTestId('plugins-off-banner');
    // The note has no button of its own; the switch below it is the one control.
    expect(within(banner).queryByRole('button')).toBeNull();
    const headings = screen.getAllByRole('heading').map((h) => h.textContent);
    expect(headings[1]).toBe('Plugins for users');
    await waitFor(() => expect(screen.getAllByRole('switch')[0].getAttribute('aria-checked')).toBe('false'));
    const [, uploads, approval] = screen.getAllByRole('switch');
    expect(uploads.getAttribute('aria-checked')).toBe('false');
    expect(uploads).toBeDisabled();
    expect(approval.getAttribute('aria-checked')).toBe('false');
    expect(approval).toBeDisabled();

    fireEvent.click(screen.getAllByRole('switch')[0]);
    expect(screen.queryByTestId('plugins-off-banner')).toBeNull();
    // The stored values come back once plugins are on.
    expect(uploads.getAttribute('aria-checked')).toBe('true');
    expect(writes()).toEqual([]);
  });

  it('asks to turn plugins on for users after an upload while they are off', async () => {
    routes['/api/admin/policy'] = { features: { pluginsEnabled: false }, themePolicy: {} };
    render(<PluginsPage />);
    await screen.findByTestId('plugins-off-banner');
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['x'], 'p.zip')] } });
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Turn on plugins for users too?')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn on' }));
    await waitFor(() => expect(writes()).toContainEqual(
      expect.objectContaining({ url: '/api/admin/policy', method: 'PUT', body: expect.objectContaining({ features: expect.objectContaining({ pluginsEnabled: true }) }) }),
    ));
  });

  it('doesn\'t ask when plugins are on', async () => {
    routes['/api/admin/policy'] = { features: { pluginsEnabled: true }, themePolicy: {} };
    render(<PluginsPage />);
    await waitFor(() => expect(screen.getAllByRole('switch')[0].getAttribute('aria-checked')).toBe('true'));
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['x'], 'p.zip')] } });
    await waitFor(() => expect(writes().map((c) => c.method)).toEqual(['POST']));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

// What the admin has to know about plugin signing (/api/admin/plugin-signing):
// a read-only config without PLUGIN_SIGNING_PQ_KEY_FILE leaves the server on
// Ed25519 alone, a broken key file stops installs, and plugins whose signature
// is missing or doesn't match are refused until they are installed again.
describe('the plugin signing notices', () => {
  const ROUTE = '/api/admin/plugin-signing';
  const OK = { state: 'hybrid', sources: { ed25519: 'config', hybrid: 'config' }, refused: [] };
  const NOTES = {
    id: 'notes', name: 'Notes', reason: 'it has no signature',
    details: { version: '1.2.0', tier: null, permissions: ['email:read'], httpOrigins: ['https://api.notes.example'], apiPostPaths: [], frameOrigins: [], credentials: [], bundleHash: 'ab'.repeat(32), statement: 'STATEMENT' },
  };

  beforeEach(() => { routes['/api/admin/policy'] = { features: { pluginsEnabled: true }, themePolicy: {} }; });
  afterEach(() => { delete routes[ROUTE]; });

  async function notices(status: unknown): Promise<string[]> {
    routes[ROUTE] = status;
    render(<PluginsPage />);
    await waitFor(() => expect(calls.some((c) => c.url === ROUTE)).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    return screen.queryAllByTestId(/-banner$/).filter((n) => n.dataset.testid?.startsWith('plugin-signing-')).map((n) => n.textContent ?? '');
  }

  it('says so when plugins are signed with Ed25519 alone, what that leaves open, and how to make a key', async () => {
    const [text] = await notices({ ...OK, state: 'ed25519-only', sources: { ed25519: 'config', hybrid: null } });
    expect(text).toContain('Ed25519 only');
    // Low 4: there the signature covers the code, not the tier or permissions.
    expect(text).toMatch(/not the tier or permissions/);
    expect(text).toContain('PLUGIN_SIGNING_PQ_KEY_FILE');
    expect(text).toContain('node scripts/plugin-signing-pq-key.mjs');
  });

  it('shows why signing is broken', async () => {
    expect(await notices({ state: 'broken', message: 'plugin-signing-pq.key is not a plugin signing key. Restore it.', refused: [] }))
      .toEqual([expect.stringContaining('plugin-signing-pq.key is not a plugin signing key. Restore it.')]);
  });

  it('lists the refused plugins with what each would be signed as', async () => {
    await notices({ ...OK, refused: [NOTES] });
    const row = screen.getByTestId('plugin-signing-refused-row').textContent ?? '';
    for (const part of ['Notes', 'it has no signature', 'Version 1.2.0', 'email:read', 'https://api.notes.example', 'ab'.repeat(32)]) expect(row).toContain(part);
  });

  it('signs them as installed after one confirmation, sending back what it showed', async () => {
    await notices({ ...OK, refused: [NOTES] });
    fireEvent.click(screen.getByRole('button', { name: 'Sign as installed' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(writes()).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign as installed' }));
    await waitFor(() => expect(writes()).toContainEqual({ url: ROUTE, method: 'POST', body: { plugins: [{ id: 'notes', statement: 'STATEMENT' }] } }));
  });

  it('offers no signing for a plugin whose code is missing', async () => {
    await notices({ ...OK, refused: [{ id: 'gone', name: 'Gone', reason: 'its code is missing' }] });
    expect(screen.queryByRole('button', { name: 'Sign as installed' })).toBeNull();
  });

  it('says where the hybrid key was made when the Ed25519 key is a mounted file', async () => {
    const [text] = await notices({ ...OK, sources: { ed25519: 'file', hybrid: 'store' } });
    expect(text).toContain('the shared store');
    expect(text).toContain('PLUGIN_SIGNING_PQ_KEY_FILE');
  });

  it.each([['all is well', OK], ['no plugin is installed (Low 5)', { state: 'none', refused: [] }]])('shows nothing when %s', async (_name, status) => {
    expect(await notices(status)).toEqual([]);
  });
});
