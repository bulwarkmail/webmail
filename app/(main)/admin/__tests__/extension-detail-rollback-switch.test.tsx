import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

// A rollback reloads the extension page when it is done. When the admin had
// opened another extension meanwhile, that reload filled the other
// extension's page with the one rolled back.

const plugin = (id: string, name: string, version: string, previousVersions: string[] = []) =>
  ({ id, name, version, previousVersions, enabled: true, author: 'x', description: '', permissions: [] });
const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });

let rolledBack = false;
let releaseRollback: () => void = () => {};
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn((url: string) => {
    if (url.endsWith('/rollback')) {
      return new Promise<Response>((resolve) => { releaseRollback = () => { rolledBack = true; resolve(json({ ok: true })); }; });
    }
    if (url === '/api/admin/plugins') {
      return Promise.resolve(json([
        plugin('first', 'First Plugin', rolledBack ? '1.0.0' : '2.0.0', ['1.0.0']),
        plugin('second', 'Second Plugin', '5.0.0'),
      ]));
    }
    return Promise.resolve(json({}));
  }),
  withBasePath: (p: string) => p,
}));
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../_pages/use-extension-icons', () => ({ useExtensionIcons: () => () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.mock('@/components/plugins/plugin-iframe-slot', () => ({ PluginIframeSlot: () => null }));

import { ExtensionDetailPage } from '../_pages/extension-detail';

describe('a rollback that finishes after another extension was opened', () => {
  it('leaves the other extension on its page', async () => {
    const { rerender } = render(<ExtensionDetailPage kind="plugin" id="first" />);
    fireEvent.click(await screen.findByRole('button', { name: /Roll back/ }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Roll back' }));

    rerender(<ExtensionDetailPage kind="plugin" id="second" />);
    await waitFor(() => expect(screen.getAllByText('Second Plugin').length).toBeGreaterThan(0));

    await act(async () => { releaseRollback(); await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.queryAllByText('First Plugin')).toHaveLength(0);
    expect(screen.getAllByText('Second Plugin').length).toBeGreaterThan(0);
  });
});
