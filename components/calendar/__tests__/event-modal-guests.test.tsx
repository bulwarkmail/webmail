import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { EventModal } from '../event-modal';
import { useOfflineStore } from '@/lib/offline/state';
import { useAuthStore } from '@/stores/auth-store';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';

// The full event view, which is what a phone shows.

const calendars = [
  { id: 'cal-1', name: 'Work', isDefault: true, myRights: { mayWriteAll: true, mayWriteOwn: true } },
] as unknown as Calendar[];
const person = (email: string, roles: Record<string, boolean>, extra: Record<string, unknown> = {}) =>
  ({ '@type': 'Participant', email, roles, participationStatus: 'accepted', ...extra });
const event = {
  id: 'evt-1', '@type': 'Event', uid: 'uid-1', calendarIds: { 'cal-1': true }, title: 'Visit', description: '',
  start: '2026-11-20T10:00:00', duration: 'PT1H', timeZone: 'Europe/Berlin', showWithoutTime: false,
  organizerCalendarAddress: 'mailto:me@example.com',
  participants: { o: person('me@example.com', { owner: true }), g: person('ben@example.org', { attendee: true }, { participationComment: 'I am 10 minutes late' }) },
  recurrenceRules: null, virtualLocations: null, alerts: null, locations: null,
} as unknown as CalendarEvent;
const open = () => render(<EventModal event={event} calendars={calendars} currentUserEmails={['me@example.com']} onSave={vi.fn()} onClose={vi.fn()} />);

afterEach(() => {
  vi.restoreAllMocks();
  useOfflineStore.setState({ untoldEvents: {} });
  useAuthStore.setState({ activeAccountId: null });
});

it('shows what a guest wrote, whole on request', () => {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(60);
  open();
  const comment = screen.getByText('I am 10 minutes late');
  expect(comment.className).toContain('line-clamp-3');
  fireEvent.click(screen.getByRole('button', { name: 'events.show_more' }));
  expect(comment.className).not.toContain('line-clamp');
});

it('says that the others don\'t know of a change that waits', () => {
  useAuthStore.setState({ activeAccountId: 'acc' });
  useOfflineStore.setState({ untoldEvents: { acc: ['evt-1'] } });
  open();
  expect(screen.getByText('not_yet')).toBeInTheDocument();
});
