import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Customer run 2026-12-17: "Upload plugin" installed at once and an update by
// upload (quick-notes 1.3.3 to 1.4.0) added ui:toolbar without a word; the
// message said "installed". The page now asks the server what the package
// adds, shows it, installs only once the admin confirmed, and says "updated
// to <version>" for an update.

vi.mock('next-intl', async () => {
  const { createTranslator } = await import('use-intl/core');
  const messages = (await import('@/locales/en/common.json')).default;
  return {
    useTranslations: (namespace?: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }),
    useLocale: () => 'en',
    useFormatter: () => ({ dateTime: (d: Date | string) => String(d), relativeTime: (d: Date | string) => String(d), number: (n: number) => String(n) }),
  };
});

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/stores/toast-store', async (orig) => ({ ...(await orig<typeof import('@/stores/toast-store')>()), toast: { ...toast, info: vi.fn(), warning: vi.fn() } }));

const uploads: Array<{ review: boolean }> = [];
const answers = vi.hoisted(() => ({ review: null as unknown }));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    let data: unknown = {};
    if (url === '/api/admin/policy') data = { features: { pluginsEnabled: true }, themePolicy: {} };
    else if (url === '/api/admin/plugins' && method === 'GET') data = [];
    else if (url === '/api/admin/plugins' && method === 'POST') {
      const review = (init?.body as FormData).get('review') === '1';
      uploads.push({ review });
      data = review ? { review: answers.review } : { plugin: { name: 'Quick Notes', version: '1.4.0' }, warnings: [], updated: true, previousVersion: '1.3.3' };
    }
    return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
  }),
  withBasePath: (p: string) => p,
}));
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../_pages/plugin-approvals-panel', () => ({ PluginApprovalsPanel: () => null }));
vi.mock('../_pages/use-extension-icons', () => ({ useExtensionIcons: () => () => null }));

import { PluginsPage } from '../_pages/plugins';

const NOTHING = { permissions: [], httpOrigins: [], apiPostPaths: [], frameOrigins: [], credentialOrigins: [], credentials: [], formerSecrets: [], privileged: false, skin: false };

async function uploadFile() {
  render(<PluginsPage />);
  await waitFor(() => expect(screen.getAllByRole('switch')[0].getAttribute('aria-checked')).toBe('true'));
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(['x'], 'quick-notes.zip')] } });
}

beforeEach(() => {
  uploads.length = 0;
  toast.success.mockReset();
  toast.error.mockReset();
});

describe('an upload of a version that asks for more', () => {
  it('shows what it adds and updates only after the admin confirms', async () => {
    answers.review = { name: 'Quick Notes', version: '1.4.0', installedVersion: '1.3.3', added: { ...NOTHING, permissions: ['ui:toolbar'] } };
    await uploadFile();
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Update "Quick Notes" to 1.4.0?')).toBeTruthy();
    expect(within(dialog).getByTestId('upload-review-grants').querySelector('[data-permission="ui:toolbar"]')).toBeTruthy();
    expect(uploads).toEqual([{ review: true }]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(uploads).toEqual([{ review: true }, { review: false }]));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('"Quick Notes" updated to 1.4.0.'));
  });

  it('installs nothing when the admin cancels', async () => {
    answers.review = { name: 'Quick Notes', version: '1.4.0', added: { ...NOTHING, permissions: ['email:read'] } };
    await uploadFile();
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Install "Quick Notes" 1.4.0?')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(uploads).toEqual([{ review: true }]);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('asks nothing for a version that adds nothing', async () => {
    answers.review = { name: 'Quick Notes', version: '1.4.0', installedVersion: '1.3.3', added: NOTHING };
    await uploadFile();
    await waitFor(() => expect(uploads).toEqual([{ review: true }, { review: false }]));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
