import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { DiscoveryCases } from '../sections/discovery-cases';
import { createCase } from '@/lib/admin/discovery-case';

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

const api = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', () => ({ apiFetch: api }));

it('shows preservation limits and keeps members out of owner controls', async () => {
  const identity = { account: 'Jo', issuer: 'https://work.test' };
  const entry = createCase('case', 'Quarterly review', 'Sam', identity.issuer, new Date().toISOString())!;
  entry.members.push('Jo');
  api.mockResolvedValueOnce(Response.json({ enabled: true, rows: [entry], identity }))
    .mockResolvedValueOnce(Response.json({ item: entry, version: 'v1' }));
  render(<DiscoveryCases />);
  fireEvent.click(await screen.findByText('Discovery cases'));
  expect(screen.getByText(/Preservation unavailable/)).toBeVisible();
  fireEvent.click(screen.getByText('Quarterly review · Open'));
  expect(await screen.findByText('Add note')).toBeVisible();
  expect(screen.queryByText('Close case')).toBeNull();
  expect(screen.queryByText('Add member')).toBeNull();
  expect(screen.queryByText('Save request draft')).toBeNull();
});
