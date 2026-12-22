import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ResourcesSection } from '../sections/resources-section';
import { useOrgPolicyDraft } from '../use-org-policy-draft';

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

const apiFetch = vi.hoisted(() => vi.fn(async () => Response.json({})));
vi.mock('@/lib/browser-navigation', () => ({ apiFetch, withBasePath: (path: string) => path, getPathPrefix: () => '' }));

function Harness() {
  const draft = useOrgPolicyDraft('test');
  if (draft.loading) return null;
  return <ResourcesSection draft={draft} />;
}

it('adds and edits a resource in the policy draft and rejects duplicate addresses', async () => {
  render(<Harness />);
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'North' } });
  fireEvent.change(screen.getByLabelText('Invitation address'), { target: { value: 'room@work.test' } });
  fireEvent.click(screen.getByText('Add resource'));
  fireEvent.click(screen.getByLabelText('Edit North'));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'South' } });
  fireEvent.click(screen.getByText('Update resource'));
  expect(screen.getByLabelText('Edit South')).toBeVisible();
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Duplicate' } });
  fireEvent.change(screen.getByLabelText('Invitation address'), { target: { value: 'ROOM@work.test' } });
  fireEvent.click(screen.getByText('Add resource'));
  expect(screen.getByRole('alert')).toHaveTextContent('already listed');
  fireEvent.click(screen.getByLabelText('Remove South'));
  expect(screen.queryByLabelText('Edit South')).toBeNull();
});
