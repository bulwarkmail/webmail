import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';
import type { IJMAPClient } from '../jmap/client-interface';
import type { CalendarEvent } from '../jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useCalendarStore } from '@/stores/calendar-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { dispatchApiCall } from '../plugin-sandbox/host-api';
import { makePlugin } from './helpers/plugin';

const ASSISTANT = makePlugin('assistant', ['calendar:respond', 'calendar:write']);
const call = (p: InstalledPlugin, method: string, ...args: unknown[]) => dispatchApiCall(p, method, args);

const alice = { email: 'alice@example.org', name: 'Alice', roles: { owner: true } };
const bob = { email: 'bob@example.org', name: 'Bob', roles: { attendee: true }, participationStatus: 'needs-action' };
const invitation = {
  id: 'inv', subject: 'Invitation: Team offsite', from: [{ email: 'alice@example.org', name: 'Alice' }],
  attachments: [{ blobId: 'ics1', name: 'invite.ics', type: 'text/calendar', size: 100 }],
  textBody: [], htmlBody: [],
};
let parsed: Partial<CalendarEvent>;
let client: IJMAPClient;
const store = { rsvpEvent: vi.fn(async () => true), importEvents: vi.fn(async () => 1), deleteEvent: vi.fn(async () => true), createEvent: vi.fn(async () => ({ id: 'again' })) };

beforeEach(() => {
  for (const fn of Object.values(store)) fn.mockClear();
  parsed = {
    uid: 'u1', title: 'Team offsite', start: '2026-11-20T09:00:00',
    organizerCalendarAddress: 'mailto:alice@example.org', participants: { p1: alice, p2: bob } as never,
  };
  client = {
    getAccountId: () => 'acc1',
    getEmail: vi.fn(async (id: string) => (id === 'inv' ? invitation : null)),
    parseCalendarEvents: vi.fn(async () => [parsed]),
    fetchBlob: vi.fn(async () => new Blob(['BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nEND:VCALENDAR'])),
    queryCalendarEvents: vi.fn(async () => []),
    getCalendarEvent: vi.fn(async () => null),
    supportsVacationResponse: () => true,
  } as unknown as IJMAPClient;
  useAuthStore.setState({ client, primaryIdentity: { email: 'bob@example.org' }, identities: [] } as never);
  useEmailStore.setState({ emails: [], selectedEmail: null } as never);
  useSettingsStore.setState({ calendarInvitationParsingEnabled: true } as never);
  const imported = { id: 'e-new', uid: 'u1', participants: { p1: alice, p2: bob } };
  useCalendarStore.setState({
    supportsCalendar: true, calendars: [{ id: 'cal1', isDefault: true }], events: [],
    ...store,
    importEvents: vi.fn(async () => { useCalendarStore.setState({ events: [imported] } as never); return 1; }),
  } as never);
});
afterEach(() => {
  useAuthStore.setState({ client: null });
});

