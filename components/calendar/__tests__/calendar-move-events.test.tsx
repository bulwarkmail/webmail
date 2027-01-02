import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventModal } from '@/components/calendar/event-modal';
import { CalendarSelect } from '@/components/calendar/calendar-select';
import { useCalendarStore } from '@/stores/calendar-store';
import { useTaskStore } from '@/stores/task-store';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useToastStore } from '@/stores/toast-store';
import { serverKey, useOfflineStore } from '@/lib/offline/state';
import { calendarHooks, clearAllHooks } from '@/lib/plugin-hooks';
import { useCalendarErrorMessage } from '@/hooks/use-calendar-error-message';
import { CalendarMoveError, markServerRefusal, type CalendarMoveErrorCode } from '@/lib/jmap/calendar-move';
import { jmapSetError } from '@/lib/jmap/core/errors';
import { FakeBroadcastChannel } from '@/lib/__tests__/fixtures/fake-broadcast-channel';
import { makeCalendar } from '@/stores/__tests__/helpers/calendars';
import { setClientLookup } from '@/stores/client-registry';
import { buildCrossAccountIdPrefix } from '@/lib/cross-account-ids';
import { bumpStoreEpoch } from '@/lib/store-epoch';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar, CalendarEvent, CalendarTask } from '@/lib/jmap/types';
import { useCalendarSave } from '@/components/calendar/use-calendar-save';

const fullRights = {
  mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: true, mayWriteOwn: true,
  mayUpdatePrivate: true, mayRSVP: true, mayShare: true, mayDelete: true,
};

function makeCal(over: Partial<Calendar>): Calendar {
  return makeCalendar({ myRights: fullRights, ...over });
}

function makeFakeMoveClient(accountMap: Record<string, Map<string, Record<string, unknown>>>, primaryAccountId: string) {
  let nextId = 100;
  return {
    getCalendarsAccountId: () => primaryAccountId,
    getAccountId: () => primaryAccountId,
    getServerUrl: () => `https://${primaryAccountId}.example.test`,
    isOfflineOnly: () => false,
    getCalendarObjectFull: vi.fn(async (id: string, accountId?: string) => {
      const acc = accountId ?? primaryAccountId;
      const found = accountMap[acc]?.get(id);
      return found ? { object: structuredClone(found), state: 's1' } : null;
    }),
    findCalendarObjectIdsByUid: vi.fn(async (uid: string, accountId?: string, options?: { inCalendar?: string }) => {
      const acc = accountId ?? primaryAccountId;
      const map = accountMap[acc];
      if (!map) return [];
      return Array.from(map.values())
        .filter((e) => e.uid === uid && (!options?.inCalendar || (e.calendarIds as Record<string, boolean>)?.[options.inCalendar]))
        .map((e) => String(e.id));
    }),
    createCalendarObjectRaw: vi.fn(async (payload: Record<string, unknown>, accountId?: string) => {
      const acc = accountId ?? primaryAccountId;
      const id = `created-${nextId++}`;
      accountMap[acc]!.set(id, structuredClone({ ...payload, id, isOrigin: true }));
      return { id };
    }),
    destroyCalendarObjectRaw: vi.fn(async (id: string, accountId?: string) => {
      const acc = accountId ?? primaryAccountId;
      accountMap[acc]?.delete(id);
    }),
    updateCalendarEvent: vi.fn(async (id: string, updates: Record<string, unknown>, _send?: boolean, accountId?: string) => {
      const acc = accountId ?? primaryAccountId;
      const existing = accountMap[acc]?.get(id);
      if (existing) accountMap[acc]!.set(id, { ...existing, ...updates });
      return true;
    }),
    getCalendarEvent: vi.fn(async (id: string, accountId?: string) => {
      const acc = accountId ?? primaryAccountId;
      const found = accountMap[acc]?.get(id);
      return found ? structuredClone(found) : null;
    }),
    uploadBlob: vi.fn(async () => ({ blobId: 'up-1', type: 'text/plain', size: 4 })),
    queryAllCalendarEvents: vi.fn(async (_filter: unknown, _sort?: unknown, _limit?: unknown, opts?: { accountIds?: string[] }) => {
      const accs = opts?.accountIds ?? Object.keys(accountMap);
      const out: CalendarEvent[] = [];
      for (const acc of accs) {
        for (const ev of accountMap[acc]?.values() ?? []) {
          const isPrimary = acc === primaryAccountId;
          out.push({
            ...structuredClone(ev),
            id: isPrimary ? String(ev.id) : `${acc}:${ev.id}`,
            originalId: String(ev.id),
            accountId: acc,
            isShared: !isPrimary,
            calendarIds: isPrimary
              ? (ev.calendarIds as Record<string, boolean>)
              : Object.fromEntries(Object.entries((ev.calendarIds ?? {}) as Record<string, boolean>).map(([k, v]) => [`${acc}:${k}`, v])),
          } as unknown as CalendarEvent);
        }
      }
      return out;
    }),
  } as unknown as IJMAPClient & {
    getCalendarObjectFull: ReturnType<typeof vi.fn>;
    createCalendarObjectRaw: ReturnType<typeof vi.fn>;
    destroyCalendarObjectRaw: ReturnType<typeof vi.fn>;
    queryAllCalendarEvents: ReturnType<typeof vi.fn>;
  };
}

