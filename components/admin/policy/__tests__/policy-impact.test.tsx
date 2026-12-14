import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/locales/en/common.json';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { PolicyImpact } from '../policy-impact';

vi.unmock('next-intl');

it('clears stale estimates on policy changes and forgets the sample when closed', async () => {
  const draft = { ...DEFAULT_POLICY, features: { ...DEFAULT_POLICY.features, calendarEnabled:false } };
  const page = (proposed: typeof DEFAULT_POLICY) => (
    <NextIntlClientProvider locale="en" messages={en}>
      <PolicyImpact current={DEFAULT_POLICY} proposed={proposed} />
    </NextIntlClientProvider>
  );
  const { rerender } = render(page(draft));
  const title = screen.getByText('Estimate affected accounts');
  fireEvent.click(title);
  const input = screen.getByLabelText('Account and group addresses');
  fireEvent.change(input, {target:{value:'pat@example.org'}});
  fireEvent.click(screen.getByText('Estimate impact'));
  expect(await screen.findByText(/change for 1 of 1/)).toBeVisible();
  rerender(page(DEFAULT_POLICY));
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  fireEvent.click(screen.getByText('Estimate impact'));
  expect(await screen.findByText(/change for 0 of 1/)).toBeVisible();
  fireEvent.click(title);
  await vi.waitFor(() => expect(input).toHaveValue(''));
});