describe('api.calendar.respond', () => {
  it('answers the invitation the way the banner does, so the server replies to the organiser', async () => {
    const out = await call(ASSISTANT, 'calendar.respond', 'inv', 'accepted');
    expect(out).toEqual({ status: 'accepted', title: 'Team offsite', start: '2026-11-20T09:00:00', organizer: 'alice@example.org' });
    expect(useCalendarStore.getState().importEvents).toHaveBeenCalledWith(client, [parsed], 'cal1', { throwIfNoneImported: true });
    expect(store.rsvpEvent).toHaveBeenCalledWith(client, 'e-new', 'p2', 'accepted', { imip: 'mailto:alice@example.org' });
  });

  it('ignores the copy and default calendar of another login before and after import', async () => {
    Object.assign(client, { takeOverInvitation: async () => null });
    const other = { ...parsed, id: 'other::e1', localAccountId: 'other' };
    const mine = { ...parsed, id: 'mine::e1', localAccountId: 'mine' };
    useAuthStore.setState({ activeAccountId: 'mine' });
    const importEvents = vi.fn(async () => {
      useCalendarStore.setState({ events: [other, mine] } as never);
      return 1;
    });
    useCalendarStore.setState({
      calendars: [{ id: 'other::cal', localAccountId: 'other', isDefault: true }, { id: 'mine::cal', localAccountId: 'mine' }],
      events: [other], importEvents,
    } as never);
    try {
      await call(makePlugin('calendar-accounts', ['calendar:respond']), 'calendar.respond', 'inv', 'accepted');
      expect(importEvents).toHaveBeenCalledWith(client, [parsed], 'mine::cal', { throwIfNoneImported: true });
      expect(store.rsvpEvent).toHaveBeenCalledWith(client, 'mine::e1', 'p2', 'accepted', { imip: 'mailto:alice@example.org' });
    } finally {
      useAuthStore.setState({ activeAccountId: null });
    }
  });

  it('refuses an event the user organises, a message that asks no answer, and while invitations are off', async () => {
    // The user's own invitation, sent from their own address.
    vi.mocked(client.getEmail).mockResolvedValueOnce({ ...invitation, from: [{ email: 'bob@example.org', name: 'Bob' }] } as never);
    parsed.participants = { p1: { ...alice, email: 'bob@example.org' } } as never;
    parsed.organizerCalendarAddress = 'mailto:bob@example.org';
    await expect(call(ASSISTANT, 'calendar.respond', 'inv', 'accepted')).rejects.toThrow(/organises/);
    parsed.organizerCalendarAddress = 'mailto:alice@example.org';
    // From forged as the user's own address, for someone else's event, not verified.
    vi.mocked(client.getEmail).mockResolvedValueOnce({ ...invitation, from: [{ email: 'bob@example.org', name: 'Bob' }] } as never);
    parsed.participants = { p1: alice, p2: bob } as never;
    await expect(call(ASSISTANT, 'calendar.respond', 'inv', 'accepted')).rejects.toThrow(/may not come from/);
    // Someone else's event whose sender doesn't match its organiser.
    vi.mocked(client.getEmail).mockResolvedValueOnce({ ...invitation, from: [{ email: 'mallory@evil.example', name: 'Alice' }] } as never);
    parsed.participants = { p1: alice, p2: bob } as never;
    await expect(call(ASSISTANT, 'calendar.respond', 'inv', 'accepted')).rejects.toThrow(/may not come from/);
    parsed.participants = { p1: alice, p2: bob } as never;
    parsed.status = 'cancelled';
    vi.mocked(client.fetchBlob).mockResolvedValue(new Blob(['METHOD:CANCEL']));
    await expect(call(ASSISTANT, 'calendar.respond', 'inv', 'accepted')).rejects.toThrow(/not an invitation that asks for an answer/);
    useSettingsStore.setState({ calendarInvitationParsingEnabled: false } as never);
    await expect(call(ASSISTANT, 'calendar.respond', 'inv', 'accepted')).rejects.toThrow(/switched off/);
    expect(store.rsvpEvent).not.toHaveBeenCalled();
  });

  describe('an invitation that is newer than the event in the calendar', () => {
    const PASSES = { authenticationResults: { dmarc: { result: 'pass', domain: 'example.org' } }, authenticationResultsOnReceipt: true };
    const stored = (sequence: number) => ({ id: 'e1', uid: 'u1', sequence, participants: { p1: alice, p2: bob } });
    const order: string[] = [];
    // Calls are counted per plugin.
    const other = makePlugin('other-assistant', ['calendar:respond']);
    beforeEach(() => {
      order.length = 0;
      let taken = false;
      Object.assign(client, {
        hasCapability: () => true,
        queryCalendarEvents: vi.fn(async () => [stored(taken ? 1 : 0)]),
        takeOverInvitation: vi.fn(async (_blobId: string, options?: { onlyCheck?: boolean }) => {
          if (options?.onlyCheck) return 'newer';
          order.push('update');
          taken = true;
          return 'updated';
        }),
      });
      store.rsvpEvent.mockImplementation(async () => { order.push('answer'); return true; });
    });

    it('is put into the calendar before it is answered', async () => {
      vi.mocked(client.getEmail).mockResolvedValue({ ...invitation, ...PASSES } as never);
      await expect(call(other, 'calendar.respond', 'inv', 'accepted')).resolves.toMatchObject({ status: 'accepted' });
      expect(order).toEqual(['update', 'answer']);
    });

    it('is left to the reader when nothing confirms the sender, and when the server gave no answer', async () => {
      await expect(call(other, 'calendar.respond', 'inv', 'accepted')).rejects.toThrow(/another version/);
      vi.mocked(client.getEmail).mockResolvedValue({ ...invitation, ...PASSES } as never);
      vi.mocked(client.takeOverInvitation).mockRejectedValue(new Error('Failed to fetch'));
      await expect(call(other, 'calendar.respond', 'inv', 'accepted')).rejects.toThrow(/did not say whether/);
      expect(order).toEqual([]);
    });
  });

  it('leaves a guest\'s answer to the user, and writes nothing', async () => {
    const takeOver = vi.fn(async () => null);
    Object.assign(client, { hasCapability: () => true, takeOverGuestAnswer: takeOver, takeOverInvitation: takeOver });
    vi.mocked(client.fetchBlob).mockResolvedValue(new Blob(['BEGIN:VCALENDAR\r\nMETHOD:REPLY\r\nEND:VCALENDAR']));
    await expect(call(makePlugin('third-assistant', ['calendar:respond']), 'calendar.respond', 'inv', 'accepted')).rejects.toThrow(/not an invitation that asks for an answer/);
    for (const write of [takeOver, store.rsvpEvent, store.importEvents]) expect(write).not.toHaveBeenCalled();
  });

  it('answers a message the list names with the account of the user', async () => {
    // Search results carry their account, the user's own one included.
    useEmailStore.setState({ emails: [{ id: 'inv', sourceClientAccountId: 'login1', sourceAccountId: 'acc1' }] } as never);
    useAuthStore.setState({ getClientForAccount: () => client } as never);
    await expect(call(ASSISTANT, 'calendar.respond', 'inv', 'accepted')).resolves.toMatchObject({ status: 'accepted' });
  });

  it('refuses mail of another account, a bad status and plugins without calendar:respond', async () => {
    useEmailStore.setState({ emails: [{ id: 'inv', sourceClientAccountId: 'login1', sourceAccountId: 'acc2' }] } as never);
    useAuthStore.setState({ getClientForAccount: () => client } as never);
    await expect(call(ASSISTANT, 'calendar.respond', 'inv', 'accepted')).rejects.toThrow(/other accounts/);
    await expect(call(ASSISTANT, 'calendar.respond', 'inv', 'delegated')).rejects.toThrow(/status must be/);
    await expect(call(makePlugin('cal', ['calendar:write']), 'calendar.respond', 'inv', 'accepted')).rejects.toThrow(/lacks permission "calendar:respond"/);
    expect(store.rsvpEvent).not.toHaveBeenCalled();
  });
});