beforeEach(() => {
  clearAllHooks();
  FakeBroadcastChannel.reset();
  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
  useCalendarStore.getState().clearState();
  useToastStore.setState({ toasts: [] });
  useOfflineStore.setState({ browserOffline: false, startedOffline: false, downServers: [] });
  useAccountStore.setState({ accounts: [], activeAccountId: null });
  setClientLookup(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearAllHooks();
  setClientLookup(() => undefined);
});

describe('CalendarSelect duplicate name disambiguation', () => {
  it('adds the account name in parentheses when two calendars in the same group have the same name', () => {
    const ownWork = makeCal({ id: 'w1', name: 'Work', accountId: 'acc-alice', accountName: 'alice@example.test', isShared: false });
    const sharedWork = makeCal({ id: 'acc-bob:w1', originalId: 'w1', name: 'Work', accountId: 'acc-bob', accountName: 'bob@example.test', isShared: true });
    const uniqueCal = makeCal({ id: 'acc-bob:team', originalId: 'team', name: 'Team', accountId: 'acc-bob', accountName: 'bob@example.test', isShared: true });

    render(<CalendarSelect calendars={[ownWork, sharedWork, uniqueCal]} value="w1" onChange={vi.fn()} />);
    const options = Array.from(screen.getByTestId('calendar-select').querySelectorAll('option')).map((o) => o.textContent);
    expect(options).toEqual(['Work (alice@example.test)', 'Work (bob@example.test)', 'Team']);
  });
});

describe('EventModal cross-account editing UX', () => {
  const calA = makeCal({ id: 'cal-a', name: 'Personal', accountId: 'acc-a', accountName: 'alice@a.test' });
  const calB = makeCal({ id: 'acc-b:cal-b', originalId: 'cal-b', name: 'Shared', accountId: 'acc-b', accountName: 'bob@a.test', isShared: true });

  it('for a recurring event moved to another account, selects "all" and disables single/following scopes', () => {
    const series = {
      id: 'ev-1', uid: 'u-series', '@type': 'Event', title: 'Standup', description: '',
      start: '2026-11-10T09:00:00', duration: 'PT30M', timeZone: 'Europe/Berlin', showWithoutTime: false,
      calendarIds: { 'cal-a': true }, accountId: 'acc-a', isOrigin: true,
      recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'weekly' }],
    } as unknown as CalendarEvent;

    render(
      <EventModal
        event={series}
        startInEditMode
        calendars={[calA, calB]}
        onSave={vi.fn()}
        onClose={vi.fn()}
        currentUserEmails={['alice@a.test']}
      />,
    );

    const select = screen.getByTestId('calendar-select') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: calB.id } });

    const scopeGroup = screen.getByTestId('series-scope');
    const radios = Array.from(scopeGroup.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    expect(radios.find((r) => r.value === 'this')?.disabled).toBe(true);
    expect(radios.find((r) => r.value === 'this_and_future')?.disabled).toBe(true);
    expect(radios.find((r) => r.value === 'all')?.disabled).toBe(false);
    expect(radios.find((r) => r.value === 'all')?.checked).toBe(true);
    expect(screen.getByRole('button', { name: 'save_all_events' })).toBeInTheDocument();

    // Switching back to the same account re-enables all three scopes.
    fireEvent.change(select, { target: { value: calA.id } });
    fireEvent.change(screen.getByPlaceholderText('form.title_example'), { target: { value: 'Standup 2' } });
    const radiosBack = Array.from(screen.getByTestId('series-scope').querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    expect(radiosBack.every((r) => !r.disabled)).toBe(true);
  });

  it('does not lock closing for hanging ordinary saves, and unlocks cross-account moves after the timeout cap', async () => {
    let finishOrdinary!: () => void;
    const onSaveOrdinary = vi.fn(() => new Promise<void>((resolve) => { finishOrdinary = resolve; }));
    const onClose = vi.fn();
    const onSavingChange = vi.fn();
    const ev = {
      id: 'ev-1', uid: 'u1', '@type': 'Event', title: 'Meeting', description: '',
      start: '2026-11-10T09:00:00', duration: 'PT1H', timeZone: 'Europe/Berlin', showWithoutTime: false,
      calendarIds: { 'cal-a': true }, accountId: 'acc-a', isOrigin: true,
    } as unknown as CalendarEvent;

    const { unmount } = render(
      <EventModal
        event={ev}
        startInEditMode
        calendars={[calA, calB]}
        onSave={onSaveOrdinary}
        onClose={onClose}
        onSavingChange={onSavingChange}
        currentUserEmails={['alice@a.test']}
      />,
    );

    // Ordinary same-account save that hangs: Close, Cancel, and Escape stay usable!
    fireEvent.change(screen.getByPlaceholderText('form.title_example'), { target: { value: 'Meeting edited' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await vi.waitFor(() => expect(onSaveOrdinary).toHaveBeenCalled());
    expect(onSavingChange).not.toHaveBeenCalledWith(true);
    expect(screen.getByLabelText('close')).not.toBeDisabled();
    expect(screen.getByRole('button', { name: 'form.cancel' })).not.toBeDisabled();
    fireEvent.click(screen.getByLabelText('close'));
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => { finishOrdinary(); });
    unmount();

    // Cross-account move: locks closing initially, then releases after moveLockTimeoutMs!
    let finishMove!: () => void;
    const onSaveMove = vi.fn(() => new Promise<void>((resolve) => { finishMove = resolve; }));
    const onCloseMove = vi.fn();
    const onSavingChangeMove = vi.fn();
    render(
      <EventModal
        event={ev}
        startInEditMode
        calendars={[calA, calB]}
        onSave={onSaveMove}
        onClose={onCloseMove}
        onSavingChange={onSavingChangeMove}
        moveLockTimeoutMs={60}
        currentUserEmails={['alice@a.test']}
      />,
    );

    fireEvent.change(screen.getByTestId('calendar-select'), { target: { value: calB.id } });
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await vi.waitFor(() => expect(onSaveMove).toHaveBeenCalled());
    expect(onSavingChangeMove).toHaveBeenCalledWith(true);
    expect(screen.getByLabelText('close')).toBeDisabled();

    // After timeout elapses, the editor unlocks even though the move is still running!
    await vi.waitFor(() => expect(screen.getByLabelText('close')).not.toBeDisabled(), { timeout: 1000 });
    expect(onSavingChangeMove).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByLabelText('close'));
    expect(onCloseMove).toHaveBeenCalledTimes(1);
    await act(async () => { finishMove(); });
  });

  it('refuses cross-account move with guests before uploading any new attachment', async () => {
    const accounts = { 'acc-a': new Map(), 'acc-b': new Map() };
    const client = makeFakeMoveClient(accounts, 'acc-a');
    useAuthStore.setState({ client: client as never });
    const onSave = vi.fn();
    const meeting = {
      id: 'ev-g', uid: 'u-g', '@type': 'Event', title: 'With guest', description: '',
      start: '2026-11-10T09:00:00', duration: 'PT1H', timeZone: 'Europe/Berlin', showWithoutTime: false,
      calendarIds: { 'cal-a': true }, accountId: 'acc-a', isOrigin: true,
      organizerCalendarAddress: 'mailto:alice@a.test',
      participants: {
        p1: { '@type': 'Participant', email: 'alice@a.test', roles: { owner: true } },
        p2: { '@type': 'Participant', email: 'bob@a.test', roles: { attendee: true } },
      },
    } as unknown as CalendarEvent;

    render(
      <EventModal
        event={meeting}
        startInEditMode
        calendars={[calA, calB]}
        onSave={onSave}
        onClose={vi.fn()}
        currentUserEmails={['alice@a.test']}
      />,
    );

    fireEvent.change(screen.getByTestId('calendar-select'), { target: { value: calB.id } });
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    await vi.waitFor(() => {
      expect(useToastStore.getState().toasts.some((t) => t.title === 'event_move_guests')).toBe(true);
    });
    expect(onSave).not.toHaveBeenCalled();
    expect((client as unknown as { uploadBlob: ReturnType<typeof vi.fn> }).uploadBlob).not.toHaveBeenCalled();
  });

  it('uses accountClientsActiveId consistently so single-login events agree between editor and save', () => {
    // In single-login mode accountClientsActiveId is null even if account-store has an activeAccountId.
    useAccountStore.setState({ accounts: [{ id: 'login-1', email: 'alice@a.test' } as never], activeAccountId: 'login-1' });
    useCalendarStore.setState({ accountClientsActiveId: null });
    const singleCalA = makeCal({ id: 'cal-a', name: 'A', accountId: 'acc-a' });
    const singleCalB = makeCal({ id: 'cal-b', name: 'B', accountId: 'acc-a' });
    const ev = {
      id: 'ev-1', uid: 'u1', '@type': 'Event', title: 'Same acc', description: '',
      start: '2026-11-10T09:00:00', duration: 'PT1H', timeZone: 'Europe/Berlin', showWithoutTime: false,
      calendarIds: { 'cal-a': true }, accountId: 'acc-a', isOrigin: true,
      recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'weekly' }],
    } as unknown as CalendarEvent;

    render(
      <EventModal
        event={ev}
        startInEditMode
        calendars={[singleCalA, singleCalB]}
        onSave={vi.fn()}
        onClose={vi.fn()}
        currentUserEmails={['alice@a.test']}
      />,
    );
    fireEvent.change(screen.getByTestId('calendar-select'), { target: { value: 'cal-b' } });
    // Same account -> single occurrence scope MUST remain enabled.
    const radios = Array.from(screen.getByTestId('series-scope').querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    expect(radios.find((r) => r.value === 'this')?.disabled).toBe(false);
  });
});

