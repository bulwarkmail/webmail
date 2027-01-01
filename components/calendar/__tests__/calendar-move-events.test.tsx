import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventModal } from '@/components/calendar/event-modal';
import { CalendarSelect } from '@/components/calendar/calendar-select';
import { useCalendarStore } from '@/stores/calendar-store';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useToastStore } from '@/stores/toast-store';
import { useOfflineStore } from '@/lib/offline/state';
import { calendarHooks, clearAllHooks } from '@/lib/plugin-hooks';
import { useCalendarErrorMessage } from '@/hooks/use-calendar-error-message';
import { CalendarMoveError, type CalendarMoveErrorCode } from '@/lib/jmap/calendar-move';
import { FakeBroadcastChannel } from '@/lib/__tests__/fixtures/fake-broadcast-channel';
import { makeCalendar } from '@/stores/__tests__/helpers/calendars';
import { setClientLookup } from '@/stores/client-registry';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';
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
      return found ? structuredClone(found) : null;
    }),
    findCalendarObjectIdsByUid: vi.fn(async (uid: string, accountId?: string) => {
      const acc = accountId ?? primaryAccountId;
      const map = accountMap[acc];
      if (!map) return [];
      return Array.from(map.values()).filter((e) => e.uid === uid).map((e) => String(e.id));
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

  it('prevents closing the editor via Close, Cancel, or Escape while a move/save is in flight', async () => {
    let finishSave!: () => void;
    const onSave = vi.fn(() => new Promise<void>((resolve) => { finishSave = resolve; }));
    const onClose = vi.fn();
    const onSavingChange = vi.fn();
    const ev = {
      id: 'ev-1', uid: 'u1', '@type': 'Event', title: 'Meeting', description: '',
      start: '2026-11-10T09:00:00', duration: 'PT1H', timeZone: 'Europe/Berlin', showWithoutTime: false,
      calendarIds: { 'cal-a': true }, accountId: 'acc-a', isOrigin: true,
    } as unknown as CalendarEvent;

    render(
      <EventModal
        event={ev}
        startInEditMode
        calendars={[calA, calB]}
        onSave={onSave}
        onClose={onClose}
        onSavingChange={onSavingChange}
        currentUserEmails={['alice@a.test']}
      />,
    );

    fireEvent.change(screen.getByTestId('calendar-select'), { target: { value: calB.id } });
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    await vi.waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSavingChange).toHaveBeenCalledWith(true);
    expect(screen.getByLabelText('close')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'form.cancel' })).toBeDisabled();

    // Pressing Escape while saving must not close the editor.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => { finishSave(); });
    await vi.waitFor(() => expect(onSavingChange).toHaveBeenLastCalledWith(false));
  });
});

