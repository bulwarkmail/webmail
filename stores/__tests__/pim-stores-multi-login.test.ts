import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetLoginContacts, useContactStore } from '../contact-store';
import { forgetLoginCalendars, useCalendarStore } from '../calendar-store';
import { forgetLoginTasks, useTaskStore } from '../task-store';
import { resolveMutationTarget } from '@/stores/calendar/occurrences';
import { setClientLookup } from '../client-registry';
import { useAuthStore } from '../auth-store';
import { useAccountStore } from '../account-store';
import { eventUserEmails } from '@/hooks/use-event-user-emails';
import type { CalendarEvent, CalendarTask, Calendar, ContactCard, AddressBook } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

describe('a login whose client is gone', () => {
  /**
   * With several logins the contact, calendar and task stores list every
   * login's rows under `<login>::<id>` and write through the login a row is
   * stamped with. When that login has no client any more (removed, refused by
   * the desktop policy, or being reconnected) a write to its rows is refused:
   * card, event, task, address book and calendar ids repeat across accounts and
   * servers (every Stalwart account has address book `b` and calendar `b`), so
   * through the active login the same id names its own data.
   *
   * Two fake logins with colliding ids; login-b is gone. Nothing may be written
   * through login-a for a row of login-b.
   */

  function makeClient() {
    const ok = () => vi.fn().mockResolvedValue(undefined);
    return {
      getAccountId: () => 'br',
      getContactsAccountId: () => 'br',
      getCalendarsAccountId: () => 'br',
      deleteContact: ok(), updateContact: ok(), createContact: vi.fn().mockResolvedValue({ id: 'x', addressBookIds: {} }),
      deleteAddressBook: ok(), updateAddressBook: ok(), setAddressBookShare: ok(), setDefaultAddressBook: ok(),
      deleteCalendarEvent: ok(), updateCalendarEvent: ok(), deleteCalendar: ok(), updateCalendar: ok(), setCalendarShare: ok(),
      getCalendarEvents: vi.fn().mockResolvedValue([]), deleteCalendarEvents: ok(),
      deleteCalendarTask: ok(), updateCalendarTask: ok(),
    };
  }

  function writes(client: ReturnType<typeof makeClient>): string[] {
    const reads = new Set(['getAccountId', 'getCalendarEvents']);
    return Object.entries(client)
      .filter(([name, fn]) => !reads.has(name) && (fn as ReturnType<typeof vi.fn>).mock?.calls.length > 0)
      .map(([name]) => name);
  }

  const attempt = async (run: () => Promise<unknown>) => { try { await run(); } catch { /* refusing is fine */ } };

  const initial = {
    contacts: useContactStore.getState(),
    calendar: useCalendarStore.getState(),
    tasks: useTaskStore.getState(),
  };

  describe('rows of a login that has no client any more', () => {
    let active: ReturnType<typeof makeClient>;
    const asClient = () => active as unknown as IJMAPClient;

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      active = makeClient();
      // The auth store's lookup: login-a is the active login, login-b is gone.
      setClientLookup((id) => (id === 'login-a' ? asClient() : undefined));
    });

    afterEach(() => {
      vi.restoreAllMocks();
      useContactStore.setState(initial.contacts);
      useCalendarStore.setState(initial.calendar);
      useTaskStore.setState(initial.tasks);
      setClientLookup(() => undefined);
    });

    describe('contacts', () => {
      const card = {
        id: 'login-b::c', originalId: 'c', localAccountId: 'login-b', kind: 'individual',
        name: { full: 'B contact' }, addressBookIds: { 'login-b::b': true },
      } as unknown as ContactCard;
      const book = { id: 'login-b::b', originalId: 'b', localAccountId: 'login-b', name: 'B book' } as unknown as AddressBook;

      beforeEach(() => {
        useContactStore.setState({ contacts: [card], addressBooks: [book], supportsSync: true, selectedContactIds: new Set(['login-b::c']) } as never);
      });

      it('deleting its card does not delete the active login\'s card with the same id', async () => {
        await attempt(() => useContactStore.getState().deleteContact(asClient(), 'login-b::c'));
        expect(writes(active)).toEqual([]);
      });

      it('a bulk delete does not reach the active login', async () => {
        await attempt(() => useContactStore.getState().bulkDeleteContacts(asClient(), ['login-b::c']));
        expect(writes(active)).toEqual([]);
      });

      it('editing its card does not change the active login\'s card', async () => {
        await attempt(() => useContactStore.getState().updateContact(asClient(), 'login-b::c', { nickNames: { n: { name: 'x' } } } as never));
        expect(writes(active)).toEqual([]);
      });

      it('removing its address book does not remove the active login\'s', async () => {
        await attempt(() => useContactStore.getState().removeAddressBook(asClient(), book));
        expect(writes(active)).toEqual([]);
      });

      it('renaming or sharing its address book does not touch the active login\'s', async () => {
        await attempt(() => useContactStore.getState().renameAddressBook(asClient(), book, 'Renamed'));
        await attempt(() => useContactStore.getState().shareAddressBook(asClient(), book, 'p1', null));
        expect(writes(active)).toEqual([]);
      });

      it('a bulk delete across two logins deletes the connected login\'s card and keeps the other', async () => {
        const own = { id: 'login-a::c', originalId: 'c', localAccountId: 'login-a', kind: 'individual', name: { full: 'A contact' }, addressBookIds: {} } as unknown as ContactCard;
        useContactStore.setState({ contacts: [card, own] } as never);
        await attempt(() => useContactStore.getState().bulkDeleteContacts(asClient(), ['login-b::c', 'login-a::c']));
        expect(active.deleteContact).toHaveBeenCalledExactlyOnceWith('c', undefined);
        expect(useContactStore.getState().contacts.map((c) => c.id)).toEqual(['login-b::c']);
      });

      it('its cards and books leave the list when the login goes', () => {
        const own = { id: 'login-a::c', originalId: 'c', localAccountId: 'login-a', kind: 'individual', name: { full: 'A contact' }, addressBookIds: {} } as unknown as ContactCard;
        useContactStore.setState({ contacts: [card, own], selectedContactId: 'login-b::c' } as never);
        forgetLoginContacts('login-b');
        const state = useContactStore.getState();
        expect(state.contacts.map((c) => c.id)).toEqual(['login-a::c']);
        expect(state.addressBooks).toEqual([]);
        expect(state.selectedContactId).toBeNull();
        expect([...state.selectedContactIds]).toEqual([]);
      });
    });

    describe('calendar', () => {
      const calendar = { id: 'login-b::b', originalId: 'b', localAccountId: 'login-b', name: 'B calendar', isVisible: true } as unknown as Calendar;
      const event = {
        id: 'login-b::eaaaaab', originalId: 'eaaaaab', localAccountId: 'login-b', title: 'B meeting',
        calendarIds: { 'login-b::b': true }, start: '2026-11-12T10:00:00', duration: 'PT1H', timeZone: 'UTC',
      } as unknown as CalendarEvent;

      beforeEach(() => {
        useCalendarStore.setState({ calendars: [calendar], events: [event], selectedCalendarIds: ['login-b::b'] } as never);
      });

      it('deleting its event does not delete the active login\'s event with the same id', async () => {
        await attempt(() => useCalendarStore.getState().deleteEvent(asClient(), 'login-b::eaaaaab'));
        expect(writes(active)).toEqual([]);
      });

      it('changing its event does not change the active login\'s event', async () => {
        await attempt(() => useCalendarStore.getState().updateEvent(asClient(), 'login-b::eaaaaab', { title: 'moved' }));
        expect(writes(active)).toEqual([]);
      });

      it('deleting its calendar does not delete the active login\'s calendar with the same id', async () => {
        await attempt(() => useCalendarStore.getState().removeCalendar(asClient(), 'login-b::b'));
        expect(writes(active)).toEqual([]);
      });

      it('renaming, sharing or clearing its calendar does not touch the active login\'s', async () => {
        await attempt(() => useCalendarStore.getState().updateCalendar(asClient(), 'login-b::b', { name: 'Renamed' }));
        await attempt(() => useCalendarStore.getState().shareCalendar(asClient(), 'login-b::b', 'p1', null));
        await attempt(() => useCalendarStore.getState().clearCalendarEvents(asClient(), 'login-b::b'));
        expect(writes(active)).toEqual([]);
        expect(active.getCalendarEvents).not.toHaveBeenCalled();
      });

      it('an invitation reply for its event does not answer the active login\'s event', async () => {
        await attempt(() => useCalendarStore.getState().rsvpEvent(asClient(), 'login-b::eaaaaab', 'me', 'accepted'));
        expect(writes(active)).toEqual([]);
      });

      it('its calendars, events and client leave the store when the login goes', () => {
        const own = { id: 'login-a::b', originalId: 'b', localAccountId: 'login-a', name: 'A calendar', isVisible: true } as unknown as Calendar;
        useCalendarStore.setState({
          calendars: [calendar, own], selectedCalendarIds: ['login-b::b', 'login-a::b'], selectedEventId: 'login-b::eaaaaab',
          accountClients: [{ localAccountId: 'login-a', client: asClient() }, { localAccountId: 'login-b', client: asClient() }],
        } as never);
        forgetLoginCalendars('login-b');
        const state = useCalendarStore.getState();
        expect(state.calendars.map((c) => c.id)).toEqual(['login-a::b']);
        expect(state.events).toEqual([]);
        expect(state.selectedCalendarIds).toEqual(['login-a::b']);
        expect(state.selectedEventId).toBeNull();
        expect(state.accountClients?.map((a) => a.localAccountId)).toEqual(['login-a']);
      });
    });

    describe('tasks', () => {
      const task = { id: 'login-b::eaaaaab', localAccountId: 'login-b', title: 'B task', progress: 'needs-action', calendarIds: { 'login-b::b': true } } as unknown as CalendarTask;

      beforeEach(() => {
        useTaskStore.setState({ tasks: [task] } as never);
      });

      it('deleting its task does not delete the active login\'s task with the same id', async () => {
        await attempt(() => useTaskStore.getState().deleteTask(asClient(), 'login-b::eaaaaab'));
        expect(writes(active)).toEqual([]);
      });

      it('completing its task does not complete the active login\'s task', async () => {
        await attempt(() => useTaskStore.getState().toggleTaskComplete(asClient(), task));
        expect(writes(active)).toEqual([]);
      });

      it('its tasks leave the list when the login goes', () => {
        const own = { ...task, id: 'login-a::eaaaaab', localAccountId: 'login-a' } as CalendarTask;
        useTaskStore.setState({ tasks: [task, own] } as never);
        forgetLoginTasks('login-b');
        expect(useTaskStore.getState().tasks.map((t) => t.id)).toEqual(['login-a::eaaaaab']);
      });
    });
  });

  describe('removing a login that is not the active one', () => {
    const entry = (username: string, isDefault: boolean) => ({
      label: username, serverUrl: 'https://mail.example.org', username, authMode: 'basic' as const,
      rememberMe: false, displayName: username, email: username, lastLoginAt: 0,
      isConnected: true, hasError: false, isDefault,
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      useContactStore.setState(initial.contacts);
      useCalendarStore.setState(initial.calendar);
      useTaskStore.setState(initial.tasks);
    });

    it('takes its cards, calendars, events and tasks off the lists at once', () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
      useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
      const a = useAccountStore.getState().addAccount(entry('a@example.org', true));
      const b = useAccountStore.getState().addAccount(entry('b@example.org', false));
      useAccountStore.getState().setActiveAccount(a);
      useAuthStore.setState({ isAuthenticated: true, activeAccountId: a, client: makeClient() as never } as never);
      const row = (login: string, id: string) => ({ id: `${login}::${id}`, localAccountId: login });
      useContactStore.setState({
        contacts: [row(a, 'c'), row(b, 'c')],
        addressBooks: [row(b, 'b')],
      } as never);
      useCalendarStore.setState({
        calendars: [row(b, 'b')],
        events: [row(a, 'e'), row(b, 'e')],
        selectedCalendarIds: [`${b}::b`],
      } as never);
      useTaskStore.setState({ tasks: [row(b, 't')] } as never);

      useAuthStore.getState().removeAccount(b);

      expect(useContactStore.getState().contacts.map((c) => c.id)).toEqual([`${a}::c`]);
      expect(useContactStore.getState().addressBooks).toEqual([]);
      expect(useCalendarStore.getState().calendars).toEqual([]);
      expect(useCalendarStore.getState().events.map((e) => e.id)).toEqual([`${a}::e`]);
      expect(useCalendarStore.getState().selectedCalendarIds).toEqual([]);
      expect(useTaskStore.getState().tasks).toEqual([]);
    });
  });
});

