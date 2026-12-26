import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());

// Organisation > Sharing > Shared tags: one sentence and the lock for the
// `sharedTags` restriction, written at the scope chosen in the scope bar.

vi.mock('@/lib/browser-navigation', async () => (await import('./helpers/policy-server')).policyServer());

import { SharedTagsSection } from '../sections/shared-tags-section';
import { resolvePolicy } from '@/lib/admin/policy-scopes';
import { harness, latest, resetDraft } from './helpers/draft-harness';
import { puts, storePolicy } from './helpers/policy-server';

const POLICY = {
  restrictions: {}, features: {}, defaults: {}, themePolicy: {},
  forceEnabledPlugins: [], forceEnabledThemes: [],
  scopes: [{ id: 'leads', label: 'Leads', match: { groups: ['leads@example.org'] }, policy: {} }],
};

const Harness = harness(SharedTagsSection);

beforeEach(() => {
  storePolicy(POLICY);
  resetDraft();
});

describe('Shared tags section', () => {
  it('locks shared tags for everyone and unlocks them in a group scope', async () => {
    render(<Harness />);
    const section = await screen.findByTestId('org-shared-tags-section');
    expect(within(section).queryByText('Hide')).not.toBeInTheDocument();

    fireEvent.click(within(section).getByRole('checkbox'));
    expect(latest!.policy?.restrictions.sharedTags).toEqual({ locked: true });

    act(() => latest!.setScopeId('leads'));
    await waitFor(() => expect(within(screen.getByTestId('org-shared-tags-section')).getByRole('checkbox')).toBeChecked());
    fireEvent.click(within(screen.getByTestId('org-shared-tags-section')).getByRole('checkbox'));
    // In a scope an empty restriction is a real override: it unlocks.
    expect(latest!.policy?.scopes?.[0].policy.restrictions?.sharedTags).toEqual({});
    const lead = resolvePolicy(latest!.policy!, { email: 'anna@example.org', groups: ['leads@example.org'] }).policy;
    const member = resolvePolicy(latest!.policy!, { email: 'bob@example.org', groups: ['team@example.org'] }).policy;
    expect(lead.restrictions.sharedTags?.locked).not.toBe(true);
    expect(member.restrictions.sharedTags?.locked).toBe(true);

    await act(async () => { await latest!.save(); });
    expect(puts[0]).toMatchObject({
      restrictions: { sharedTags: { locked: true } },
      scopes: [{ id: 'leads', policy: { restrictions: { sharedTags: {} } } }],
    });
  });
});