describe('calendar store moveEventToAccount — plugins, epoch, unclear refresh, edit-first, and retryable Undo', () => {
  const calA = makeCal({ id: 'cal-a', originalId: 'cal-a', name: 'Mine', accountId: 'acc-a', accountName: 'alice@a.test' });
  const calB = makeCal({ id: 'acc-b:cal-b', originalId: 'cal-b', name: 'Shared', accountId: 'acc-b', accountName: 'bob@a.test', isShared: true });

  it('fires before/after hooks, skips onCreatingEvent transform on moves, and broadcasts', async () => {
    const accounts = {
      'acc-a': new Map([['e1', { id: 'e1', '@type': 'Event', uid: 'u1', title: 'Hooked', start: '2026-11-10T09:00:00', duration: 'PT1H', calendarIds: { 'cal-a': true } }]]),
      'acc-b': new Map<string, Record<string, unknown>>(),
    };
    const client = makeFakeMoveClient(accounts, 'acc-a');
    const storeEv = { ...accounts['acc-a'].get('e1'), originalId: 'e1', accountId: 'acc-a', isOrigin: true } as unknown as CalendarEvent;
    useCalendarStore.setState({ calendars: [calA, calB], events: [storeEv] });

    // Veto on delete stops before anything is written.
    calendarHooks.onBeforeEventDelete.register('veto-plugin', () => false);
    const vetoed = await useCalendarStore.getState().moveEventToAccount(client, storeEv, calB.id, { userEmails: ['alice@a.test'] });
    expect(vetoed).toBeNull();
    expect(client.createCalendarObjectRaw).not.toHaveBeenCalled();
    clearAllHooks();

    // Register onCreatingEvent (must NOT be called on cross-account move) plus after-hooks.
    const onCreating = vi.fn(({ localEvent, serverEvent }) => ({ localEvent, serverEvent }));
    const onAfterCreate = vi.fn();
    const onAfterDelete = vi.fn();
    calendarHooks.onCreatingEvent.register('enc-plugin', onCreating);
    calendarHooks.onAfterEventCreate.register('p1', onAfterCreate);
    calendarHooks.onAfterEventDelete.register('p1', onAfterDelete);
    const otherTab = new BroadcastChannel('bulwark-calendar-sync');
    const heard: unknown[] = [];
    otherTab.onmessage = (e) => heard.push(e.data);

    const moved = await useCalendarStore.getState().moveEventToAccount(client, storeEv, calB.id, { userEmails: ['alice@a.test'] });
    expect(moved).not.toBeNull();
    expect(onCreating).not.toHaveBeenCalled();
    expect(moved!.calendarIds).toEqual({ [calB.id]: true });
    expect(useCalendarStore.getState().events).toHaveLength(1);
    expect(useCalendarStore.getState().events[0].id).toBe(moved!.id);
    expect(onAfterCreate).toHaveBeenCalledWith(expect.objectContaining({ uid: 'u1' }));
    expect(onAfterDelete).toHaveBeenCalledWith({ eventId: 'e1', title: 'Hooked' });
    await vi.waitFor(() => expect(heard).toEqual([{ type: 'event-moved', accountIds: ['acc-a', 'acc-b'] }]));
    otherTab.close();
  });

  it('finishes the server move cleanly without writing into the new account store or UI after a login switch', async () => {
    const accounts = {
      'acc-a': new Map([['e1', { id: 'e1', '@type': 'Event', uid: 'u-switch', title: 'In flight', start: '2026-11-10T09:00:00', duration: 'PT1H', calendarIds: { 'cal-a': true } }]]),
      'acc-b': new Map<string, Record<string, unknown>>(),
    };
    const client = makeFakeMoveClient(accounts, 'acc-a');
    let releaseCreate!: () => void;
    const origCreate = client.createCalendarObjectRaw.getMockImplementation() as (
      payload: Record<string, unknown>,
      accId?: string,
    ) => Promise<Record<string, unknown>>;
    client.createCalendarObjectRaw.mockImplementation(async (payload: Record<string, unknown>, accId?: string) => {
      await new Promise<void>((resolve) => { releaseCreate = resolve; });
      return origCreate(payload, accId);
    });
    useAuthStore.setState({ client: client as never });
    const storeEv = { ...accounts['acc-a'].get('e1'), originalId: 'e1', accountId: 'acc-a', isOrigin: true } as unknown as CalendarEvent;
    useCalendarStore.setState({ calendars: [calA, calB], events: [storeEv] });

    const setShowEventModal = vi.fn();
    const setEditEvent = vi.fn();
    const { result } = renderHook(() => useCalendarSave(
      { t: (k: string) => k, describeError: (_e: unknown, f: string) => f, tOffline: (k: string) => k, client } as never,
      {
        events: useCalendarStore.getState().events,
        createEvent: useCalendarStore.getState().createEvent,
        updateEvent: useCalendarStore.getState().updateEvent,
        moveEventToAccount: useCalendarStore.getState().moveEventToAccount,
        deleteEvent: useCalendarStore.getState().deleteEvent,
      } as never,
      { rememberEventCalendar: vi.fn(), userEmailsFor: () => ['alice@a.test'], resolveContactName: () => undefined } as never,
      { setShowEventModal, confirmAction: vi.fn(), editEvent: storeEv, setEditEvent, setJustSaved: vi.fn() } as never,
      { jumpTo: vi.fn() } as never,
      { refetchCurrentRange: vi.fn() } as never,
    ));

    const savePromise = result.current.handleSaveEvent({ calendarIds: { [calB.id]: true } }, false, undefined, 'this', { hasOtherChanges: false });
    await vi.waitFor(() => expect(releaseCreate).toBeDefined());

    // User switches login while the move is in flight!
    bumpStoreEpoch();
    const otherLoginEvent = { id: 'other-ev', uid: 'u-other', title: 'Login B event', calendarIds: { 'b-cal': true } } as unknown as CalendarEvent;
    useCalendarStore.setState({ calendars: [makeCal({ id: 'b-cal', name: 'Login B', accountId: 'login-b' })], events: [otherLoginEvent] });

    releaseCreate();
    await savePromise;

    // Server move finished cleanly (never left half-done between create and destroy)...
    expect(accounts['acc-a'].size).toBe(0);
    expect(accounts['acc-b'].size).toBe(1);
    // ...and Login B's store, editor, and toast list were NOT touched!
    expect(useCalendarStore.getState().events.map((e) => e.id)).toEqual(['other-ev']);
    expect(setShowEventModal).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it('refreshes both accounts in the store after an unclear move outcome', async () => {
    const accounts = {
      'acc-a': new Map([['e1', { id: 'e1', '@type': 'Event', uid: 'u-unc', title: 'Unclear', start: '2026-11-10T09:00:00', duration: 'PT1H', calendarIds: { 'cal-a': true } }]]),
      'acc-b': new Map<string, Record<string, unknown>>(),
    };
    const client = makeFakeMoveClient(accounts, 'acc-a');
    // Refuse destroy AND refuse rollback -> both_exist!
    client.destroyCalendarObjectRaw.mockRejectedValue(Object.assign(new Error('Forbidden'), { jmapType: 'forbidden' }));
    const storeEv = { ...accounts['acc-a'].get('e1'), originalId: 'e1', accountId: 'acc-a', isOrigin: true } as unknown as CalendarEvent;
    useCalendarStore.setState({
      calendars: [calA, calB],
      events: [storeEv],
      dateRange: { start: '2026-11-01T00:00:00Z', end: '2026-12-01T00:00:00Z' },
      eventsLoadError: false,
    });

    await expect(useCalendarStore.getState().moveEventToAccount(client, storeEv, calB.id, { userEmails: ['alice@a.test'] }))
      .rejects.toMatchObject({ code: 'both_exist' });

    await vi.waitFor(() => {
      expect(client.queryAllCalendarEvents).toHaveBeenCalledWith(
        expect.anything(), undefined, undefined, expect.objectContaining({ accountIds: ['acc-a', 'acc-b'] }),
      );
      expect(useCalendarStore.getState().events).toHaveLength(2);
    });
  });

  it('saves field edits first in source account, moves unchanged, notices when edit worked and move failed, and preserves override iCalendar', async () => {
    const accounts = {
      'acc-a': new Map([['e1', {
        id: 'e1', '@type': 'Event', uid: 'u-edit-first', title: 'Before',
        start: '2026-11-10T09:00:00', duration: 'PT1H', calendarIds: { 'cal-a': true },
        recurrenceRule: { '@type': 'RecurrenceRule', frequency: 'weekly' },
        recurrenceOverrides: { '2026-11-17T09:00:00': { title: 'Special', iCalendar: { name: 'vevent', properties: [['x-keep', {}, 'text', 'yes']] } } },
      }]]),
      'acc-b': new Map<string, Record<string, unknown>>(),
    };
    const client = makeFakeMoveClient(accounts, 'acc-a');
    useAuthStore.setState({ client: client as never });
    const storeEv = { ...accounts['acc-a'].get('e1'), originalId: 'e1', accountId: 'acc-a', isOrigin: true } as unknown as CalendarEvent;
    useCalendarStore.setState({ calendars: [calA, calB], events: [storeEv] });

    // Case 1: Destination already has the UID -> preflight refuses BEFORE saving any edit in acc-a.
    accounts['acc-b'].set('dup', { id: 'dup', uid: 'u-edit-first', calendarIds: { 'cal-b': true } });
    const setShowEventModal = vi.fn();
    const setEditEvent = vi.fn();
    const { result } = renderHook(() => useCalendarSave(
      { t: (k: string, p?: Record<string, string>) => (p?.reason ? `${k}:${p.reason}` : k), describeError: (e: unknown, f: string) => (e instanceof CalendarMoveError ? e.code : f), tOffline: (k: string) => k, client } as never,
      {
        events: useCalendarStore.getState().events,
        createEvent: useCalendarStore.getState().createEvent,
        updateEvent: useCalendarStore.getState().updateEvent,
        moveEventToAccount: useCalendarStore.getState().moveEventToAccount,
        deleteEvent: useCalendarStore.getState().deleteEvent,
      } as never,
      { rememberEventCalendar: vi.fn(), userEmailsFor: () => ['alice@a.test'], resolveContactName: () => undefined } as never,
      { showEventModal: true, setShowEventModal, confirmAction: vi.fn(), editEvent: storeEv, setEditEvent, setJustSaved: vi.fn() } as never,
      { jumpTo: vi.fn() } as never,
      { refetchCurrentRange: vi.fn() } as never,
    ));

    await act(async () => {
      await result.current.handleSaveEvent({ title: 'After', calendarIds: { [calB.id]: true } }, false, undefined, 'all', { hasOtherChanges: true });
    });

    // Preflight refused before any edit was saved.
    expect(accounts['acc-a'].get('e1')?.title).toBe('Before');
    expect(useToastStore.getState().toasts.some((t) => t.title === 'already_exists')).toBe(true);
    expect(setShowEventModal).not.toHaveBeenCalled();

    // Case 2: Clear the UID conflict, let the edit succeed in acc-a, then refuse the destroy during move ->
    // reports event_saved_move_failed and preserves override iCalendar in acc-a.
    accounts['acc-b'].delete('dup');
    useToastStore.setState({ toasts: [] });
    client.destroyCalendarObjectRaw.mockImplementationOnce(async () => {
      throw markServerRefusal(jmapSetError('forbidden', { type: 'forbidden' }));
    });

    await act(async () => {
      await result.current.handleSaveEvent({ title: 'After', calendarIds: { [calB.id]: true } }, false, undefined, 'all', { hasOtherChanges: true });
    });

    expect(accounts['acc-a'].get('e1')?.title).toBe('After');
    expect((accounts['acc-a'].get('e1')?.recurrenceOverrides as Record<string, Record<string, unknown>>)['2026-11-17T09:00:00'].iCalendar).toBeDefined();
    expect(useToastStore.getState().toasts.some((t) => t.title === 'notifications.event_saved_move_failed:delete_refused')).toBe(true);
    expect(setShowEventModal).toHaveBeenCalledWith(false);
  });

  it('moves nothing when the account is switched while the edit is still being saved, and says so', async () => {
    const accounts = {
      'acc-a': new Map([['e1', {
        id: 'e1', '@type': 'Event', uid: 'u-switch', title: 'Before',
        start: '2026-11-10T09:00:00', duration: 'PT1H', calendarIds: { 'cal-a': true },
      }]]),
      'acc-b': new Map<string, Record<string, unknown>>(),
    };
    const client = makeFakeMoveClient(accounts, 'acc-a');
    useAuthStore.setState({ client: client as never });
    const storeEv = { ...accounts['acc-a'].get('e1'), originalId: 'e1', accountId: 'acc-a', isOrigin: true } as unknown as CalendarEvent;
    useCalendarStore.setState({ calendars: [calA, calB], events: [storeEv] });
    const moveEventToAccount = vi.fn();
    const { result } = renderHook(() => useCalendarSave(
      { t: (k: string) => k, describeError: (_e: unknown, f: string) => f, tOffline: (k: string) => k, client } as never,
      {
        events: useCalendarStore.getState().events,
        createEvent: vi.fn(),
        updateEvent: async () => {
          useAuthStore.setState({ client: makeFakeMoveClient({ 'acc-c': new Map() }, 'acc-c') as never });
          bumpStoreEpoch();
          return true;
        },
        moveEventToAccount,
        deleteEvent: vi.fn(),
      } as never,
      { rememberEventCalendar: vi.fn(), userEmailsFor: () => ['alice@a.test'], resolveContactName: () => undefined } as never,
      { showEventModal: true, setShowEventModal: vi.fn(), confirmAction: vi.fn(), editEvent: storeEv, setEditEvent: vi.fn(), setJustSaved: vi.fn() } as never,
      { jumpTo: vi.fn() } as never,
      { refetchCurrentRange: vi.fn() } as never,
    ));

    await act(async () => {
      await result.current.handleSaveEvent({ title: 'After', calendarIds: { [calB.id]: true } }, false, undefined, 'this', { hasOtherChanges: true });
    });

    expect(moveEventToAccount).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts.map((t) => t.title)).toEqual(['notifications.event_saved_move_failed']);
  });

  it('refuses edit+move on a recurring occurrence before saving when another occurrence has a guest or the master has a custom time zone', async () => {
    const accounts = {
      'acc-a': new Map<string, Record<string, unknown>>([
        ['master-guest', {
          id: 'master-guest', '@type': 'Event', uid: 'u-occ-guest', title: 'Series',
          start: '2026-11-10T09:00:00', duration: 'PT1H', calendarIds: { 'cal-a': true },
          recurrenceRule: { '@type': 'RecurrenceRule', frequency: 'weekly' },
          recurrenceOverrides: {
            '2026-11-17T09:00:00': {
              'participants/g1': { '@type': 'Participant', name: 'Guest', email: 'guest@example.test', roles: { attendee: true } },
            },
          },
        }],
        ['master-tz', {
          id: 'master-tz', '@type': 'Event', uid: 'u-occ-tz', title: 'Custom TZ Series',
          start: '2026-11-10T09:00:00', duration: 'PT1H', timeZone: 'Custom/Mars', calendarIds: { 'cal-a': true },
          recurrenceRule: { '@type': 'RecurrenceRule', frequency: 'weekly' },
        }],
      ]),
      'acc-b': new Map<string, Record<string, unknown>>(),
    };
    const client = makeFakeMoveClient(accounts, 'acc-a');
    (client as Record<string, unknown>).getCalendarEvent = vi.fn(async (id: string) => accounts['acc-a'].get(id) ?? null);
    useAuthStore.setState({ client: client as never });

    // Occurrence 1 carries neither recurrenceOverrides nor master's custom timeZone locally.
    const occGuest: CalendarEvent = {
      id: 'master-guest-20261110', baseEventId: 'master-guest', recurrenceId: '2026-11-10T09:00:00',
      uid: 'u-occ-guest', title: 'Series', start: '2026-11-10T09:00:00', duration: 'PT1H',
      calendarIds: { 'cal-a': true }, accountId: 'acc-a', isOrigin: true,
    } as unknown as CalendarEvent;
    const occTz: CalendarEvent = {
      id: 'master-tz-20261110', baseEventId: 'master-tz', recurrenceId: '2026-11-10T09:00:00',
      uid: 'u-occ-tz', title: 'Custom TZ Series', start: '2026-11-10T09:00:00', duration: 'PT1H',
      calendarIds: { 'cal-a': true }, accountId: 'acc-a', isOrigin: true,
    } as unknown as CalendarEvent;
    useCalendarStore.setState({ calendars: [calA, calB], events: [occGuest, occTz] });

    for (const [occ, expectedCode, masterId, oldTitle] of [
      [occGuest, 'guests', 'master-guest', 'Series'],
      [occTz, 'custom_timezone', 'master-tz', 'Custom TZ Series'],
    ] as const) {
      useToastStore.setState({ toasts: [] });
      const { result } = renderHook(() => useCalendarSave(
        { t: (k: string) => k, describeError: (e: unknown, f: string) => (e instanceof CalendarMoveError ? e.code : f), tOffline: (k: string) => k, client } as never,
        {
          events: useCalendarStore.getState().events,
          createEvent: useCalendarStore.getState().createEvent,
          updateEvent: useCalendarStore.getState().updateEvent,
          moveEventToAccount: useCalendarStore.getState().moveEventToAccount,
          deleteEvent: useCalendarStore.getState().deleteEvent,
        } as never,
        { rememberEventCalendar: vi.fn(), userEmailsFor: () => ['alice@a.test'], resolveContactName: () => undefined } as never,
        { showEventModal: true, setShowEventModal: vi.fn(), confirmAction: vi.fn(), editEvent: occ, setEditEvent: vi.fn(), setJustSaved: vi.fn() } as never,
        { jumpTo: vi.fn() } as never,
        { refetchCurrentRange: vi.fn() } as never,
      ));

      await act(async () => {
        await result.current.handleSaveEvent({ title: 'Edited', calendarIds: { [calB.id]: true } }, false, undefined, 'all', { hasOtherChanges: true });
      });

      expect(useToastStore.getState().toasts.some((t) => t.title === expectedCode)).toBe(true);
      expect(accounts['acc-a'].get(masterId)?.title).toBe(oldTitle);
      expect(client.updateCalendarEvent).not.toHaveBeenCalled();
    }
  });

  it('reuses the pre-resolved master when removing recurrence during an edit+move of a client-expanded occurrence', async () => {
    const accounts = {
      'acc-a': new Map<string, Record<string, unknown>>([['m1', {
        id: 'm1', '@type': 'Event', uid: 'u-drop-rec', title: 'Weekly',
        start: '2026-11-10T09:00:00', duration: 'PT1H', calendarIds: { 'cal-a': true },
        recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'weekly' }],
      }]]),
      'acc-b': new Map<string, Record<string, unknown>>(),
    };
    const client = makeFakeMoveClient(accounts, 'acc-a');
    (client as Record<string, unknown>).queryCalendarEvents = vi.fn(async () => Array.from(accounts['acc-a'].values()));
    useAuthStore.setState({ client: client as never });

    const masterStore = { ...accounts['acc-a'].get('m1'), originalId: 'm1', accountId: 'acc-a', isOrigin: true } as unknown as CalendarEvent;
    // Client-expanded occurrence (no baseEventId, synthetic id, has recurrenceId + recurrenceRules).
    const clientOcc = {
      ...masterStore,
      id: 'm1_2026-11-17T09:00:00',
      recurrenceId: '2026-11-17T09:00:00',
      start: '2026-11-17T09:00:00',
    } as unknown as CalendarEvent;
    useCalendarStore.setState({ calendars: [calA, calB], events: [masterStore, clientOcc] });

    const { result } = renderHook(() => useCalendarSave(
      { t: (k: string) => k, describeError: (e: unknown, f: string) => (e instanceof CalendarMoveError ? e.code : f), tOffline: (k: string) => k, client } as never,
      {
        events: useCalendarStore.getState().events,
        createEvent: useCalendarStore.getState().createEvent,
        updateEvent: useCalendarStore.getState().updateEvent,
        moveEventToAccount: useCalendarStore.getState().moveEventToAccount,
        deleteEvent: useCalendarStore.getState().deleteEvent,
      } as never,
      { rememberEventCalendar: vi.fn(), userEmailsFor: () => ['alice@a.test'], resolveContactName: () => undefined } as never,
      { showEventModal: true, setShowEventModal: vi.fn(), confirmAction: vi.fn(), editEvent: clientOcc, setEditEvent: vi.fn(), setJustSaved: vi.fn() } as never,
      { jumpTo: vi.fn() } as never,
      { refetchCurrentRange: vi.fn() } as never,
    ));

    await act(async () => {
      await result.current.handleSaveEvent(
        { title: 'One-off now', recurrenceRules: null, calendarIds: { [calB.id]: true } },
        false,
        { initialAttendees: [], attendees: [], when: { allDay: false, start: new Date('2026-11-10T09:00:00'), end: new Date('2026-11-10T10:00:00') }, ruleChanged: true },
        'all',
        { hasOtherChanges: true },
      );
    });

    // Recurrence was removed in source and the now-single event moved cleanly into acc-b.
    expect(accounts['acc-a'].size).toBe(0);
    expect(accounts['acc-b'].size).toBe(1);
    const moved = Array.from(accounts['acc-b'].values())[0];
    expect(moved.title).toBe('One-off now');
    expect(moved.recurrenceRules ?? null).toBeNull();
  });

  it('closes only its own editor when a slow move finishes after the user opened another event', async () => {
    const accounts = {
      'acc-a': new Map<string, Record<string, unknown>>([
        ['ev-a', { id: 'ev-a', '@type': 'Event', uid: 'u-a', title: 'Event A', start: '2026-11-10T09:00:00', duration: 'PT1H', calendarIds: { 'cal-a': true } }],
        ['ev-b', { id: 'ev-b', '@type': 'Event', uid: 'u-b', title: 'Event B', start: '2026-11-11T09:00:00', duration: 'PT1H', calendarIds: { 'cal-a': true } }],
      ]),
      'acc-b': new Map<string, Record<string, unknown>>(),
    };
    const client = makeFakeMoveClient(accounts, 'acc-a');
    let releaseCreate!: () => void;
    const gate = new Promise<void>((resolve) => { releaseCreate = resolve; });
    const origCreate = client.createCalendarObjectRaw;
    client.createCalendarObjectRaw = vi.fn(async (payload: Record<string, unknown>, accountId?: string) => {
      await gate;
      return origCreate(payload, accountId);
    });
    useAuthStore.setState({ client: client as never });
    const evA = { ...accounts['acc-a'].get('ev-a'), originalId: 'ev-a', accountId: 'acc-a', isOrigin: true } as unknown as CalendarEvent;
    const evB = { ...accounts['acc-a'].get('ev-b'), originalId: 'ev-b', accountId: 'acc-a', isOrigin: true } as unknown as CalendarEvent;
    useCalendarStore.setState({ calendars: [calA, calB], events: [evA, evB] });

    const setShowEventModal = vi.fn();
    const setEditEvent = vi.fn();
    const { result, rerender } = renderHook(
      ({ open, current }: { open: boolean; current: CalendarEvent | null }) => useCalendarSave(
        { t: (k: string) => k, describeError: (_e: unknown, f: string) => f, tOffline: (k: string) => k, client } as never,
        {
          events: useCalendarStore.getState().events,
          createEvent: useCalendarStore.getState().createEvent,
          updateEvent: useCalendarStore.getState().updateEvent,
          moveEventToAccount: useCalendarStore.getState().moveEventToAccount,
          deleteEvent: useCalendarStore.getState().deleteEvent,
        } as never,
        { rememberEventCalendar: vi.fn(), userEmailsFor: () => ['alice@a.test'], resolveContactName: () => undefined } as never,
        { showEventModal: open, setShowEventModal, confirmAction: vi.fn(), editEvent: current, setEditEvent, setJustSaved: vi.fn() } as never,
        { jumpTo: vi.fn() } as never,
        { refetchCurrentRange: vi.fn() } as never,
      ),
      { initialProps: { open: true, current: evA as CalendarEvent | null } },
    );

    const savePromise = result.current.handleSaveEvent({ title: 'Event A', calendarIds: { [calB.id]: true } }, false, undefined, 'this', { hasOtherChanges: false });
    await vi.waitFor(() => expect(client.createCalendarObjectRaw).toHaveBeenCalled());

    // User closes Event A's editor (after lock expiry) and opens Event B's editor.
    rerender({ open: false, current: null });
    rerender({ open: true, current: evB });

    releaseCreate();
    await act(async () => { await savePromise; });

    // Move succeeded and showed its toast, WITHOUT closing Event B's editor!
    expect(accounts['acc-b'].size).toBe(1);
    expect(useToastStore.getState().toasts.some((t) => t.title === 'notifications.event_moved')).toBe(true);
    expect(setShowEventModal).not.toHaveBeenCalled();
    expect(setEditEvent).not.toHaveBeenCalled();
  });

  it('attaches Try again on Undo failure only for retryable errors, not uncertain or non-retryable ones', async () => {
    const accounts = {
      'acc-a': new Map([['e1', { id: 'e1', '@type': 'Event', uid: 'u-undo-sel', title: 'Call', start: '2026-11-10T09:00:00', duration: 'PT1H', calendarIds: { 'cal-a': true } }]]),
      'acc-b': new Map<string, Record<string, unknown>>(),
    };
    const client = makeFakeMoveClient(accounts, 'acc-a');
    useAuthStore.setState({ client: client as never });
    const storeEv = { ...accounts['acc-a'].get('e1'), originalId: 'e1', accountId: 'acc-a', isOrigin: true } as unknown as CalendarEvent;
    useCalendarStore.setState({ calendars: [calA, calB], events: [storeEv] });

    const moveEventToAccount = vi.fn(useCalendarStore.getState().moveEventToAccount);
    const { result } = renderHook(() => useCalendarSave(
      { t: (k: string) => k, describeError: (e: unknown, f: string) => (e instanceof CalendarMoveError ? e.code : f), tOffline: (k: string) => k, client } as never,
      {
        events: useCalendarStore.getState().events,
        createEvent: useCalendarStore.getState().createEvent,
        updateEvent: useCalendarStore.getState().updateEvent,
        moveEventToAccount,
        deleteEvent: useCalendarStore.getState().deleteEvent,
      } as never,
      { rememberEventCalendar: vi.fn(), userEmailsFor: () => ['alice@a.test'], resolveContactName: () => undefined } as never,
      { showEventModal: true, setShowEventModal: vi.fn(), confirmAction: vi.fn(), editEvent: storeEv, setEditEvent: vi.fn(), setJustSaved: vi.fn() } as never,
      { jumpTo: vi.fn() } as never,
      { refetchCurrentRange: vi.fn() } as never,
    ));

    await act(async () => {
      await result.current.handleSaveEvent({ title: 'Call', calendarIds: { [calB.id]: true } }, false, undefined, 'this', { hasOtherChanges: false });
    });

    const movedToast = useToastStore.getState().toasts.find((t) => t.title === 'notifications.event_moved');
    expect(movedToast?.action?.label).toBe('notifications.undo');

    // Non-retryable Undo errors must NOT attach a Try again action.
    for (const code of ['both_exist', 'delete_uncertain', 'create_uncertain', 'already_exists', 'not_found'] as const) {
      useToastStore.setState({ toasts: [] });
      moveEventToAccount.mockRejectedValueOnce(new CalendarMoveError(code));
      await act(async () => { movedToast!.action!.onClick(); });
      await vi.waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.title === code)).toBe(true));
      const errToast = useToastStore.getState().toasts.find((t) => t.title === code);
      expect(errToast?.action, `Undo failure ${code} should not offer Retry`).toBeUndefined();
    }

    // Retryable Undo error (delete_refused) DOES attach Try again.
    useToastStore.setState({ toasts: [] });
    moveEventToAccount.mockRejectedValueOnce(new CalendarMoveError('delete_refused'));
    await act(async () => { movedToast!.action!.onClick(); });
    await vi.waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.title === 'delete_refused')).toBe(true));
    expect(useToastStore.getState().toasts.find((t) => t.title === 'delete_refused')?.action?.label).toBe('status.retry');
  });

  it('keeps source calendar defaults on edit+move, allows changing privacy to public into a shared calendar, and refuses downServers before upload', async () => {
    const srcAlert = { da1: { '@type': 'Alert', action: 'display', trigger: { '@type': 'OffsetTrigger', offset: '-PT15M', relativeTo: 'start' } } } as unknown as NonNullable<Calendar['defaultAlertsWithTime']>;
    const dstAlert = { da2: { '@type': 'Alert', action: 'display', trigger: { '@type': 'OffsetTrigger', offset: '-PT30M', relativeTo: 'start' } } } as unknown as NonNullable<Calendar['defaultAlertsWithTime']>;
    const calSrc = makeCal({ id: 'cal-a', name: 'Personal', accountId: 'acc-a', isShared: false, defaultAlertsWithTime: srcAlert });
    const calShared = makeCal({
      id: 'acc-b:cal-b',
      originalId: 'cal-b',
      name: 'Alice Shared',
      accountId: 'acc-b',
      isShared: true,
      defaultAlertsWithTime: dstAlert,
      myRights: { ...fullRights, mayUpdatePrivate: false },
    });

    const privateEv = {
      id: 'ev-priv', originalId: 'ev-priv', uid: 'u-priv', title: 'Private note',
      start: '2026-11-10T09:00:00', duration: 'PT1H', timeZone: 'Europe/Berlin',
      calendarIds: { 'cal-a': true }, accountId: 'acc-a', isOrigin: true,
      privacy: 'private', useDefaultAlerts: true, alerts: srcAlert,
    } as unknown as CalendarEvent;

    const uploadBlob = vi.fn();
    const fakeClient = {
      getCalendarsAccountId: () => 'acc-a',
      getAccountId: () => 'acc-a',
      getServerUrl: () => 'https://mail.example.test',
      isOfflineOnly: () => false,
      uploadBlob,
      getCalendarObjectFull: vi.fn(async () => ({ object: structuredClone(privateEv) as unknown as Record<string, unknown>, state: 's1' })),
      findCalendarObjectIdsByUid: vi.fn(async () => []),
    };
    useAuthStore.setState({ client: fakeClient as never });
    useCalendarStore.setState({ calendars: [calSrc, calShared], events: [privateEv] });

    const onSave = vi.fn(async (_data: Partial<CalendarEvent>) => {});
    render(
      <EventModal
        event={privateEv}
        calendars={[calSrc, calShared]}
        startInEditMode
        currentUserEmails={['me@example.test']}
        onSave={onSave}
        onClose={vi.fn()}
      />,
    );

    // Pick the shared destination calendar.
    const calSelect = screen.getByRole('combobox', { name: /form\.calendar/i });
    fireEvent.change(calSelect, { target: { value: calShared.id } });

    // 1. Leaving privacy as 'private' into a shared calendar is refused BEFORE calling onSave.
    fireEvent.click(screen.getByRole('button', { name: /form\.save/i }));
    await vi.waitFor(() => {
      expect(useToastStore.getState().toasts.some((t) => t.title === 'event_move_private_in_shared')).toBe(true);
    });
    expect(onSave).not.toHaveBeenCalled();

    // 2. Privacy field stays editable during cross-account move from a personal calendar:
    // open More options and change Privacy from private to public -> saves privacy: 'public' AND keeps source calendar's -PT15M alerts!
    useToastStore.setState({ toasts: [] });
    const moreBtn = screen.getByTestId('event-more-options');
    if (moreBtn.getAttribute('aria-expanded') === 'false') fireEvent.click(moreBtn);
    const privacySelect = screen.getByLabelText(/form\.visibility/i);
    fireEvent.change(privacySelect, { target: { value: 'public' } });

    // 2a. With server marked down in downServers, preflight refuses BEFORE onSave / upload.
    useOfflineStore.setState({ downServers: [serverKey('https://mail.example.test')] });
    fireEvent.click(screen.getByRole('button', { name: /form\.save/i }));
    await vi.waitFor(() => {
      expect(useToastStore.getState().toasts.some((t) => t.title === 'event_move_offline')).toBe(true);
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(uploadBlob).not.toHaveBeenCalled();

    // 2b. Back online: save proceeds with privacy: 'public' and source alerts (-PT15M, not destination's -PT30M).
    useOfflineStore.setState({ downServers: [] });
    useToastStore.setState({ toasts: [] });
    fireEvent.click(screen.getByRole('button', { name: /form\.save/i }));
    await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const savedData = onSave.mock.calls[0]?.[0];
    expect(savedData?.privacy).toBe('public');
    expect(savedData?.useDefaultAlerts).toBe(true);
    expect(savedData?.alerts).toEqual(srcAlert);
  });

  it('guards cross-login task moves against login switches, downServers, and unclear outcomes', async () => {
    const accountsA = {
      'acc-a': new Map<string, Record<string, unknown>>([['t1', {
        id: 't1', '@type': 'Task', uid: 'u-task-guard', title: 'Ship',
        due: '2026-11-10T12:00:00', progress: 'needs-action', calendarIds: { 'cal-a': true },
      }]]),
    };
    const accountsB = { 'acc-b': new Map<string, Record<string, unknown>>() };
    const clientA = makeFakeMoveClient(accountsA, 'acc-a');
    const clientB = makeFakeMoveClient(accountsB, 'acc-b');
    (clientA as Record<string, unknown>).getCalendarTasks = vi.fn(async () => []);
    (clientB as Record<string, unknown>).getCalendarTasks = vi.fn(async () => []);

    setClientLookup((id) => (id === 'login-a' ? clientA as unknown as IJMAPClient : id === 'login-b' ? clientB as unknown as IJMAPClient : undefined));
    useAuthStore.setState({ client: clientA as never });
    const initialTask = {
      id: 'login-a::t1', uid: 'u-task-guard', title: 'Ship',
      due: '2026-11-10T12:00:00', progress: 'needs-action',
      calendarIds: { 'login-a::cal-a': true }, localAccountId: 'login-a',
    } as unknown as CalendarTask;
    useTaskStore.setState({
      tasks: [initialTask],
      accountClients: [
        { localAccountId: 'login-a', client: clientA as unknown as IJMAPClient },
        { localAccountId: 'login-b', client: clientB as unknown as IJMAPClient },
      ],
    });

    // 1. downServers refuses immediately with offline.
    useOfflineStore.setState({ downServers: [serverKey('https://acc-b.example.test')] });
    await expect(useTaskStore.getState().updateTask(
      clientA as unknown as IJMAPClient,
      'login-a::t1',
      { calendarIds: { 'login-b::cal-b': true } },
    )).rejects.toMatchObject({ code: 'offline', kind: 'task' });
    useOfflineStore.setState({ downServers: [] });

    // 2. Login switch mid-move: server move finishes cleanly, store is NOT written into the new login.
    const origCreate = clientB.createCalendarObjectRaw;
    clientB.createCalendarObjectRaw = vi.fn(async (payload: Record<string, unknown>, accountId?: string) => {
      const res = await origCreate(payload, accountId);
      bumpStoreEpoch();
      useTaskStore.setState({ tasks: [{ id: 'other-task', title: 'Other Login Task' } as CalendarTask] });
      return res;
    });
    await useTaskStore.getState().updateTask(
      clientA as unknown as IJMAPClient,
      'login-a::t1',
      { calendarIds: { 'login-b::cal-b': true } },
    );
    expect(accountsA['acc-a'].size).toBe(0);
    expect(accountsB['acc-b'].size).toBe(1);
    expect(useTaskStore.getState().tasks.map((t) => t.id)).toEqual(['other-task']);
  });

  it('offers Undo toast after cross-account move, retries Undo after a transient failure, and moves back', async () => {
    const accounts = {
      'acc-a': new Map([['e1', { id: 'e1', '@type': 'Event', uid: 'u-undo', title: 'Dentist', start: '2026-11-10T09:00:00', duration: 'PT1H', calendarIds: { 'cal-a': true } }]]),
      'acc-b': new Map<string, Record<string, unknown>>(),
    };
    const client = makeFakeMoveClient(accounts, 'acc-a');
    useAuthStore.setState({ client: client as never });
    const storeEv = { ...accounts['acc-a'].get('e1'), originalId: 'e1', accountId: 'acc-a', isOrigin: true } as unknown as CalendarEvent;
    useCalendarStore.setState({ calendars: [calA, calB], events: [storeEv] });

    const setShowEventModal = vi.fn();
    const setEditEvent = vi.fn();
    const { result } = renderHook(() => useCalendarSave(
      { t: (k: string) => k, describeError: (_e: unknown, f: string) => f, tOffline: (k: string) => k, client } as never,
      {
        events: useCalendarStore.getState().events,
        createEvent: useCalendarStore.getState().createEvent,
        updateEvent: useCalendarStore.getState().updateEvent,
        moveEventToAccount: useCalendarStore.getState().moveEventToAccount,
        deleteEvent: useCalendarStore.getState().deleteEvent,
      } as never,
      { rememberEventCalendar: vi.fn(), userEmailsFor: () => ['alice@a.test'], resolveContactName: () => undefined } as never,
      { setShowEventModal, confirmAction: vi.fn(), editEvent: storeEv, setEditEvent, setJustSaved: vi.fn() } as never,
      { jumpTo: vi.fn() } as never,
      { refetchCurrentRange: vi.fn() } as never,
    ));

    await act(async () => {
      await result.current.handleSaveEvent({ title: 'Dentist', calendarIds: { [calB.id]: true } }, false, undefined, 'this', { hasOtherChanges: false });
    });

    expect(accounts['acc-a'].size).toBe(0);
    expect(accounts['acc-b'].size).toBe(1);
    const toastEntry = useToastStore.getState().toasts.find((t) => t.title === 'notifications.event_moved');
    expect(toastEntry?.action?.label).toBe('notifications.undo');

    // First Undo click fails because momentarily offline -> must offer Retry on the error toast and NOT permanently lock Undo!
    useOfflineStore.setState({ browserOffline: true });
    await act(async () => {
      toastEntry!.action!.onClick();
    });
    await vi.waitFor(() => {
      expect(useToastStore.getState().toasts.some((t) => t.title === 'notifications.event_move_error')).toBe(true);
    });
    const errorToast = useToastStore.getState().toasts.find((t) => t.title === 'notifications.event_move_error');
    expect(errorToast?.action?.label).toBe('status.retry');
    expect(accounts['acc-b'].size).toBe(1);

    // Back online: clicking Retry on the error toast succeeds and moves the event back!
    useOfflineStore.setState({ browserOffline: false });
    await act(async () => {
      errorToast!.action!.onClick();
    });

    await vi.waitFor(() => {
      expect(accounts['acc-b'].size).toBe(0);
      expect(accounts['acc-a'].size).toBe(1);
    });
    const back = Array.from(accounts['acc-a'].values())[0];
    expect(back.uid).toBe('u-undo');
    expect(back.calendarIds).toEqual({ 'cal-a': true });
  });

  it('moves a private event into a group calendar and allows Undo back into the group calendar', async () => {
    const accounts: Record<string, Map<string, Record<string, unknown>>> = {
      'acc-a': new Map(),
      'acc-group': new Map([['ev-gp', {
        id: 'ev-gp', '@type': 'Event', uid: 'u-gp', title: 'Private Group Event',
        start: '2026-11-10T09:00:00', duration: 'PT1H', timeZone: 'Europe/Berlin',
        calendarIds: { 'cal-g': true }, privacy: 'private',
      }]]),
    };
    const fakeClient = makeFakeMoveClient(accounts, 'acc-a');
    const calPersonal = makeCal({ id: 'cal-a', name: 'Personal', accountId: 'acc-a', isShared: false });
    const calGroup = makeCal({
      id: 'acc-group:cal-g',
      originalId: 'cal-g',
      name: 'Engineering Group',
      accountId: 'acc-group',
      isShared: true,
      myRights: { ...fullRights, mayUpdatePrivate: true },
    });
    const ev = {
      id: 'acc-group:ev-gp',
      originalId: 'ev-gp',
      uid: 'u-gp',
      title: 'Private Group Event',
      start: '2026-11-10T09:00:00',
      duration: 'PT1H',
      timeZone: 'Europe/Berlin',
      calendarIds: { 'acc-group:cal-g': true },
      accountId: 'acc-group',
      isShared: true,
      isOrigin: true,
      privacy: 'private',
    } as unknown as CalendarEvent;
    useAuthStore.setState({ client: fakeClient as never });
    useCalendarStore.setState({ calendars: [calPersonal, calGroup], events: [ev] });

    // Move private event OUT of group calendar into personal calendar.
    const moved = await useCalendarStore.getState().moveEventToAccount(fakeClient as never, ev, calPersonal.id, { userEmails: ['me@example.test'] });
    expect(moved).toBeTruthy();
    expect(accounts['acc-group'].size).toBe(0);
    expect(accounts['acc-a'].size).toBe(1);

    // Undo: move private event BACK into group calendar (must NOT be rejected by preflight).
    const restored = await useCalendarStore.getState().moveEventToAccount(fakeClient as never, moved!, calGroup.id, { userEmails: ['me@example.test'] });
    expect(restored).toBeTruthy();
    expect(accounts['acc-a'].size).toBe(0);
    expect(accounts['acc-group'].size).toBe(1);
    expect(Array.from(accounts['acc-group'].values())[0].privacy).toBe('private');
  });

  it('resolves unloaded calendar defaults on cross-login task moves and refreshes both accounts on shared-list unclear outcomes', async () => {
    const srcAlert = { da1: { '@type': 'Alert', action: 'display', trigger: { '@type': 'OffsetTrigger', offset: '-PT15M', relativeTo: 'start' } } } as unknown as NonNullable<Calendar['defaultAlertsWithTime']>;
    const accountsA = {
      'acc-a': new Map<string, Record<string, unknown>>([['t-def', {
        id: 't-def', '@type': 'Task', uid: 'u-t-def', title: 'Task with default alert',
        due: '2026-11-10T12:00:00', progress: 'needs-action',
        calendarIds: { 'cal-a': true }, useDefaultAlerts: true,
      }]]),
    };
    const accountsB = { 'acc-b': new Map<string, Record<string, unknown>>() };
    const clientA = {
      ...makeFakeMoveClient(accountsA, 'acc-a'),
      getAllCalendars: vi.fn(async () => [makeCal({ id: 'cal-a', accountId: 'acc-a', defaultAlertsWithTime: srcAlert })]),
      getCalendarTasks: vi.fn(async () => []),
    };
    const clientB = {
      ...makeFakeMoveClient(accountsB, 'acc-b'),
      getAllCalendars: vi.fn(async () => [makeCal({ id: 'cal-b', accountId: 'acc-b' })]),
      getCalendarTasks: vi.fn(async () => []),
    };

    const { setClientLookup } = await import('@/stores/client-registry');
    setClientLookup((id) => (id === 'login-a' ? clientA as never : id === 'login-b' ? clientB as never : undefined));
    useAuthStore.setState({ client: clientA as never });
    // Calendar store is empty (user opened Tasks directly without opening Calendar).
    useCalendarStore.setState({ calendars: [], events: [] });
    useTaskStore.setState({
      tasks: [{
        id: `${buildCrossAccountIdPrefix('login-a')}t-def`,
        uid: 'u-t-def',
        title: 'Task with default alert',
        due: '2026-11-10T12:00:00',
        progress: 'needs-action',
        calendarIds: { [`${buildCrossAccountIdPrefix('login-a')}cal-a`]: true },
        useDefaultAlerts: true,
      } as unknown as CalendarTask],
    });

    await useTaskStore.getState().updateTask(clientA as never, `${buildCrossAccountIdPrefix('login-a')}t-def`, {
      calendarIds: { [`${buildCrossAccountIdPrefix('login-b')}cal-b`]: true },
    });

    const movedTask = Array.from(accountsB['acc-b'].values())[0];
    expect(movedTask.useDefaultAlerts).toBe(false);
    expect(Object.values((movedTask.alerts as Record<string, { trigger?: { offset?: string } }>) ?? {})).toHaveLength(1);
    expect(Object.values((movedTask.alerts as Record<string, { trigger?: { offset?: string } }>) ?? {})[0]?.trigger?.offset).toBe('-PT15M');

    // Same-login multi-login shared move and single-login shared move both notify source + destination accounts on unclear outcomes.
    const stateChanges: string[] = [];
    const { setOfflineHooks } = await import('@/lib/jmap/offline-hooks');
    setOfflineHooks({
      intercept: async () => null,
      record: () => {},
      stateChange: (_c: unknown, payload: { changed?: Record<string, unknown> }) => {
        for (const accId of Object.keys(payload.changed ?? {})) stateChanges.push(accId);
      },
    } as never);

    try {
      const fetchTasksSpy = vi.fn(async () => {});
      useTaskStore.setState({ fetchTasks: fetchTasksSpy as never });

      const sharedFailClient = {
        ...clientA,
        updateCalendarTask: vi.fn(async () => { throw new CalendarMoveError('delete_uncertain', { kind: 'task' }); }),
      };
      setClientLookup((id) => (id === 'login-a' ? sharedFailClient as never : undefined));
      useAuthStore.setState({ client: sharedFailClient as never });

      // Multi-login same-login-to-shared branch
      await expect(useTaskStore.getState().updateTask(sharedFailClient as never, `${buildCrossAccountIdPrefix('login-a')}t-1`, {
        calendarIds: { [`${buildCrossAccountIdPrefix('login-a')}acc-shared:cal-s`]: true },
      })).rejects.toMatchObject({ code: 'delete_uncertain' });
      expect(stateChanges).toContain('acc-a');
      expect(stateChanges).toContain('acc-shared');
      expect(fetchTasksSpy).toHaveBeenCalledTimes(1);

      // Single-login shared branch
      stateChanges.length = 0;
      await expect(useTaskStore.getState().updateTask(sharedFailClient as never, 't-1', {
        calendarIds: { 'acc-shared:cal-s': true },
      })).rejects.toMatchObject({ code: 'delete_uncertain' });
      expect(stateChanges).toContain('acc-a');
      expect(stateChanges).toContain('acc-shared');
      expect(fetchTasksSpy).toHaveBeenCalledTimes(2);
    } finally {
      setOfflineHooks(null);
    }
  });
});

