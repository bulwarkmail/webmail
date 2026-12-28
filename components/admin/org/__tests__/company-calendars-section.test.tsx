import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());

// Organisation > Calendars > Company calendars: the feeds list
// (organisation.calendars.feeds), per scope, with the notes on Lite and the
// upload limit.

vi.mock('@/lib/browser-navigation', async () => (await import('./helpers/policy-server')).policyServer());

import { CompanyCalendarsSection } from '../sections/company-calendars-section';
import { sanitizeOrganisationPolicy } from '@/lib/admin/organisation-policy';
import { harness, latest, resetDraft } from './helpers/draft-harness';
import { stored, storePolicy } from './helpers/policy-server';

const POLICY = {
  restrictions: {}, features: {}, defaults: {}, themePolicy: {},
  forceEnabledPlugins: [], forceEnabledThemes: [],
  organisation: { calendars: { feeds: [{ id: 'hol', name: 'Holidays', url: 'https://cal.example.org/h.ics', color: '#16a34a', refreshMinutes: 60 }], freeBusyGroup: '' } },
  scopes: [{ id: 'team', label: 'Team', match: { groups: ['ent-team@example.org'] }, policy: {} }],
};

const Harness = harness(CompanyCalendarsSection);

beforeEach(() => {
  storePolicy(POLICY);
  resetDraft();
});

describe('Company calendars section', () => {
  it('adds a feed with its name, address and colour', async () => {
    render(<Harness />);
    await waitFor(() => expect(screen.getAllByTestId('org-feed-item')).toHaveLength(1));
    fireEvent.click(screen.getByTestId('org-feed-add'));
    const names = screen.getAllByTestId('org-feed-name');
    fireEvent.change(names[1], { target: { value: 'Office closures' } });
    expect(screen.getByText(/Enter the address of the ICS feed/)).toBeInTheDocument();
    fireEvent.change(screen.getAllByTestId('org-feed-url')[1], { target: { value: 'webcal://intranet.example.org/closed.ics' } });
    await act(async () => { await latest!.save(); });
    const saved = sanitizeOrganisationPolicy(stored.organisation).calendars.feeds;
    expect(saved.map((f) => [f.name, f.url, f.refreshMinutes])).toEqual([
      ['Holidays', 'https://cal.example.org/h.ics', 60],
      ['Office closures', 'https://intranet.example.org/closed.ics', 60],
    ]);
  });

  it('adds a scope\'s feeds to that scope, showing Everyone\'s as inherited', async () => {
    render(<Harness />);
    await waitFor(() => expect(screen.getAllByTestId('org-feed-item')).toHaveLength(1));
    act(() => latest!.setScopeId('team'));
    expect(screen.getByTestId('org-feed-inherited')).toHaveTextContent('Holidays');
    fireEvent.click(screen.getByTestId('org-feed-add'));
    fireEvent.change(screen.getByTestId('org-feed-name'), { target: { value: 'Team' } });
    fireEvent.change(screen.getByTestId('org-feed-url'), { target: { value: 'https://cal.example.org/team.ics' } });
    const scopeFeeds = (latest!.policy?.scopes?.[0].policy.organisation as { calendars: { feeds: { name: string }[] } }).calendars.feeds;
    expect(scopeFeeds.map((f) => f.name)).toEqual(['Team']);
    expect(latest!.policy?.organisation?.calendars.feeds.map((f) => f.name)).toEqual(['Holidays']);
  });
});
