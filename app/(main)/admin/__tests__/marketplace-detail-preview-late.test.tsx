import { fireEvent, render, screen, within } from '@testing-library/react';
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

// Picking one version of an extension and then another loads two previews.
// When the first answer came last, the page previewed (and offered to
// install) the version picked first.

const row = (version: string) => ({
  version, channel: 'stable', publishedAt: '2026-11-01T00:00:00Z', minAppVersion: null, maxAppVersion: null,
  permissions: [], size: 1024, sha256: 'x', yanked: null, changelog: null, notes: null, downloads: 1, signed: true, commit: null,
});

const preview = (version: string) => ({
  extension: {
    slug: 'bolt', name: 'Bolt', type: 'theme', pluginType: null, description: 'd', longDescription: null,
    author: { displayName: 'Someone' }, tags: [], featured: false, deprecated: false, totalDownloads: 2,
    rating: { average: 0, count: 0 }, bannerUrl: null, iconUrl: null, installed: false, installedVersion: null,
    latestVersion: '3.0.0', latest: { version: '3.0.0', channel: 'stable' }, newestVersion: '3.0.0', newestMinAppVersion: null,
    versions: [row('3.0.0'), row('2.0.0'), row('1.0.0')], screenshots: [], themePreviews: [], advisories: [], permissionDetails: [],
    permissions: [], source: { host: 'github.com', repo: null, subpath: null }, createdAt: null, updatedAt: null,
  },
  preview: { version, channel: 'stable', yanked: null, minAppVersion: null, maxAppVersion: null },
  requestedVersionMissing: null,
  bundle: { manifest: null, source: null, size: 1024, error: null, signature: { status: 'verified' } },
  installed: false, installedVersion: null, installedSource: null, history: [], channel: 'stable', appVersion: null,
  directoryUrl: 'https://dir.example',
});

const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });

let releaseOld: () => void = () => {};
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn((url: string) => {
    if (url === '/api/admin/plugins') {
      return Promise.resolve(json([{ id: 'photos', name: 'Photos', credentials: { photos: { scope: 'user', label: 'Immich' } } }]));
    }
    if (url.startsWith('/api/admin/marketplace/photos')) {
      const data = preview('3.0.0');
      return Promise.resolve(json({ ...data, extension: { ...data.extension, slug: 'photos', name: 'Photos', type: 'plugin' }, installed: true, installedVersion: '2.0.0' }));
    }
    const version = new URLSearchParams(url.split('?')[1] ?? '').get('version');
    if (version === '1.0.0') return new Promise<Response>((resolve) => { releaseOld = () => resolve(json(preview('1.0.0'))); });
    return Promise.resolve(json(preview(version ?? '3.0.0')));
  }),
  withBasePath: (p: string) => p,
}));
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Bulwark' }) }));

import { MarketplaceDetailPage } from '../_pages/marketplace-detail';

describe('the version preview', () => {
  it('previews the version picked last when the one picked before answers later', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    render(<MarketplaceDetailPage slug="bolt" />);
    expect(await screen.findByRole('button', { name: /Install v3\.0\.0/ })).toBeTruthy();

    // The versions table, newest first, without a button on the previewed 3.0.0.
    const [two, one] = screen.getAllByTitle('Preview this version');
    fireEvent.click(one);
    fireEvent.click(two);
    await new Promise((r) => setTimeout(r, 20));
    releaseOld();
    await new Promise((r) => setTimeout(r, 20));

    expect(screen.getByRole('button', { name: /Install v2\.0\.0/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Install v1\.0\.0/ })).toBeNull();
  });
});

describe('removing an installed plugin', () => {
  it('says that its settings, keys and connected accounts go, and what stays valid elsewhere', async () => {
    render(<MarketplaceDetailPage slug="photos" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Uninstall' }));
    const dialog = await screen.findByRole('alertdialog').catch(() => screen.getByRole('dialog'));
    expect(within(dialog).getByText(/Its settings, stored keys and the accounts users connected for it are deleted/)).toBeTruthy();
    expect(dialog.textContent).toContain('created on Immich for it stay valid there');
  });
});
