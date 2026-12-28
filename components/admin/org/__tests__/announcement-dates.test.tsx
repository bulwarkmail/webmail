import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// Organisation > Notices > Announcement: its dates in the date field of #2167.

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());

vi.mock('@/lib/browser-navigation', async () => (await import('./helpers/policy-server')).policyServer());

import { AnnouncementSection } from '../sections/announcement-section';
import { harness, latest, resetDraft } from './helpers/draft-harness';
import { puts, storePolicy } from './helpers/policy-server';

const POLICY = {
  restrictions: {}, features: {}, defaults: {}, themePolicy: {},
  forceEnabledPlugins: [], forceEnabledThemes: [],
  organisation: { announcement: { id: 'a1', text: { en: 'Maintenance' }, fallbackLocale: 'en', endsAt: '2026-12-31T12:00:00.000Z' } },
  scopes: [{ id: 'field', label: 'Field staff', match: { groups: ['field@example.org'] }, policy: {} }],
};

const Harness = harness(AnnouncementSection);

async function renderSection() {
  render(<Harness />);
  await waitFor(() => expect(screen.getByRole('group', { name: 'Show until' })).toBeInTheDocument());
}

beforeEach(() => {
  storePolicy(POLICY);
  resetDraft();
});

describe('Announcement dates', () => {
  it('stops the save while a typed date can\'t be read, instead of keeping the previous one', async () => {
    await renderSection();
    const date = within(screen.getByRole('group', { name: 'Show until' })).getAllByRole('textbox')[0];
    fireEvent.change(date, { target: { value: 'next week' } });
    await act(async () => { await latest!.save(); });
    expect(puts).toHaveLength(0);
    expect(date).toHaveFocus();

    fireEvent.change(date, { target: { value: '2027-01-15' } });
    await act(async () => { await latest!.save(); });
    expect((puts[0].organisation as { announcement: { endsAt: string } }).announcement.endsAt).toMatch(/^2027-01-1/);
  });
});