describe('api.calendar.deleteEvent and undoDelete', () => {
  it('deletes a single event and puts the host\'s copy back with the same uid', async () => {
    vi.mocked(client.getCalendarEvent).mockResolvedValue({ id: 'e1', uid: 'u9', title: 'Dentist', start: '2026-11-03T10:00:00', calendarIds: { cal1: true }, utcStart: 'x' } as never);
    const { undoToken } = await call(ASSISTANT, 'calendar.deleteEvent', 'e1') as { undoToken: string };
    expect(store.deleteEvent).toHaveBeenCalledWith(client, 'e1', false);
    await expect(call(makePlugin('other', ['calendar:write']), 'calendar.undoDelete', undoToken)).rejects.toThrow(/can't be undone/);
    expect(await call(ASSISTANT, 'calendar.undoDelete', undoToken)).toEqual({ id: 'again' });
    expect(store.createEvent).toHaveBeenCalledWith(client, { uid: 'u9', title: 'Dentist', start: '2026-11-03T10:00:00', calendarIds: { cal1: true } }, false);
  });

  it('gives no token for a repeating event, and takes no copy from the plugin', async () => {
    vi.mocked(client.getCalendarEvent).mockResolvedValue({ id: 'e2', uid: 'u2', recurrenceRules: [{ frequency: 'weekly' }] } as never);
    expect(await call(ASSISTANT, 'calendar.deleteEvent', 'e2')).toEqual({ undoToken: null });
    await expect(call(ASSISTANT, 'calendar.undoDelete', { uid: 'u2', title: 'Fake' })).rejects.toThrow(/undoToken must be a string/);
    expect(store.createEvent).not.toHaveBeenCalled();
  });
});

// #1674: a location with null description, locationTypes or links members
// is exported by Stalwart as a VLOCATION only, which guests' calendars don't
// read. A plugin's location goes out with its name, and an existing
// location keeps its other members.

const WRITER = makePlugin('writer', ['calendar:write']);

describe('api.calendar.updateEvent location', () => {
  const updateEvent = vi.fn(async () => true);

  beforeEach(() => {
    updateEvent.mockClear();
    useAuthStore.setState({ client: { getAccountId: () => 'acc1', getCalendarEvent: vi.fn(async () => null) } as unknown as IJMAPClient } as never);
    useCalendarStore.setState({
      supportsCalendar: true,
      calendars: [{ id: 'cal1', isDefault: true }],
      events: [{
        id: 'e1', uid: 'u1', title: 'Review', start: '2026-11-20T10:00:00', duration: 'PT1H', calendarIds: { cal1: true },
        locations: { x7: { '@type': 'Location', name: 'HQ', description: 'Second floor', links: null } },
      }],
      updateEvent,
    } as never);
  });

  it('changes the name and keeps the members the location had', async () => {
    await dispatchApiCall(WRITER, 'calendar.updateEvent', ['e1', { location: 'HQ Berlin' }]);
    expect(updateEvent).toHaveBeenCalledTimes(1);
    expect((updateEvent.mock.calls[0] as unknown[])[2]).toEqual({
      locations: { x7: { '@type': 'Location', name: 'HQ Berlin', description: 'Second floor' } },
    });
  });

  it('clears the location with an empty string', async () => {
    await dispatchApiCall(WRITER, 'calendar.updateEvent', ['e1', { location: '' }]);
    expect((updateEvent.mock.calls[0] as unknown[])[2]).toEqual({ locations: null });
  });
});