describe('useCalendarErrorMessage for all CalendarMoveError codes', () => {
  const cases: Array<[CalendarMoveErrorCode, string]> = [
    ['guests', 'event_move_guests'],
    ['invitation', 'event_move_invitation'],
    ['occurrence', 'event_move_occurrence'],
    ['readonly', 'event_move_readonly'],
    ['subscription', 'event_move_subscription'],
    ['birthday', 'event_move_birthday'],
    ['offline', 'event_move_offline'],
    ['already_exists', 'event_move_already_exists'],
    ['verification_failed', 'event_move_verification_failed'],
    ['delete_refused', 'event_move_delete_refused'],
    ['both_exist', 'event_move_both_exist'],
    ['create_uncertain', 'event_move_create_uncertain'],
    ['delete_uncertain', 'event_move_delete_uncertain'],
    ['not_found', 'event_move_not_found'],
    ['changed_elsewhere', 'event_move_changed_elsewhere'],
    ['removed_elsewhere', 'event_move_removed_elsewhere'],
    ['custom_timezone', 'event_move_custom_timezone'],
    ['private_in_shared', 'event_move_private_in_shared'],
  ];

  it.each(cases)('maps event %s to %s', (code, key) => {
    const { result } = renderHook(() => useCalendarErrorMessage());
    expect(result.current(new CalendarMoveError(code), 'fallback')).toBe(key);
  });

  it.each<[CalendarMoveErrorCode, string]>([
    ['offline', 'task_move_offline'],
    ['already_exists', 'task_move_already_exists'],
    ['verification_failed', 'task_move_verification_failed'],
    ['delete_refused', 'task_move_delete_refused'],
    ['both_exist', 'task_move_both_exist'],
    ['create_uncertain', 'task_move_create_uncertain'],
    ['delete_uncertain', 'task_move_delete_uncertain'],
    ['not_found', 'task_move_not_found'],
    ['changed_elsewhere', 'task_move_changed_elsewhere'],
    ['removed_elsewhere', 'task_move_removed_elsewhere'],
  ])('maps task %s to %s', (code, key) => {
    const { result } = renderHook(() => useCalendarErrorMessage());
    expect(result.current(new CalendarMoveError(code, { kind: 'task' }), 'fallback')).toBe(key);
  });

  it('maps both_exist and create_uncertain with calendar names to the named message keys', () => {
    const { result } = renderHook(() => useCalendarErrorMessage());
    expect(result.current(
      new CalendarMoveError('both_exist', { sourceCalendarName: 'Personal', destCalendarName: 'Team' }),
      'fallback',
    )).toBe('event_move_both_exist_named');
    expect(result.current(
      new CalendarMoveError('both_exist', { kind: 'task', sourceCalendarName: 'Personal', destCalendarName: 'Team' }),
      'fallback',
    )).toBe('task_move_both_exist_named');
    expect(result.current(
      new CalendarMoveError('create_uncertain', { destCalendarName: 'Team' }),
      'fallback',
    )).toBe('event_move_create_uncertain_named');
    expect(result.current(
      new CalendarMoveError('create_uncertain', { kind: 'task', destCalendarName: 'Team' }),
      'fallback',
    )).toBe('task_move_create_uncertain_named');
  });

  it('maps attachment_failed with and without attachmentName', () => {
    const { result } = renderHook(() => useCalendarErrorMessage());
    expect(result.current(new CalendarMoveError('attachment_failed', { attachmentName: 'plan.pdf' }), 'fallback')).toBe('event_move_attachment_failed');
    expect(result.current(new CalendarMoveError('attachment_failed'), 'fallback')).toBe('event_move_attachment_failed_generic');
  });
});
