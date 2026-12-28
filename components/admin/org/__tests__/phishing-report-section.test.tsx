import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());

// Organisation > Security > Phishing reports: the address (stored only when
// it is one), the format, the postmaster warning, and a scope override.

vi.mock('@/lib/browser-navigation', async () => (await import('./helpers/policy-server')).policyServer());

import { PhishingReportSection } from '../sections/phishing-report-section';
import { harness, latest, resetDraft } from './helpers/draft-harness';
import { puts, storePolicy } from './helpers/policy-server';

const POLICY = {
  restrictions: {}, features: {}, defaults: {}, themePolicy: {},
  forceEnabledPlugins: [], forceEnabledThemes: [],
  organisation: {},
};

const Harness = harness(PhishingReportSection);

async function renderSection() {
  // Finish loading the policy and the field's mount effects before typing.
  await act(async () => {
    render(<Harness />);
  });
  await waitFor(() => expect(screen.getByTestId('org-phishing-address')).toBeInTheDocument());
}

beforeEach(() => {
  storePolicy(POLICY);
  resetDraft();
});

describe('Phishing reports section', () => {
  it('stores the address once it is one, and saves it with the format', async () => {
    await renderSection();
    const field = screen.getByTestId('org-phishing-address');
    fireEvent.change(field, { target: { value: 'security@' } });
    // The field's own alert; other alerts (announcements) may be on the page.
    await waitFor(() => expect(screen.getAllByRole('alert').some((el) => el.textContent?.includes("isn't an email address"))).toBe(true));
    expect(latest!.orgValue('phishingReport', 'address').value).toBe('');
    fireEvent.change(field, { target: { value: 'Security@Example.org' } });
    expect(screen.queryAllByRole('alert').some((el) => el.textContent?.includes("isn't an email address"))).toBe(false);
    fireEvent.click(screen.getByTestId('org-phishing-format-arf'));
    await act(async () => { await latest!.save(); });
    expect((puts[0].organisation as { phishingReport: unknown }).phishingReport).toEqual({ address: 'security@example.org', format: 'arf' });
  });

  it('turns reporting off when the address is emptied', async () => {
    storePolicy({ ...POLICY, organisation: { phishingReport: { address: 'soc@example.org', format: 'forward' } } });
    await renderSection();
    const field = screen.getByTestId('org-phishing-address') as HTMLInputElement;
    expect(field.value).toBe('soc@example.org');
    fireEvent.change(field, { target: { value: '' } });
    expect(latest!.orgValue('phishingReport', 'address').value).toBe('');
  });

  it('warns about postmaster@', async () => {
    await renderSection();
    expect(screen.queryByTestId('org-phishing-postmaster')).toBeNull();
    fireEvent.change(screen.getByTestId('org-phishing-address'), { target: { value: 'postmaster@example.org' } });
    expect(screen.getByTestId('org-phishing-postmaster').textContent).toContain('Stalwart analyses mail to it as reports');
  });
});
