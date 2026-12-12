import { beforeEach, describe, expect, it } from 'vitest';
import { useCalendarStore } from '../calendar-store';

// The people on the Team view (#1878) are the user's choice per account:
// every sign-in and account switch clears the calendar store, and must not
// take them along.

beforeEach(() => {
  useCalendarStore.setState({ teamMembers: {}, teamRange: 'week' });
});

describe('the Team view people', () => {
  it('keeps each account’s people apart, once per address', () => {
    const { addTeamMember } = useCalendarStore.getState();
    addTeamMember('work', { name: 'Bob ', email: 'Bob@Example.org' });
    addTeamMember('work', { name: 'Bob Chen', email: 'bob@example.org' });
    addTeamMember('home', { name: 'Ann', email: 'ann@example.org' });

    expect(useCalendarStore.getState().teamMembers).toEqual({
      work: [{ name: 'Bob', email: 'bob@example.org' }],
      home: [{ name: 'Ann', email: 'ann@example.org' }],
    });

    useCalendarStore.getState().removeTeamMember('work', 'BOB@example.org');
    expect(useCalendarStore.getState().teamMembers.work).toEqual([]);
    expect(useCalendarStore.getState().teamMembers.home).toHaveLength(1);
  });

  it('outlives the reset of a sign-in or an account switch, with the period', () => {
    useCalendarStore.getState().addTeamMember('work', { name: 'Bob', email: 'bob@example.org' });
    useCalendarStore.getState().setTeamRange('month');

    useCalendarStore.getState().clearState();

    expect(useCalendarStore.getState().teamMembers).toEqual({ work: [{ name: 'Bob', email: 'bob@example.org' }] });
    expect(useCalendarStore.getState().teamRange).toBe('month');
  });
});
