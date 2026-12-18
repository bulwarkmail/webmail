import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { TeamRef } from '@/lib/team-mailboxes/team';
import { UNIFIED_TEAM_FILTER_KEY, activeTeamFilterCondition, clearTeamListFilter, teamFilterCondition } from '@/lib/team-mailboxes/list-filter';

// Open, Assigned to me, Mentions me and With notes above a team mailbox's
// list (or a unified mailbox that includes a team mailbox): one at a time,
// a second click shows everything again.

const ref: TeamRef = { key: 'login|g', loginId: 'login', accountId: 'g', groupAddress: 'tm-team@example.org' };
let inTeam = true;
let unifiedHasTeam = true;
vi.mock('../use-team', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../use-team')>()),
  useTeamOf: () => (inTeam ? { ref, client: { getAccountId: () => 'me' } } : null),
  useUnifiedHasTeam: (enabled: boolean) => enabled && unifiedHasTeam,
}));
const { TeamListFilters } = await import('../team-list-filters');

afterEach(() => {
  inTeam = true;
  unifiedHasTeam = true;
  clearTeamListFilter();
});

describe('team list filters', () => {
  it('turns one filter on at a time and off again, reloading the list each time', () => {
    const onChange = vi.fn();
    render(<TeamListFilters loginId="login" accountId="g" onChange={onChange} />);
    const group = screen.getByRole('group', { name: 'filter_label' });
    expect(group.querySelectorAll('button')).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: 'filter_mine' }));
    expect(screen.getByRole('button', { name: 'filter_mine' }).getAttribute('aria-pressed')).toBe('true');
    expect(activeTeamFilterCondition(ref.key, 'me')).toEqual({ hasKeyword: '$assigned:me' });
    fireEvent.click(screen.getByRole('button', { name: 'filter_notes' }));
    expect(screen.getByRole('button', { name: 'filter_mine' }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'filter_notes' }));
    expect(activeTeamFilterCondition(ref.key, 'me')).toBeNull();
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it('applies only to the team it was picked in, and shows nothing outside a team mailbox', () => {
    render(<TeamListFilters loginId="login" accountId="g" onChange={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'filter_open' }));
    expect(activeTeamFilterCondition('login|other', 'me')).toBeNull();
    inTeam = false;
    const { container } = render(<TeamListFilters loginId="login" accountId="h" onChange={() => {}} />);
    expect(container.innerHTML).toBe('');
  });

  it('shows on the unified mailbox when a team is in scope, toggles under the unified key, and hides when no team is in scope', () => {
    const onChange = vi.fn();
    const { rerender } = render(<TeamListFilters unified loginId="login" accountId={undefined} onChange={onChange} />);
    expect(screen.getByRole('group', { name: 'filter_label' }).querySelectorAll('button')).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: 'filter_mine' }));
    expect(activeTeamFilterCondition(UNIFIED_TEAM_FILTER_KEY, 'me')).toEqual({ hasKeyword: '$assigned:me' });
    expect(activeTeamFilterCondition(ref.key, 'me')).toBeNull();
    expect(onChange).toHaveBeenCalledTimes(1);

    // Switching from unified to a single team folder does not fire a duplicate onChange.
    rerender(<TeamListFilters unified={false} loginId="login" accountId="g" onChange={onChange} />);
    expect(onChange).toHaveBeenCalledTimes(1);

    unifiedHasTeam = false;
    const { container } = render(<TeamListFilters unified loginId="login" accountId={undefined} onChange={onChange} />);
    expect(container.innerHTML).toBe('');
  });

  it('asks the server about the conversation for notes and mentions', () => {
    expect(teamFilterCondition('open', 'me')).toEqual({ notKeyword: '$done' });
    expect(teamFilterCondition('mentions', 'Me')).toEqual({ someInThreadHaveKeyword: '$bulwark-mention-me' });
    expect(teamFilterCondition('notes', 'me')).toEqual({ someInThreadHaveKeyword: '$bulwark-notes' });
  });
});
