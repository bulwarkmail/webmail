import { act, fireEvent, render, screen } from '@testing-library/react';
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

// The code of a plugin waiting for approval loads into a dialog. Closed
// before the code arrived, the dialog opened again by itself when it came.

const entry = (pluginId: string, name: string) => ({
  pluginId, bundleHash: `hash-${pluginId}`, status: 'pending', manifest: { name, version: '1.0.0' },
  requestedBy: 'ann@example.org', requestedAt: '2026-12-01T10:00:00Z',
});

const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });

let releaseSource: () => void = () => {};
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn((url: string) => {
    if (url.startsWith('/api/admin/plugin-approvals/source')) {
      return new Promise<Response>((resolve) => { releaseSource = () => resolve(json({ code: 'export default 1;', warnings: [] })); });
    }
    return Promise.resolve(json({ entries: [entry('p-one', 'Plugin One')] }));
  }),
}));

import { PluginApprovalsPanel } from '../_pages/plugin-approvals-panel';

describe('the code of a plugin waiting for approval', () => {
  it('stays closed when the dialog was closed before the code arrived', async () => {
    render(<PluginApprovalsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: /View code/ }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => { releaseSource(); await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
