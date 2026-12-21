import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { DataProtectionSection } from '../sections/data-protection-section';
import { useOrgPolicyDraft } from '../use-org-policy-draft';

const apiFetch = vi.hoisted(() => vi.fn(async () => Response.json({})));
vi.mock('@/lib/browser-navigation', () => ({ apiFetch, withBasePath: (path: string) => path, getPathPrefix: () => '' }));

function Harness() {
  const draft = useOrgPolicyDraft('test');
  if (draft.loading) return null;
  return <DataProtectionSection draft={draft} />;
}

it('simulates a draft locally without sending the sample or saving the policy', async () => {
  render(<Harness />);
  fireEvent.click(await screen.findByText('Add a rule'));
  fireEvent.change(screen.getByLabelText('Condition'), { target: { value: 'phrase' } });
  fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'block' } });
  fireEvent.change(screen.getByLabelText(/Phrase/), { target: { value: 'design' } });
  fireEvent.change(screen.getByLabelText(/Explain/), { target: { value: 'Review the project name.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add to draft' }));
  fireEvent.click(screen.getByText('Test draft rules locally'));
  fireEvent.change(screen.getByLabelText('Sample text'), { target: { value: 'New design' } });
  expect(screen.getByRole('status')).toHaveTextContent('Block in Bulwark: Review the project name.');
  fireEvent.click(screen.getByLabelText('External recipient'));
  expect(screen.getByRole('status')).toHaveTextContent('No matching rule');
  expect(apiFetch).toHaveBeenCalledTimes(1);
});