describe('contacts, calendars and tasks of several logins', () => {
  // pim-12: with two signed-in logins the calendar shows both logins'
  // calendars, and a change to an item of the other login goes through that
  // login's client into its account.

  function task(id: string, calendarId: string): CalendarTask {
    return {
      id, calendarIds: { [calendarId]: true }, '@type': 'Task', uid: id, title: id, description: '',
      due: null, start: null, duration: null, timeZone: null, showWithoutTime: true, progress: 'needs-action',
      priority: 0, privacy: 'public', keywords: null, categories: null, color: null, created: null,
      updated: '2026-11-01T00:00:00Z', recurrenceRules: null, alerts: null, relatedTo: null,
    } as CalendarTask;
  }

  function fakeClient(name: string, tasks: CalendarTask[], calendars: Partial<Calendar>[] = []) {
    const store = new Map<string, Record<string, unknown>>(
      tasks.map((t) => [t.id, structuredClone(t) as unknown as Record<string, unknown>]),
    );
    return {
      name,
      getCalendarsAccountId: vi.fn().mockReturnValue(`acc-${name}`),
      getCalendarTasks: vi.fn().mockResolvedValue(tasks),
      createCalendarTask: vi.fn().mockImplementation(async (t: Partial<CalendarTask>) => ({ ...task('new', Object.keys(t.calendarIds ?? {})[0]), ...t, id: 'new' })),
      updateCalendarTask: vi.fn().mockImplementation(async (id: string) => id),
      deleteCalendarTask: vi.fn().mockResolvedValue(undefined),
      getCalendarObjectFull: vi.fn().mockImplementation(async (id: string) => {
        const found = store.get(id);
        return found ? { object: structuredClone(found), state: 's1' } : null;
      }),
      findCalendarObjectIdsByUid: vi.fn().mockImplementation(async (uid: string) =>
        Array.from(store.values()).filter((o) => o.uid === uid).map((o) => String(o.id)),
      ),
      createCalendarObjectRaw: vi.fn().mockImplementation(async (payload: Record<string, unknown>) => {
        const created = { ...structuredClone(payload), id: 'new' };
        store.set('new', created);
        return { id: 'new' };
      }),
      destroyCalendarObjectRaw: vi.fn().mockImplementation(async (id: string) => {
        store.delete(id);
      }),
      getAllCalendarsWithFailures: vi.fn().mockResolvedValue({ calendars, failedAccountIds: [] }),
      getAllCalendars: vi.fn().mockResolvedValue(calendars),
      queryAllCalendarEvents: vi.fn().mockResolvedValue([]),
      getParticipantIdentities: vi.fn().mockResolvedValue([]),
    } as unknown as IJMAPClient & {
      getCalendarTasks: ReturnType<typeof vi.fn>;
      createCalendarTask: ReturnType<typeof vi.fn>;
      updateCalendarTask: ReturnType<typeof vi.fn>;
      deleteCalendarTask: ReturnType<typeof vi.fn>;
      createCalendarObjectRaw: ReturnType<typeof vi.fn>;
      destroyCalendarObjectRaw: ReturnType<typeof vi.fn>;
    };
  }

  describe('tasks of several logins (pim-12)', () => {
    const a = fakeClient('a', [task('t1', 'e')]);
    const b = fakeClient('b', [task('t9', 'b1')]);

    beforeEach(() => {
      vi.clearAllMocks();
      setClientLookup((id) => (id === 'login-a' ? a : id === 'login-b' ? b : undefined));
      useTaskStore.setState({ tasks: [], accountClients: null } as never);
      useTaskStore.getState().setAccountClients([{ localAccountId: 'login-a', client: a }, { localAccountId: 'login-b', client: b }]);
    });

    it('lists both logins\' tasks with their calendars named like the calendar store names them', async () => {
      await useTaskStore.getState().fetchTasks(a);
      const tasks = useTaskStore.getState().tasks;
      expect(tasks.map((t) => [t.id, Object.keys(t.calendarIds)[0]])).toEqual([
        ['login-a::t1', 'login-a::e'],
        ['login-b::t9', 'login-b::b1'],
      ]);
    });

    it('makes, changes and deletes a task of the other login through that login', async () => {
      await useTaskStore.getState().fetchTasks(a);
      const created = await useTaskStore.getState().createTask(a, { title: 'x', calendarIds: { 'login-b::b1': true } });
      expect(b.createCalendarTask).toHaveBeenCalledWith(expect.objectContaining({ calendarIds: { b1: true } }));
      expect(a.createCalendarTask).not.toHaveBeenCalled();
      expect(created?.id).toBe('login-b::new');

      await useTaskStore.getState().toggleTaskComplete(a, useTaskStore.getState().tasks.find((t) => t.id === 'login-b::t9')!);
      expect(b.updateCalendarTask).toHaveBeenCalledWith('t9', { progress: 'completed' });

      await useTaskStore.getState().updateTask(a, 'login-b::t9', { title: 'renamed' });
      expect(b.updateCalendarTask).toHaveBeenCalledWith('t9', { title: 'renamed' });

      await useTaskStore.getState().deleteTask(a, 'login-b::t9');
      expect(b.deleteCalendarTask).toHaveBeenCalledWith('t9');
      expect(a.updateCalendarTask).not.toHaveBeenCalled();
      expect(a.deleteCalendarTask).not.toHaveBeenCalled();
    });

    it('moves a task into a list of the other login by making it there and removing it here', async () => {
      await useTaskStore.getState().fetchTasks(a);
      await useTaskStore.getState().updateTask(a, 'login-a::t1', { calendarIds: { 'login-b::b1': true } });
      expect(b.createCalendarObjectRaw).toHaveBeenCalledWith(expect.objectContaining({ calendarIds: { b1: true }, title: 't1' }), 'acc-b', 'new-task');
      expect(a.destroyCalendarObjectRaw).toHaveBeenCalledWith('t1', 'acc-a', { ifInState: 's1' });
    });

    it('still moves cross-login cleanly when the task is not in the local store (Item 8)', async () => {
      const freshA = fakeClient('a', [task('t1', 'e')]);
      const freshB = fakeClient('b', [task('t9', 'b1')]);
      setClientLookup((id) => (id === 'login-a' ? freshA : id === 'login-b' ? freshB : undefined));
      // Do NOT populate useTaskStore.tasks so `before` is undefined.
      useTaskStore.setState({ tasks: [] } as never);
      await useTaskStore.getState().updateTask(freshA, 'login-a::t1', { calendarIds: { 'login-b::b1': true } });
      expect(freshB.createCalendarObjectRaw).toHaveBeenCalledWith(expect.objectContaining({ calendarIds: { b1: true }, title: 't1' }), 'acc-b', 'new-task');
      expect(freshA.destroyCalendarObjectRaw).toHaveBeenCalledWith('t1', 'acc-a', { ifInState: 's1' });
      expect(freshA.updateCalendarTask).not.toHaveBeenCalled();
    });
  });

  describe('calendar loads with several logins (pim-12)', () => {
    it('loads every login when a caller names one client, and a slower one-login answer does not win', async () => {
      let answerSingle: (v: unknown) => void = () => {};
      const a = fakeClient('a', [], [{ id: 'c', name: 'Work' }]);
      (a.getAllCalendarsWithFailures as unknown as ReturnType<typeof vi.fn>)
        .mockImplementationOnce(() => new Promise((resolve) => { answerSingle = resolve; }));
      const b = fakeClient('b', [], [{ id: 'c', name: 'Ben' }]);
      useCalendarStore.setState({ calendars: [], selectedCalendarIds: [], knownCalendarIds: null, accountClients: null } as never);

      // A one-login load starts first (the page), then the logins are known.
      const single = useCalendarStore.getState().fetchCalendars(a);
      useCalendarStore.getState().setAccountClients([{ localAccountId: 'login-a', client: a }, { localAccountId: 'login-b', client: b }], 'login-a');
      await useCalendarStore.getState().fetchCalendars(a);
      answerSingle({ calendars: [{ id: 'c', name: 'Work' }], failedAccountIds: [] });
      await single;

      const ids = useCalendarStore.getState().calendars.map((c) => c.id).sort();
      expect(ids).toEqual(['login-a::c', 'login-b::c']);
      // The other login's calendars start ticked.
      expect(useCalendarStore.getState().selectedCalendarIds.sort()).toEqual(['login-a::c', 'login-b::c']);
    });
  });

  describe('a calendar shared between two signed-in logins (pim-12)', () => {
    it('shows once, under the login that owns it', async () => {
      const a = fakeClient('a', [], [
        { id: 'c', name: 'Work', accountId: 'ea', accountName: 'a@example.org', originalId: 'c' },
        { id: 'eb:b1', name: 'Team', accountId: 'eb', accountName: 'b@example.org', originalId: 'b1', isShared: true },
      ]);
      const b = fakeClient('b', [], [{ id: 'b1', name: 'Team', accountId: 'eb', accountName: 'b@example.org', originalId: 'b1' }]);
      useCalendarStore.setState({ calendars: [], selectedCalendarIds: [], knownCalendarIds: null, accountClients: null } as never);
      await useCalendarStore.getState().fetchAllAccountsCalendars([{ localAccountId: 'login-a', client: a }, { localAccountId: 'login-b', client: b }], 'login-a');
      expect(useCalendarStore.getState().calendars.map((c) => c.id).sort()).toEqual(['login-a::c', 'login-b::b1']);
    });
  });

  // #1676: a group's calendar both logins are members of was listed once per
  // login, and each of its events showed twice.
  describe("a group's calendar two signed-in logins are members of (#1676)", () => {
    const groupCal = { id: 'g:c1', name: 'Team', accountId: 'g', accountName: 'info@example.org', originalId: 'c1', isShared: true };
    const groupEvent = (id: string) => ({ id: `g:${id}`, originalId: id, uid: id, title: 'Stand-up', calendarIds: { 'g:c1': true }, start: '2026-11-04T10:00:00', duration: 'PT1H' });
    const withServer = (client: IJMAPClient, url: string) => Object.assign(client, { getServerUrl: () => url });

    beforeEach(() => {
      useCalendarStore.setState({ calendars: [], events: [], selectedCalendarIds: [], knownCalendarIds: null, accountClients: null } as never);
    });

    it('shows it once, under the first login, with its events once', async () => {
      const a = withServer(fakeClient('a', [], [{ id: 'c', name: 'A home', accountId: 'ea', originalId: 'c' }, groupCal]), 'https://mail.example.org');
      const b = withServer(fakeClient('b', [], [{ id: 'c', name: 'B home', accountId: 'eb', originalId: 'c' }, groupCal]), 'https://mail.example.org/');
      (a.queryAllCalendarEvents as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([groupEvent('e1')]);
      (b.queryAllCalendarEvents as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([groupEvent('e1')]);
      const accounts = [{ localAccountId: 'login-a', client: a }, { localAccountId: 'login-b', client: b }];

      await useCalendarStore.getState().fetchAllAccountsCalendars(accounts, 'login-b');
      expect(useCalendarStore.getState().calendars.map((c) => c.id).sort()).toEqual(['login-a::c', 'login-a::g:c1', 'login-b::c']);

      await useCalendarStore.getState().fetchAllAccountsEvents(accounts, '2026-11-01T00:00:00', '2026-11-30T23:59:59');
      expect(useCalendarStore.getState().events.map((e) => e.id)).toEqual(['login-a::g:e1']);
    });

    it('drops events already loaded under the other login once the calendars load', async () => {
      const a = fakeClient('a', [], [groupCal]);
      const b = fakeClient('b', [], [groupCal]);
      useCalendarStore.setState({
        events: [
          { id: 'login-a::g:e1', calendarIds: { 'login-a::g:c1': true }, localAccountId: 'login-a' },
          { id: 'login-b::g:e1', calendarIds: { 'login-b::g:c1': true }, localAccountId: 'login-b' },
        ],
      } as never);
      await useCalendarStore.getState().fetchAllAccountsCalendars([{ localAccountId: 'login-a', client: a }, { localAccountId: 'login-b', client: b }], 'login-a');
      expect(useCalendarStore.getState().events.map((e) => e.id)).toEqual(['login-a::g:e1']);
    });

    it('keeps a group on another server that has the same ids', async () => {
      const a = withServer(fakeClient('a', [], [groupCal]), 'https://one.example.org');
      const b = withServer(fakeClient('b', [], [groupCal]), 'https://two.example.org');
      await useCalendarStore.getState().fetchAllAccountsCalendars([{ localAccountId: 'login-a', client: a }, { localAccountId: 'login-b', client: b }], 'login-a');
      expect(useCalendarStore.getState().calendars.map((c) => c.id).sort()).toEqual(['login-a::g:c1', 'login-b::g:c1']);
    });
  });

  describe("an event made in the other login's calendar (pim-12)", () => {
    it("goes through that login and is kept as that login's, though both logins use the same raw ids", async () => {
      const a = fakeClient('a', []);
      const created = { id: 'p', uid: 'u1', title: 'New', calendarIds: { b: true }, start: '2026-11-04T10:00:00', duration: 'PT1H' };
      const b = { ...fakeClient('b', []), createCalendarEvent: vi.fn().mockResolvedValue(created) } as unknown as IJMAPClient & { createCalendarEvent: ReturnType<typeof vi.fn> };
      (a as unknown as { createCalendarEvent: unknown }).createCalendarEvent = vi.fn();
      setClientLookup((id) => (id === 'login-a' ? a : id === 'login-b' ? b : undefined));
      useCalendarStore.setState({
        calendars: [
          { id: 'login-a::b', originalId: 'b', name: 'A home', localAccountId: 'login-a', accountId: 'ea' },
          { id: 'login-b::b', originalId: 'b', name: 'B home', localAccountId: 'login-b', accountId: 'eb' },
        ],
        events: [{ id: 'login-a::p', originalId: 'p', title: 'Night train', calendarIds: { 'login-a::b': true }, localAccountId: 'login-a', start: '2026-11-06T22:30:00' }],
        selectedCalendarIds: ['login-a::b', 'login-b::b'],
        dateRange: null,
      } as never);
      const made = await useCalendarStore.getState().createEvent(a, { title: 'New', calendarIds: { 'login-b::b': true }, start: '2026-11-04T10:00:00' });
      expect(b.createCalendarEvent).toHaveBeenCalled();
      expect(made?.id).toBe('login-b::p');
      expect(made?.calendarIds).toEqual({ 'login-b::b': true });
    });
  });

  describe('a change to an event the store no longer holds (pim-12)', () => {
    it('still goes to the login its id names, with the raw id', () => {
      expect(resolveMutationTarget([], 'login-b::h1pu2', 'occurrence')).toEqual({ realId: 'h1pu2', localAccountId: 'login-b', isOccurrence: false });
      expect(resolveMutationTarget([], 'login-b::ev:x9', 'series')).toEqual({ realId: 'x9', targetAccountId: 'ev', localAccountId: 'login-b', isOccurrence: false });
      expect(resolveMutationTarget([], 'plain', 'series')).toEqual({ realId: 'plain', isOccurrence: false });
    });
  });

  describe('answering as the event\'s own login (pim-12)', () => {
    const accounts = [{ id: 'login-a', email: 'a@example.org' }, { id: 'login-b', email: 'b@example.org' }];

    it('uses the other login\'s address for its events and the active one\'s otherwise', () => {
      expect(eventUserEmails({ localAccountId: 'login-b' }, ['a@example.org'], 'login-a', accounts)).toEqual(['b@example.org']);
      expect(eventUserEmails({ localAccountId: 'login-a' }, ['a@example.org', 'alias@example.org'], 'login-a', accounts)).toEqual(['a@example.org', 'alias@example.org']);
      expect(eventUserEmails({}, ['a@example.org'], 'login-a', accounts)).toEqual(['a@example.org']);
    });
  });
});
