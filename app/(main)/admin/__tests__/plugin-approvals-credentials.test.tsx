import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());

const entry = {
  pluginId: 'parcels', bundleHash: 'hash', status: 'pending',
  manifest: {
    name: 'Parcels', version: '1.0.0',
    credentials: {
      dhl: { label: 'DHL', scope: 'admin', inject: { type: 'bearer' }, secretKey: 'dhlKey', origin: 'https://api.dhl.example' },
      cloud: { label: 'Cloud', scope: 'user', inject: { type: 'basic' } },
    },
  },
  requestedBy: 'ann@example.org', requestedAt: '2026-12-01T10:00:00Z',
};
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async () => new Response(JSON.stringify({ entries: [entry] }), { status: 200, headers: { 'content-type': 'application/json' } })),
}));

import { PluginApprovalsPanel } from '../_pages/plugin-approvals-panel';

it('shows which stored credentials a plugin waiting for approval may use, and where they go', async () => {
  render(<PluginApprovalsPanel />);
  const line = await screen.findByText(/^Credentials:/);
  expect(line).toHaveTextContent('dhl: the secret in setting "dhlKey", sent to https://api.dhl.example');
  expect(line).toHaveTextContent("cloud: the user's own account, sent to the server the user enters");
});
