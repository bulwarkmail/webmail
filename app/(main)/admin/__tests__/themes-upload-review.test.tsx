import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// A skin restyles every part of the app for every user. The marketplace asks
// before it installs one; "Upload theme" asks the same.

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

const uploads: boolean[] = [];
const answers = vi.hoisted(() => ({ review: null as unknown }));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async (url: string, init?: RequestInit) => {
    let data: unknown = {};
    if (url === '/api/admin/policy') data = { features: {}, themePolicy: {} };
    else if (url === '/api/admin/themes' && init?.method === 'POST') {
      const review = (init.body as FormData).get('review') === '1';
      uploads.push(review);
      data = review ? { review: answers.review } : { theme: { name: 'Ocean', version: '1.1.0' }, warnings: [] };
    } else if (url === '/api/admin/themes') data = [];
    return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
  }),
  withBasePath: (p: string) => p,
}));
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../_pages/use-extension-icons', () => ({ useExtensionIcons: () => () => null }));

import { ThemesPage } from '../_pages/themes';

const added = (skin: boolean) => ({ permissions: [], httpOrigins: [], apiPostPaths: [], frameOrigins: [], credentialOrigins: [], credentials: [], formerSecrets: [], privileged: false, skin });

async function uploadFile() {
  render(<ThemesPage />);
  await screen.findByTestId('themes-none-installed');
  fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [new File(['x'], 'ocean.zip')] } });
}

beforeEach(() => {
  uploads.length = 0;
  toast.success.mockReset();
});

describe('uploading a theme', () => {
  it('with a new skin installs it only after the admin agrees', async () => {
    answers.review = { name: 'Ocean', version: '1.1.0', installedVersion: '1.0.0', added: added(true) };
    await uploadFile();
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Allow the new skin?');
    expect(dialog.textContent).toContain('Ocean 1.1.0 adds a skin.');
    expect(uploads).toEqual([true]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(uploads).toEqual([true, false]));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it('with a skin installs nothing when the admin cancels', async () => {
    answers.review = { name: 'Ocean', version: '1.0.0', added: added(true) };
    await uploadFile();
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Install a theme with a skin?');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(uploads).toEqual([true]);
  });

  it('without one asks nothing', async () => {
    answers.review = { name: 'Ocean', version: '1.0.0', added: added(false) };
    await uploadFile();
    await waitFor(() => expect(uploads).toEqual([true, false]));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
