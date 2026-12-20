import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { RetentionPreview } from '../sections/retention-preview';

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

it('previews unsaved rules with hold status unknown by default', async () => {
  api.mockResolvedValueOnce(Response.json({ enabled: true, rules: [], version: null }))
    .mockResolvedValueOnce(Response.json({ results: [{ outcome: 'unverified', rule: 'Old mail', conflict: false }] }));
  render(<RetentionPreview />);
  fireEvent.click(await screen.findByText('Retention preview'));
  fireEvent.change(screen.getByLabelText('Rule name'), { target: { value: 'Old mail' } });
  fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'delete' } });
  fireEvent.change(screen.getByLabelText('Days'), { target: { value: '90' } });
  fireEvent.click(screen.getByText('Add preview rule'));
  fireEvent.change(screen.getByLabelText('User email'), { target: { value: 'jo@work.test' } });
  fireEvent.change(screen.getByLabelText('Age in days'), { target: { value: '100' } });
  fireEvent.click(screen.getByText('Run preview'));
  expect(await screen.findByText(/Hold status unknown/)).toBeVisible();
  expect(api.mock.calls[1][1].method).toBe('POST');
  expect(JSON.parse(api.mock.calls[1][1].body)).toMatchObject({ samples: [{ hold: 'unknown' }], rules: [{ action: 'delete' }] });
});
