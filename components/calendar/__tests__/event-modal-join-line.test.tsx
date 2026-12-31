// The meeting link as the last line of an invitation's description: only the
// organizer's save writes it, and only one the guests get a mail about anyway,
// since Stalwart mails them about a changed description.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventModal } from '../event-modal';
import { calendarFormHooks, removeAllPluginHooks } from '@/lib/plugin-hooks';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';

const LINK = 'https://meet.example.com/abc';
const OTHER = 'https://meet.example.com/def';
const calendars = [
  { id: 'cal-1', name: 'Work', isDefault: true, myRights: { mayWriteAll: true, mayWriteOwn: true } },
] as unknown as Calendar[];
const person = (email: string, roles: Record<string, boolean>) => ({
  '@type': 'Participant', email, calendarAddress: `mailto:${email}`, roles, participationStatus: 'accepted', kind: 'individual', scheduleAgent: 'server', expectReply: !roles.owner,
});
const meeting = (extra: Record<string, unknown> = {}, organizer = 'me@example.com', guest = 'ben@example.org') => ({
  id: 'evt-1', '@type': 'Event', uid: 'uid-1', calendarIds: { 'cal-1': true }, isOrigin: true, title: 'Visit', description: 'Agenda',
  start: '2026-11-20T10:00:00', duration: 'PT1H', timeZone: 'Europe/Berlin', showWithoutTime: false,
  organizerCalendarAddress: `mailto:${organizer}`,
  participants: { o: person(organizer, { owner: true }), g: person(guest, { attendee: true }) },
  virtualLocations: { vl1: { '@type': 'VirtualLocation', uri: LINK } },
  recurrenceRules: null, alerts: null, locations: null, ...extra,
}) as unknown as CalendarEvent;

afterEach(() => { cleanup(); removeAllPluginHooks('test-plugin'); });

const linkField = () => screen.getByPlaceholderText('https://meet.example.com/...');
const titleField = () => screen.getByPlaceholderText('form.title_example');
async function save(props: Partial<Parameters<typeof EventModal>[0]>, change: () => void) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  render(<EventModal calendars={calendars} currentUserEmails={['me@example.com']} startInEditMode onSave={onSave} onClose={vi.fn()} {...props} />);
  change();
  fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
  await waitFor(() => expect(onSave).toHaveBeenCalled());
  return { data: onSave.mock.calls[0][0] as Partial<CalendarEvent>, editor: onSave.mock.calls[0][2] };
}
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });

// The word is the message's key here: translations are mocked.
describe('the line for the meeting link', () => {
  it('comes with a new title or link', async () => {
    expect((await save({ event: meeting() }, () => type(titleField(), 'New'))).data.description).toBe(`Agenda\n\njoin: ${LINK}`);
    cleanup();
    const event = meeting({ description: `Agenda\n\nJoin: ${LINK}` });
    expect((await save({ event }, () => type(linkField(), OTHER))).data.description).toBe(`Agenda\n\njoin: ${OTHER}`);
    cleanup();
    expect((await save({ event }, () => type(linkField(), ''))).data.description).toBe('Agenda');
  });

  it('is not written by a save the guests don\'t hear of', async () => {
    const { data } = await save({ event: meeting() }, () => {});
    expect(data.description).toBe('Agenda');
  });

  it('is not written into someone else\'s invitation', async () => {
    const event = meeting({ isOrigin: false }, 'boss@example.org', 'me@example.com');
    expect((await save({ event }, () => type(titleField(), 'Mine'))).data.description).toBe('Agenda');
  });

  it('is not written without guests', async () => {
    const event = meeting({ participants: null, organizerCalendarAddress: null });
    expect((await save({ event }, () => type(titleField(), 'New'))).data.description).toBe('Agenda');
  });

  it('has the link a plugin makes as the event is saved', async () => {
    calendarFormHooks.onCalendarEventFormSave.register('test-plugin', async () => ({ virtualLocation: OTHER }));
    expect((await save({ event: meeting() }, () => {})).data.description).toBe(`Agenda\n\njoin: ${OTHER}`);
  });

  it('keeps the format of a copied HTML description', async () => {
    const copyOf = meeting({ description: '<p>Agenda <b>x</b></p>', descriptionContentType: 'text/html' });
    const { data } = await save({ copyOf }, () => {});
    expect(data).toMatchObject({ description: `<p>Agenda <b>x</b></p><p>join: <a href="${LINK}">${LINK}</a></p>`, descriptionContentType: 'text/html' });
  });

  it('is left to the scope for one date of a series', async () => {
    const event = meeting({ recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'weekly' }], recurrenceId: '2026-11-20T10:00:00' });
    const { data, editor } = await save({ event }, () => type(titleField(), 'New'));
    expect(data.description).toBe('Agenda');
    expect(editor.joinWord).toBe('join');
  });
});
