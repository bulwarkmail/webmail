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

// Branding > Fonts (#1277): the list of font files themes can name. One JSON
// value for every domain, saved with the page's other fields.

const config = vi.hoisted(() => ({
  current: {} as Record<string, unknown>,
}));

vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method) return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify(config.current), { status: 200, headers: { 'content-type': 'application/json' } });
  }),
  withBasePath: (p: string) => p,
  getPathPrefix: () => '',
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('@/stores/toast-store', () => ({ toast, useToastStore: () => [] }));
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));

import { apiFetch } from '@/lib/browser-navigation';
import { BrandingPage } from '../_pages/branding';

afterEach(() => {
  vi.mocked(apiFetch).mockClear();
  config.current = {};
  useAdminUnsavedStore.setState({ dirty: {}, pendingLeave: null, pendingScope: null });
});

function patches(): Record<string, unknown>[] {
  return vi.mocked(apiFetch).mock.calls
    .filter(([, init]) => init?.method === 'PATCH')
    .map(([, init]) => JSON.parse(String(init!.body)));
}

describe('branding page fonts', () => {
  it('adds a font and saves the list', async () => {
    render(<BrandingPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add font' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Font 1: family' }), { target: { value: 'Source Sans 3' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Source Sans 3: file' }), { target: { value: '/brand/fonts/ss3.woff2' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Source Sans 3: weight' }), { target: { value: '200 900' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(patches().at(-1)).toEqual({
      themeFonts: [{ family: 'Source Sans 3', src: '/brand/fonts/ss3.woff2', weight: '200 900' }],
    }));
  });

  it('shows the saved fonts and removes one', async () => {
    config.current = {
      themeFonts: { source: 'admin', value: [
        { family: 'Brand', src: '/fonts/brand.woff2' },
        { family: 'Brand', src: '/fonts/brand-italic.woff2', style: 'italic' },
      ] },
    };
    render(<BrandingPage />);
    const files = await screen.findAllByRole('textbox', { name: 'Brand: file' });
    expect(files.map((f) => (f as HTMLInputElement).value)).toEqual(['/fonts/brand.woff2', '/fonts/brand-italic.woff2']);
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove Brand' })[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(patches().at(-1)).toEqual({
      themeFonts: [{ family: 'Brand', src: '/fonts/brand.woff2' }],
    }));
  });

  it('says why a font can not be used and does not save it', async () => {
    render(<BrandingPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add font' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Font 1: family' }), { target: { value: 'Brand' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Brand: file' }), { target: { value: 'https://cdn.example.com/brand.woff2' } });
    expect(screen.getByRole('alert')).toHaveTextContent('is not a path on this site');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(patches()).toEqual([]);
  });

  it('has nothing to save after adding an empty row and removing it again', async () => {
    render(<BrandingPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add font' }));
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Font 1' }));
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
  });

  it('sends the fonts along with other fields of the default scope', async () => {
    render(<BrandingPage />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Company name' }), { target: { value: 'Acme' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add font' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Font 1: family' }), { target: { value: 'Brand' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Brand: file' }), { target: { value: '/fonts/brand.otf' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(patches().at(-1)).toEqual({
      loginCompanyName: 'Acme',
      themeFonts: [{ family: 'Brand', src: '/fonts/brand.otf' }],
    }));
  });

  it('asks before adding a domain drops unsaved changes, and drops the fonts with them', async () => {
    render(<BrandingPage />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Company name' }), { target: { value: 'Acme' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add font' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add domain' }));
    const host = screen.getByPlaceholderText(/^mail\.example\.com/);
    fireEvent.change(host, { target: { value: 'mail.example.com' } });
    fireEvent.keyDown(host, { key: 'Enter' });
    expect(patches()).toEqual([]);
    expect(screen.getByRole('textbox', { name: 'Company name' })).toHaveValue('Acme');
    const { pendingLeave, confirmLeave } = useAdminUnsavedStore.getState();
    expect(pendingLeave).not.toBeNull();
    act(() => confirmLeave());
    await waitFor(() => expect(patches()).toEqual([{ domainBranding: [{ host: 'mail.example.com' }] }]));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull());
  });

  it('leaves the fonts to the default scope when a domain is picked', async () => {
    config.current = { domainBranding: { source: 'admin', value: [{ host: 'mail.example.com' }] } };
    render(<BrandingPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'mail.example.com' }));
    expect(screen.getByText(/Fonts are the same for every domain/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add font' })).toBeNull();
  });
});
