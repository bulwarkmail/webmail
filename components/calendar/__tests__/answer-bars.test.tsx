import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AnswerBars, useAccountOwners, useAnswerView } from '../answer-bars';
import { useAuthStore } from '@/stores/auth-store';
import { useCalendarStore } from '@/stores/calendar-store';
import { CALENDAR_PRESETS } from '@/lib/jmap/share-rights';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';
import type { AnswerTarget } from '@/lib/calendar-delegate';

const event = {
  id: 'alice:e1', uid: 'u1', title: 'Planning', start: '2026-11-04T14:00:00', duration: 'PT1H',
  calendarIds: { 'alice:b': true }, isShared: true, accountId: 'alice',
  organizerCalendarAddress: 'mailto:carol@example.org',
  participants: {
    carol: { '@type': 'Participant', name: 'Carol', email: 'carol@example.org', roles: { owner: true }, participationStatus: 'accepted' },
    alice: { '@type': 'Participant', name: 'Alice', email: 'alice@example.org', roles: { attendee: true }, participationStatus: 'needs-action' },
  },
} as unknown as CalendarEvent;

const calendar = {
  id: 'alice:b', originalId: 'b', name: 'Alice', accountId: 'alice', accountName: 'alice@example.org', isShared: true,
  myRights: CALENDAR_PRESETS.readWrite,
} as unknown as Calendar;

function Harness({ onRespond }: { onRespond: (target: AnswerTarget, status: string) => void }) {
  const view = useAnswerView(event, calendar, ['bob@example.org'], false);
  return createElement(AnswerBars, { view, onRespond });
}

describe('AnswerBars', () => {
  afterEach(() => {
    useAuthStore.setState({ client: null } as never);
  });

  it('offers "Answer for <owner>" with the owner\'s name and answers with SENT-BY', async () => {
    const getAccountOwners = vi.fn(async () => ({ alice: { id: 'alice', type: 'individual' as const, name: 'alice@example.org', description: 'Alice Doe', email: 'alice@example.org' } }));
    useAuthStore.setState({ client: { getAccountOwners, hasAccountCapability: () => true } } as never);
    useCalendarStore.setState({ events: [event] });
    const onRespond = vi.fn();
    render(createElement(Harness, { onRespond }));

    const bar = await screen.findByTestId('answer-for-owner');
    // The i18n mock renders keys; the group is named by the label.
    expect(bar).toHaveAttribute('aria-label', 'answer_for');
    expect(getAccountOwners).toHaveBeenCalledWith(['alice'], { throwOnError: true });
    fireEvent.click(bar.querySelectorAll('button')[0]);
    expect(onRespond).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'owner', eventId: 'alice:e1', participantId: 'alice', sentBy: 'mailto:bob@example.org',
    }), 'accepted');
    expect(screen.queryByTestId('answer-self')).toBeNull();
  });

  it('says the user can\'t answer for the owner with read access only', async () => {
    useAuthStore.setState({ client: { getAccountOwners: async () => ({}), hasAccountCapability: () => true } } as never);
    const readOnly = { ...calendar, myRights: CALENDAR_PRESETS.read } as Calendar;
    function ReadOnly() {
      const view = useAnswerView(event, readOnly, ['bob@example.org'], false);
      return createElement(AnswerBars, { view, onRespond: vi.fn() });
    }
    render(createElement(ReadOnly));
    expect(await screen.findByTestId('answer-note-no_write')).toHaveTextContent('no_write');
    expect(screen.queryByTestId('answer-for-owner')).toBeNull();
  });
});

describe('useAnswerView with the user invited too', () => {
  afterEach(() => {
    useAuthStore.setState({ client: null } as never);
  });

  it("answers for the user on the same occurrence of their own copy of a series", async () => {
    useAuthStore.setState({ client: { getAccountOwners: async () => ({}), hasAccountCapability: () => true } } as never);
    const both = {
      ...event,
      participants: {
        ...event.participants,
        bob: { '@type': 'Participant', name: 'Bob', email: 'bob@example.org', roles: { attendee: true }, participationStatus: 'needs-action' },
      },
    } as unknown as CalendarEvent;
    const occurrence = (id: string, recurrenceId: string, shared: boolean) =>
      ({ ...both, id, recurrenceId, isShared: shared, accountId: shared ? 'alice' : undefined } as unknown as CalendarEvent);
    const shared = occurrence('alice:occ-2', '2026-11-11T14:00:00', true);
    // The store holds a series as its expanded occurrences.
    useCalendarStore.setState({ events: [occurrence('own-1', '2026-11-04T14:00:00', false), occurrence('own-2', '2026-11-11T14:00:00', false), shared] });
    function Both() {
      const view = useAnswerView(shared, calendar, ['bob@example.org'], true);
      return createElement('div', { 'data-testid': 'targets' }, view.targets.map((t) => `${t.kind}:${t.eventId}`).join(','));
    }
    render(createElement(Both));
    expect(await screen.findByTestId('targets')).toHaveTextContent('owner:alice:occ-2,self:own-2');
  });
});

describe('useAccountOwners', () => {
  it('asks for the owners of every shared account in one request', async () => {
    const getAccountOwners = vi.fn(async (ids: string[]) => Object.fromEntries(ids.map((id) => [id, { id, type: 'individual' as const, name: `${id}@example.org`, description: id.toUpperCase(), email: `${id}@example.org` }])));
    const client = { getAccountOwners } as never;
    const calendars = ['dave', 'erin', 'frank'].map((id) => ({ ...calendar, id: `${id}:b`, accountId: id, accountName: `${id}@example.org` })) as Calendar[];
    function Owners() {
      const owners = useAccountOwners(client, calendars);
      return createElement('div', { 'data-testid': 'owners' }, [...owners.values()].map((owner) => owner.name).join(','));
    }
    render(createElement(Owners));
    expect(await screen.findByTestId('owners')).toHaveTextContent('DAVE,ERIN,FRANK');
    expect(getAccountOwners).toHaveBeenCalledTimes(1);
    expect(getAccountOwners).toHaveBeenCalledWith(['dave', 'erin', 'frank'], { throwOnError: true });
  });
});

describe('a failed owner lookup', () => {
  it('is asked again, not kept as "no owner"', async () => {
    const getAccountOwners = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ gina: { id: 'gina', type: 'individual', name: 'gina@example.org', description: 'Gina', email: 'gina@example.org' } });
    const client = { getAccountOwners } as never;
    const calendars = [{ ...calendar, id: 'gina:b', accountId: 'gina', accountName: 'gina@example.org' }] as Calendar[];
    function Owners() {
      const owners = useAccountOwners(client, calendars);
      return createElement('div', { 'data-testid': 'owners' }, [...owners.values()].map((owner) => owner.name).join(','));
    }
    const first = render(createElement(Owners));
    // The account name stands in while the owner is unknown.
    expect(await screen.findByTestId('owners')).toHaveTextContent('gina@example.org');
    await waitFor(() => expect(getAccountOwners).toHaveBeenCalledTimes(1));
    first.unmount();
    render(createElement(Owners));
    expect(await screen.findByText('Gina')).toBeInTheDocument();
    expect(getAccountOwners).toHaveBeenCalledTimes(2);
  });
});
