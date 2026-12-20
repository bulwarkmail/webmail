import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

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

// The directory list answers in any order. A search typed while the first
// list was still on its way showed its hits, and then the first list's
// answer replaced them.

const base = {
  description: 'd', totalDownloads: 3, rating: { average: 0, count: 0 }, tags: [], featured: false, deprecated: false,
  bannerUrl: null, iconUrl: null, installed: false, installedVersion: null, latestVersion: '1.0.0',
  latest: { version: '1.0.0', channel: 'stable' }, pluginType: null, permissions: [], author: { displayName: 'Someone' },
};
const SEND_CHECKS = { ...base, slug: 'send-checks', name: 'Send Checks', type: 'plugin' };
const BOLT = { ...base, slug: 'bolt', name: 'Bolt', type: 'theme' };

const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
const list = (data: unknown[]) => json({ data, meta: { page: 1, perPage: 12, total: data.length }, channel: 'stable', directoryUrl: 'https://dir.example' });

let releaseFirst: () => void = () => {};
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn((url: string) => {
    const [path, query = ''] = url.split('?');
    if (path === '/api/admin/marketplace') {
      if (!new URLSearchParams(query).get('q')) {
        return new Promise<Response>((resolve) => { releaseFirst = () => resolve(list([SEND_CHECKS, BOLT])); });
      }
      return Promise.resolve(list([BOLT]));
    }
    if (path === '/api/admin/marketplace/updates') {
      return Promise.resolve(json({ installed: [], updates: [], yanked: [], deprecated: [], suspended: [], advisories: [], unknown: [], directoryUrl: '', channel: 'stable', error: null }));
    }
    return Promise.resolve(json({}));
  }),
  withBasePath: (p: string) => p,
}));
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Bulwark' }) }));

import { MarketplacePage } from '../_pages/marketplace';

describe('the directory search', () => {
  it('keeps the hits of the newest search when the first list answers last', async () => {
    render(<MarketplacePage />);
    fireEvent.change(screen.getByPlaceholderText('Search extensions...'), { target: { value: 'bolt' } });
    expect(await screen.findByText('Bolt', {}, { timeout: 2000 })).toBeTruthy();
    releaseFirst();
    await new Promise((r) => setTimeout(r, 30));
    await waitFor(() => expect(screen.getByText('Bolt')).toBeTruthy());
    expect(screen.queryByText('Send Checks')).toBeNull();
  });
});
