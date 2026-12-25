import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());

// Organisation > Team mailboxes: one switch, off by default, saved per scope.

vi.mock('@/lib/browser-navigation', async () => (await import('./helpers/policy-server')).policyServer());

import { TeamMailboxesSection } from '../sections/team-mailboxes-section';
import { harness, latest, resetDraft } from './helpers/draft-harness';
import { puts, storePolicy } from './helpers/policy-server';

const POLICY = {
  restrictions: {}, features: {}, defaults: {}, themePolicy: {},
  forceEnabledPlugins: [], forceEnabledThemes: [],
  organisation: {},
};

const Harness = harness(TeamMailboxesSection);

async function renderSection() {
  render(<Harness />);
  await waitFor(() => expect(screen.getByTestId('org-team-mailboxes-enabled')).toBeInTheDocument());
}

beforeEach(() => {
  storePolicy(POLICY);
  resetDraft();
});

describe('Team mailboxes section', () => {
  it('is one switch, off by default, saved as organisation.teamMailboxes.enabled', async () => {
    await renderSection();
    expect(screen.getAllByRole('switch')).toHaveLength(1);
    const toggle = screen.getByTestId('org-team-mailboxes-enabled');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    act(() => { fireEvent.click(toggle); });
    await act(async () => { await latest!.save(); });
    expect((puts[0].organisation as { teamMailboxes: unknown }).teamMailboxes).toEqual({ enabled: true });
    expect(screen.getByRole('link', { name: 'How team mailboxes work' }).getAttribute('href')).toBe('https://bulwarkmail.org/docs/guides/organisation/team-mailboxes');
  });
});