describe('calendar store moveEventToAccount — plugins, broadcast, colliding-uid refetch, and Undo', () => {
  const calA = makeCal({ id: 'cal-a', originalId: 'cal-a', name: 'Mine', accountId: 'acc-a', accountName: 'alice@a.test' });
  const calB = makeCal({ id: 'acc-b:cal-b', originalId: 'cal-b', name: 'Shared', accountId: 'acc-b', accountName: 'bob@a.test', isShared: true });

  it('fires create and delete plugin hooks and respects plugin vetoes before writing anything', async () => {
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

    // Register after-hooks and BroadcastChannel listener.
    const onAfterCreate = vi.fn();
    const onAfterDelete = vi.fn();
    calendarHooks.onAfterEventCreate.register('p1', onAfterCreate);
    calendarHooks.onAfterEventDelete.register('p1', onAfterDelete);
    const otherTab = new BroadcastChannel('bulwark-calendar-sync');
    const heard: unknown[] = [];
    otherTab.onmessage = (e) => heard.push(e.data);

    const moved = await useCalendarStore.getState().moveEventToAccount(client, storeEv, calB.id, { userEmails: ['alice@a.test'] });
    expect(moved).not.toBeNull();
    expect(moved!.calendarIds).toEqual({ [calB.id]: true });
    expect(useCalendarStore.getState().events).toHaveLength(1);
    expect(useCalendarStore.getState().events[0].id).toBe(moved!.id);
    expect(onAfterCreate).toHaveBeenCalledWith(expect.objectContaining({ uid: 'u1' }));
    expect(onAfterDelete).toHaveBeenCalledWith({ eventId: 'e1', title: 'Hooked' });
    await vi.waitFor(() => expect(heard).toEqual([{ type: 'event-moved', accountIds: ['acc-a', 'acc-b'] }]));
    otherTab.close();
  });

  it('refetches a colliding account when an SSE partial reload brings a uid still cached in another account', async () => {
    // Second browser scenario: acc-b (shared) has stale copy of uid-1; SSE reloads acc-a which now has uid-1.
    const accounts = {
      'acc-a': new Map([['new-1', { id: 'new-1', '@type': 'Event', uid: 'uid-1', title: 'Moved', start: '2026-11-10T09:00:00', duration: 'PT1H', calendarIds: { 'cal-a': true } }]]),
      'acc-b': new Map<string, Record<string, unknown>>(), // already deleted on server!
    };
    const client = makeFakeMoveClient(accounts, 'acc-a');
    const staleShared = {
      id: 'acc-b:old-1', originalId: 'old-1', uid: 'uid-1', title: 'Moved',
      start: '2026-11-10T09:00:00', duration: 'PT1H', calendarIds: { [calB.id]: true }, accountId: 'acc-b', isShared: true,
    } as unknown as CalendarEvent;
    useCalendarStore.setState({
      calendars: [calA, calB],
      events: [staleShared],
      dateRange: { start: '2026-11-01T00:00:00Z', end: '2026-12-01T00:00:00Z' },
      eventsLoadError: false,
    });

    await useCalendarStore.getState().fetchEvents(client, '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z', { silent: true, accountIds: ['acc-a'] });

    // Wait for follow-up silent refetch of acc-b to clear the stale duplicate.
    await vi.waitFor(() => {
      expect(useCalendarStore.getState().events).toHaveLength(1);
      expect(useCalendarStore.getState().events[0].accountId).toBe('acc-a');
    });
  });

  it('offers Undo toast after cross-account move and moves the event back on click', async () => {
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
      await result.current.handleSaveEvent({ title: 'Dentist', calendarIds: { [calB.id]: true } });
    });

    expect(accounts['acc-a'].size).toBe(0);
    expect(accounts['acc-b'].size).toBe(1);
    const toastEntry = useToastStore.getState().toasts.find((t) => t.title === 'notifications.event_moved');
    expect(toastEntry?.action?.label).toBe('notifications.undo');

    // Click Undo -> moves back to acc-a with the same 5-step care!
    await act(async () => {
      toastEntry!.action!.onClick();
    });

    await vi.waitFor(() => {
      expect(accounts['acc-b'].size).toBe(0);
      expect(accounts['acc-a'].size).toBe(1);
    });
    const back = Array.from(accounts['acc-a'].values())[0];
    expect(back.uid).toBe('u-undo');
    expect(back.calendarIds).toEqual({ 'cal-a': true });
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
  ];

  it.each(cases)('maps %s to %s', (code, key) => {
    const { result } = renderHook(() => useCalendarErrorMessage());
    expect(result.current(new CalendarMoveError(code), 'fallback')).toBe(key);
  });

  it('maps attachment_failed with and without attachmentName', () => {
    const { result } = renderHook(() => useCalendarErrorMessage());
    expect(result.current(new CalendarMoveError('attachment_failed', { attachmentName: 'plan.pdf' }), 'fallback')).toBe('event_move_attachment_failed');
    expect(result.current(new CalendarMoveError('attachment_failed'), 'fallback')).toBe('event_move_attachment_failed_generic');
  });
});
