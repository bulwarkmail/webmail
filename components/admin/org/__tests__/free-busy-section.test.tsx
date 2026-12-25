import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());

// Organisation > Calendars > Free/busy sharing: the group every user's
// default calendar shares its free/busy with (calendars.freeBusyGroup).

vi.mock('@/lib/browser-navigation', async () => (await import('./helpers/policy-server')).policyServer());

import { FreeBusySection } from '../sections/free-busy-section';
import { harness, latest, resetDraft } from './helpers/draft-harness';
import { puts, storePolicy } from './helpers/policy-server';

const POLICY = {
  restrictions: {}, features: {}, defaults: {}, themePolicy: {},
  forceEnabledPlugins: [], forceEnabledThemes: [],
  organisation: {},
};

const Harness = harness(FreeBusySection);

async function renderSection() {
  render(<Harness />);
  await waitFor(() => expect(screen.getByTestId('org-free-busy-notes')).toBeInTheDocument());
  return screen.getByLabelText('Share free/busy with (group address)') as HTMLInputElement;
}

beforeEach(() => {
  storePolicy(POLICY);
  resetDraft();
});

describe('Free/busy sharing section', () => {
  it('saves a group address and keeps a half-typed one out of the policy', async () => {
    const field = await renderSection();
    fireEvent.change(field, { target: { value: 'staff@' } });
    expect(screen.getByText('Enter a group address like staff@example.com.')).toBeInTheDocument();
    expect(latest!.orgValue('calendars', 'freeBusyGroup').value).toBe('');
    fireEvent.change(field, { target: { value: 'Staff@Example.org ' } });
    await act(async () => { await latest!.save(); });
    expect((puts[0].organisation as { calendars: { freeBusyGroup: string } }).calendars.freeBusyGroup).toBe('staff@example.org');
  });
});
