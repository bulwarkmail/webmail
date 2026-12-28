import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { SettingsPolicy } from '@/lib/admin/types';
import { PolicyHistory } from '../policy-history';

vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());

const policy = (pluginsEnabled: boolean) => ({ features: { pluginsEnabled }, restrictions: {}, defaults: {} }) as unknown as SettingsPolicy;
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async (url: string) => Response.json(url.includes('version=')
    ? { policy: policy(true) }
    : { enabled: true, versions: [{ version: 'abc', captured: '2026-11-01T10:00:00.000Z' }] })),
}));

// The question is in the page, so the policy can be edited while it is open.
it('says that unsaved changes are replaced, also when they were made while it asks', async () => {
  const current = policy(false);
  const onRestore = vi.fn();
  const { rerender } = render(<PolicyHistory current={current} dirty={false} onRestore={onRestore} />);
  fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'abc' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Preview as draft' }));
  expect(screen.queryByText(/replaces your unsaved changes/)).toBeNull();
  rerender(<PolicyHistory current={current} dirty onRestore={onRestore} />);
  expect(screen.getByText(/replaces your unsaved changes/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Load draft' }));
  expect(onRestore).toHaveBeenCalledWith(policy(true));
});
