import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());

// Organisation > Calendars > Out-of-office: the vacationBlockCalendar lock,
// with the value users get.

vi.mock('@/lib/browser-navigation', async () => (await import('./helpers/policy-server')).policyServer());

import { OutOfOfficeCalendarSection } from '../sections/out-of-office-calendar-section';
import { harness, latest, resetDraft } from './helpers/draft-harness';
import { stored, storePolicy } from './helpers/policy-server';

const POLICY = {
  restrictions: {}, features: {}, defaults: {}, themePolicy: {},
  forceEnabledPlugins: [], forceEnabledThemes: [],
  organisation: {},
};

const Harness = harness(OutOfOfficeCalendarSection);

beforeEach(() => {
  storePolicy(POLICY);
  resetDraft();
});

describe('Out-of-office calendar section', () => {
  it('lets users choose by default and locks the block on or off with its value', async () => {
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId('org-ooo-notes')).toBeInTheDocument());
    const select = screen.getByLabelText('Out-of-office blocks the calendar') as HTMLSelectElement;
    expect(select.value).toBe('users');
    fireEvent.change(select, { target: { value: 'never' } });
    expect(latest!.restriction('vacationBlockCalendar').value).toEqual({ locked: true, value: false });
    fireEvent.change(select, { target: { value: 'always' } });
    await act(async () => { await latest!.save(); });
    expect((stored.restrictions as Record<string, unknown>).vacationBlockCalendar).toEqual({ locked: true, value: true });
    fireEvent.change(select, { target: { value: 'users' } });
    expect(latest!.restriction('vacationBlockCalendar').value).toBeUndefined();
  });
});
