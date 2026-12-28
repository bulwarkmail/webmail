import { draggedData } from '@/lib/__tests__/helpers/drag-transfer';
import { act, render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';
import { useCalendarStore } from '@/stores/calendar-store';
import { useAuthStore } from '@/stores/auth-store';
import { readLocalSettingStamps } from '@/stores/settings-sync';
import { useSettingsStore } from '@/stores/settings-store';
import { useToastStore } from '@/stores/toast-store';
import { useTaskStore } from '@/stores/task-store';
import { usePolicyStore } from '@/stores/policy-store';
import { DEFAULT_ORGANISATION_POLICY } from '@/lib/admin/organisation-policy';
import { useAccountStore } from '@/stores/account-store';
import { savePendingWebcal } from '@/lib/protocol-handlers/session';

// The whole calendar page, with the shell around it stubbed out and the
// stores holding a fixed set of calendars and events.

const media = vi.hoisted(() => ({ mobile: false, desktop: true }));
vi.mock('@/hooks/use-media-query', async () => (await import('./helpers/media-query')).screenSize(media));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/sidebar-apps-modal', () => ({ SidebarAppsModal: () => null }));
vi.mock('@/components/layout/inline-app-view', () => ({ InlineAppView: () => null }));
vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
vi.mock('@/components/plugins/app-top-banner-slot', () => ({ AppTopBannerSlot: () => null }));
vi.mock('@/hooks/use-refresh-gesture', () => ({ useRefreshGesture: () => ({ indicator: null }) }));
vi.mock('@/hooks/use-calendar-push-refresh', () => ({ useCalendarPushRefresh: () => {} }));
vi.mock('@/hooks/use-account-principal-emails', () => ({ useAccountPrincipalEmails: () => [] }));
// One router for the whole page, so a test can see where it was sent.
const router = vi.hoisted(() => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/en',
  Link: ({ children }: { children: React.ReactNode }) => children,
}));
const config = vi.hoisted(() => ({ demoMode: false }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => config }));
const lite = vi.hoisted(() => ({ on: false }));
vi.mock('@/lib/lite', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/lite')>()),
  get IS_LITE() { return lite.on; },
}));

import { CalendarApp } from '../calendar-app';
import { PHONE_VIEW_KEY } from '../use-calendar-view-mode';
import { cancellationsSent } from '../calendar-question';
import { SchedulingDeniedError } from '@/lib/jmap/scheduling-error';
import { noteNotTold } from '@/lib/jmap/not-told';
import { useRegisteredCommandGroups } from '@/lib/command-registry';
import { onPageNavigation } from '@/lib/plugin-sandbox/page-navigation';
import { RIGHTS, calendars, makeEvent, client, store, setUp } from './helpers/calendar-page';

/** The empty hour slots of the time grid (buttons inside the day cells). */
const slots = () => Array.from(document.querySelectorAll<HTMLElement>('[data-slot]'));

/** A month view day cell, found by its date button (the cell itself has no name). */
function monthCell(day: RegExp): HTMLElement | undefined {
  return screen.getAllByRole('gridcell').find((c) => day.test(c.querySelector('[data-day-button]')?.getAttribute('aria-label') ?? ''));
}

// The first render loads the whole page and is slow under load.
vi.setConfig({ testTimeout: 30000 });

function renderApp() {
  return render(<CalendarApp />);
}

beforeEach(() => {
  media.mobile = false;
  media.desktop = true;
  localStorage.removeItem(PHONE_VIEW_KEY);
  setUp();
});

// A phone opens on the view last picked on it; these tests leave it on one.
const phoneLeftOn = (view: string) => localStorage.setItem(PHONE_VIEW_KEY, view);

describe('CalendarApp keyboard shortcuts', () => {
  it('leaves Ctrl, Cmd and Alt combinations to the browser', () => {
    renderApp();
    fireEvent.keyDown(document.body, { key: 'a', code: 'KeyA', ctrlKey: true });
    fireEvent.keyDown(document.body, { key: 'd', code: 'KeyD', metaKey: true });
    fireEvent.keyDown(document.body, { key: 'ArrowLeft', code: 'ArrowLeft', altKey: true });
    expect(useCalendarStore.getState().viewMode).toBe('week');
    expect(useCalendarStore.getState().selectedDate).toEqual(new Date(2026, 9, 12));
  });

  it('switches views by the physical key on any layout', () => {
    renderApp();
    // A Cyrillic layout types "ф" on the A key.
    fireEvent.keyDown(document.body, { key: 'ф', code: 'KeyA' });
    expect(useCalendarStore.getState().viewMode).toBe('agenda');
  });

  it('keeps working while the hover preview of an event shows', async () => {
    renderApp();
    const card = screen.getAllByRole('button', { name: /Standup/ })[0];
    fireEvent.mouseEnter(card);
    await screen.findByRole('dialog', { name: 'Standup' });
    fireEvent.keyDown(document.body, { key: 'm', code: 'KeyM' });
    expect(useCalendarStore.getState().viewMode).toBe('month');
  });

  // New 6: the preview opened on top of the open editor.
  it('opens no hover preview while an editor is open', async () => {
    setUp([makeEvent(), makeEvent({ id: 'e2', uid: 'u2', title: 'Retro', start: '2026-10-13T14:00:00' })]);
    renderApp();
    fireEvent.click(screen.getAllByRole('button', { name: /Standup/ })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'events.edit' }));
    await screen.findByRole('dialog', { name: 'events.edit' });
    fireEvent.mouseEnter(screen.getAllByRole('button', { name: /Retro/ })[0]);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('dialog', { name: 'Retro' })).toBeNull();
  });
});

function PaletteGroups() {
  const groups = useRegisteredCommandGroups();
  return <ul data-testid="palette">{groups.flatMap((g) => g.commands.map((c) => <li key={`${g.label}:${c.id}`}><button type="button" onClick={c.run}>{`${g.label}: ${c.label}`}</button></li>))}</ul>;
}

describe('CalendarApp in the command palette', () => {
  it('offers Calendar commands while the calendar is open', () => {
    render(<><CalendarApp /><PaletteGroups /></>);
    const items = screen.getByTestId('palette').textContent ?? '';
    expect(items).toContain('calendar: events.new_event');
    expect(items).toContain('calendar: events.go_to_today');
    expect(items).toContain('calendar: commands.month');
    expect(items).toContain('calendar: toolbar.import');
    expect(items).toContain('calendar: refresh');
    // The view on screen isn't offered again.
    expect(items).not.toContain('calendar: commands.week');
  });

  it('runs a view command', () => {
    render(<><CalendarApp /><PaletteGroups /></>);
    fireEvent.click(within(screen.getByTestId('palette')).getByText('calendar: commands.day'));
    expect(useCalendarStore.getState().viewMode).toBe('day');
  });
});

describe('CalendarApp in the Tasks view', () => {
  beforeEach(() => setUp([makeEvent()], 'tasks'));

  it('has no date navigation', () => {
    renderApp();
    expect(screen.queryByRole('button', { name: 'nav_prev' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'nav_next' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'views.today' })).toBeNull();
  });

  it('creates a task with n, not an event', () => {
    renderApp();
    fireEvent.keyDown(document.body, { key: 'n', code: 'KeyN' });
    expect(screen.getByRole('heading', { name: 'tasks.create' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'events.create' })).toBeNull();
  });

  it('creates a task with the phone create button', () => {
    media.mobile = true;
    media.desktop = false;
    phoneLeftOn('tasks');
    renderApp();
    // The floating button, after the drawer's.
    fireEvent.click(screen.getAllByRole('button', { name: 'events.new_task' }).at(-1)!);
    expect(screen.getByRole('dialog', { name: 'tasks.create' })).toBeInTheDocument();
  });
});

const weekly = makeEvent({ recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'weekly', interval: 1 }] as never });

function openEditorOn(title = 'Standup') {
  fireEvent.click(screen.getAllByRole('button', { name: new RegExp(title) })[0]);
  const card = screen.getByRole('dialog', { name: title });
  fireEvent.click(within(card).getByRole('button', { name: 'events.edit' }));
}

function toastTitles(): string[] {
  return useToastStore.getState().toasts.map((t) => t.title);
}

/** Presses Undo on "Changes discarded". */
function undoDiscard() {
  const shown = useToastStore.getState().toasts.find((t) => t.title === 'discard.done');
  expect(shown).toBeTruthy();
  act(() => { shown!.action!.onClick(); });
}

describe('CalendarApp recurring event editor', () => {
  beforeEach(() => setUp([weekly]));

  it('says which events a change applies to in the editor, and saves for the one picked', async () => {
    renderApp();
    openEditorOn();
    expect(screen.queryByRole('radiogroup', { name: 'applies_to' })).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('form.title_example'), { target: { value: 'Standup moved' } });
    expect(screen.getByRole('radio', { name: 'short_this_event' })).toBeChecked();
    expect(screen.getByRole('button', { name: 'save_this_event' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'all_events' }));
    fireEvent.click(screen.getByRole('button', { name: 'save_all_events' }));
    // The series itself, at once: nothing asks after Save.
    await waitFor(() => expect(store.updateEvent).toHaveBeenCalledTimes(1));
    expect(store.updateEvent.mock.calls[0][1]).toBe('e1');
    expect(store.updateEvent.mock.calls[0][2]).toEqual({ title: 'Standup moved' });
    await waitFor(() => expect(screen.queryByPlaceholderText('form.title_example')).toBeNull());
    expect(toastTitles()).not.toContain('discard.done');
  });

  it('closes an unchanged editor on Save without writing to the series', async () => {
    renderApp();
    openEditorOn();
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(screen.queryByPlaceholderText('form.title_example')).toBeNull());
    expect(store.updateEvent).not.toHaveBeenCalled();
  });
});

describe('CalendarApp unsaved editor changes', () => {
  it('closes on Escape at once, and Undo opens a new event again with everything typed', async () => {
    renderApp();
    fireEvent.keyDown(document.body, { key: 'n', code: 'KeyN' });
    const title = screen.getByPlaceholderText('form.title_example');
    fireEvent.change(title, { target: { value: 'Lunch' } });
    fireEvent.change(screen.getByLabelText('form.start_date'), { target: { value: '10/20/2026' } });
    fireEvent.blur(screen.getByLabelText('form.start_date'));
    // Typed, and not added as a guest yet.
    fireEvent.change(screen.getByRole('combobox', { name: 'participants.title' }), { target: { value: 'Bo' } });
    fireEvent.keyDown(title, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByPlaceholderText('form.title_example')).toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();

    undoDiscard();
    expect(await screen.findByPlaceholderText('form.title_example')).toHaveValue('Lunch');
    expect(screen.getByLabelText('form.start_date')).toHaveValue('10/20/2026');
    expect(screen.getByRole('combobox', { name: 'participants.title' })).toHaveValue('Bo');
    expect(store.createEvent).not.toHaveBeenCalled();
    // Still unsaved: closing it again says so again.
    useToastStore.setState({ toasts: [] } as never);
    fireEvent.click(screen.getByText('form.cancel'));
    expect(toastTitles()).toContain('discard.done');
  });

  it('puts the changes back over the event they were made on', async () => {
    setUp([weekly]);
    renderApp();
    openEditorOn();
    fireEvent.change(screen.getByPlaceholderText('form.title_example'), { target: { value: 'Standup moved' } });
    fireEvent.click(screen.getByRole('radio', { name: 'all_events' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'close' }).at(-1)!);
    await waitFor(() => expect(screen.queryByPlaceholderText('form.title_example')).toBeNull());
    undoDiscard();
    expect(await screen.findByPlaceholderText('form.title_example')).toHaveValue('Standup moved');
    fireEvent.click(screen.getByRole('button', { name: 'save_all_events' }));
    await waitFor(() => expect(store.updateEvent).toHaveBeenCalledTimes(1));
    expect(store.updateEvent.mock.calls[0][2]).toEqual({ title: 'Standup moved' });
  });

  it('opens the editor on n without typing the n into its title', async () => {
    renderApp();
    const press = new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', bubbles: true, cancelable: true });
    document.body.dispatchEvent(press);
    // A key whose keydown is not cancelled goes on to type its character
    expect(press.defaultPrevented).toBe(true);
    expect(await screen.findByPlaceholderText('form.title_example')).toHaveValue('');
  });

  it('closes an untouched editor without asking', () => {
    renderApp();
    fireEvent.keyDown(document.body, { key: 'n', code: 'KeyN' });
    fireEvent.click(screen.getByText('form.cancel'));
    expect(screen.queryByPlaceholderText('form.title_example')).toBeNull();
    expect(toastTitles()).toEqual([]);
  });

  it('offers the input back when a click on an empty slot closes the editor', async () => {
    renderApp();
    fireEvent.keyDown(document.body, { key: 'n', code: 'KeyN' });
    fireEvent.change(screen.getByPlaceholderText('form.title_example'), { target: { value: 'Lunch' } });
    // A single click on a slot opens the quick editor after the double-click window.
    fireEvent.click(slots()[3]);
    await screen.findByRole('dialog', { name: 'quick_create.aria_label' }, { timeout: 2000 });
    undoDiscard();
    expect(await screen.findByPlaceholderText('form.title_example')).toHaveValue('Lunch');
    expect(screen.queryByRole('dialog', { name: 'quick_create.aria_label' })).toBeNull();
  });

  it('still offers the input after another editor was opened by hand', async () => {
    renderApp();
    fireEvent.keyDown(document.body, { key: 'n', code: 'KeyN' });
    fireEvent.change(screen.getByPlaceholderText('form.title_example'), { target: { value: 'Lunch' } });
    fireEvent.click(screen.getByText('form.cancel'));
    await waitFor(() => expect(toastTitles()).toContain('discard.done'));
    openEditorOn();
    expect(toastTitles()).toContain('discard.done');
    undoDiscard();
    await waitFor(() => expect(screen.getByPlaceholderText('form.title_example')).toHaveValue('Lunch'));
  });

  it('closes a changed task on Cancel, and Undo opens it again', async () => {
    setUp([], 'tasks');
    renderApp();
    fireEvent.keyDown(document.body, { key: 'n', code: 'KeyN' });
    fireEvent.change(screen.getByPlaceholderText('tasks.title_placeholder'), { target: { value: 'Buy milk' } });
    fireEvent.change(screen.getByLabelText('tasks.priority'), { target: { value: 'high' } });
    fireEvent.click(screen.getByRole('button', { name: 'tasks.cancel' }));
    await waitFor(() => expect(screen.queryByPlaceholderText('tasks.title_placeholder')).toBeNull());
    undoDiscard();
    expect(await screen.findByPlaceholderText('tasks.title_placeholder')).toHaveValue('Buy milk');
    expect(screen.getByLabelText('tasks.priority')).toHaveValue('high');
  });

  it('keeps the input when the page is left, and Undo goes back to the calendar with it', async () => {
    const went: string[] = [];
    const stop = onPageNavigation((href) => { went.push(href); });
    try {
      const { unmount } = renderApp();
      fireEvent.keyDown(document.body, { key: 'n', code: 'KeyN' });
      fireEvent.change(screen.getByPlaceholderText('form.title_example'), { target: { value: 'Lunch' } });
      unmount();
      undoDiscard();
      expect(went).toEqual(['/calendar']);
      renderApp();
      expect(await screen.findByPlaceholderText('form.title_example')).toHaveValue('Lunch');
    } finally {
      stop();
    }
  });
});

describe('CalendarApp browser Back with an editor open (R5)', () => {
  const backEntry = () => (window.history.state as Record<string, unknown> | null)?.__closeOnBack;
  // Earlier tests leave history behind: wait for this editor's own entry.
  const openEditorEntry = async () => {
    const before = backEntry();
    fireEvent.keyDown(document.body, { key: 'n', code: 'KeyN' });
    await waitFor(() => expect(backEntry()).toBeTruthy());
    await waitFor(() => expect(backEntry()).not.toBe(before));
  };

  it('closes an untouched editor instead of leaving the calendar', async () => {
    renderApp();
    await openEditorEntry();
    window.history.back();
    await waitFor(() => expect(screen.queryByPlaceholderText('form.title_example')).toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(backEntry()).toBeUndefined();
  });

  it('closes an editor with changes too, with an Undo', async () => {
    renderApp();
    await openEditorEntry();
    fireEvent.change(screen.getByPlaceholderText('form.title_example'), { target: { value: 'Lunch' } });
    window.history.back();
    await waitFor(() => expect(screen.queryByPlaceholderText('form.title_example')).toBeNull());
    expect(backEntry()).toBeUndefined();
    undoDiscard();
    expect(await screen.findByPlaceholderText('form.title_example')).toHaveValue('Lunch');
  });

  it('takes its history entry back off when the editor closes another way', async () => {
    renderApp();
    await openEditorEntry();
    fireEvent.click(screen.getByText('form.cancel'));
    await waitFor(() => expect(backEntry()).toBeUndefined());
  });
});

describe('CalendarApp event search (CAL-16)', () => {
  it('focuses the search on / and shows matching events in place of the grid', async () => {
    setUp([makeEvent(), makeEvent({ id: 'e2', uid: 'u2', title: 'Dentist', start: '2026-10-13T08:00:00' })]);
    renderApp();
    fireEvent.keyDown(document.body, { key: '/', code: 'Slash' });
    const box = screen.getByRole('searchbox', { name: 'search.title' });
    expect(document.activeElement).toBe(box);

    fireEvent.change(box, { target: { value: 'dent' } });
    const results = await screen.findByTestId('calendar-search-results');
    expect(within(results).getByText('Dentist')).toBeInTheDocument();
    expect(within(results).queryByText('Standup')).toBeNull();
    // The view's grid gives way (the mini calendar's grid stays).
    expect(screen.queryByRole('grid', { name: 'views.week' })).toBeNull();

    // A result opens like an event in the grid
    fireEvent.click(within(results).getByText('Dentist'));
    expect(await screen.findByRole('dialog', { name: 'Dentist' })).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'Escape' });

    // Escape in the box goes back to the grid
    fireEvent.keyDown(box, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('calendar-search-results')).toBeNull());
    expect(screen.getByRole('grid', { name: 'views.week' })).toBeInTheDocument();
  });

  it('offers Clear search when nothing matches, back to the calendar with the cursor in the box', async () => {
    renderApp();
    const box = screen.getByRole('searchbox', { name: 'search.title' });
    fireEvent.change(box, { target: { value: 'zzz' } });
    await screen.findByText('search.no_results', {}, { timeout: 3000 });
    const results = screen.getByTestId('calendar-search-results');
    fireEvent.click(within(results).getByRole('button', { name: 'search.clear' }));
    expect(box).toHaveValue('');
    expect(document.activeElement).toBe(box);
    await waitFor(() => expect(screen.queryByTestId('calendar-search-results')).toBeNull());
  });

  it('is in the command palette', () => {
    render(<><CalendarApp /><PaletteGroups /></>);
    const items = screen.getByTestId('palette').textContent ?? '';
    expect(items).toContain('calendar: search.title');
  });
});

describe('CalendarApp deleting', () => {
  const answer = async (name: string) => {
    const question = await screen.findByTestId('delete-question');
    fireEvent.click(within(question).getByRole('button', { name }));
  };
  const cardOf = (title: string) => screen.getByRole('dialog', { name: title });

  it('opens the card with the question from the right-click menu, then deletes and says so', async () => {
    renderApp();
    fireEvent.contextMenu(screen.getAllByRole('button', { name: /Standup/ })[0], { clientX: 50, clientY: 50 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'events.delete' }));
    const question = await within(cardOf('Standup')).findByTestId('delete-question');
    expect(question).toHaveTextContent('cannot_undo');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(store.deleteEvent).not.toHaveBeenCalled();
    await answer('events.delete');
    await waitFor(() => expect(store.deleteEvent).toHaveBeenCalledWith(client, 'e1', undefined));
    await waitFor(() => expect(toastTitles()).toContain('notifications.event_deleted'));
  });

  it('asks in the card, and Escape closes only the question, wherever the focus is', async () => {
    renderApp();
    fireEvent.click(screen.getAllByRole('button', { name: /Standup/ })[0]);
    fireEvent.click(within(cardOf('Standup')).getByRole('button', { name: 'events.delete' }));
    await screen.findByTestId('delete-question');
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByTestId('delete-question')).toBeNull();
    expect(cardOf('Standup')).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Standup' })).toBeNull();
    expect(store.deleteEvent).not.toHaveBeenCalled();
    // A question that was open when its card closed doesn't come back with the card.
    fireEvent.click(screen.getAllByRole('button', { name: /Standup/ })[0]);
    fireEvent.click(within(cardOf('Standup')).getByRole('button', { name: 'events.delete' }));
    await screen.findByTestId('delete-question');
    fireEvent.click(within(cardOf('Standup')).getByRole('button', { name: 'close' }));
    fireEvent.click(screen.getAllByRole('button', { name: /Standup/ })[0]);
    expect(within(cardOf('Standup')).queryByTestId('delete-question')).toBeNull();
  });

  it('asks a series how much of it goes, and one click deletes that', async () => {
    setUp([weekly]);
    renderApp();
    fireEvent.click(screen.getAllByRole('button', { name: /Standup/ })[0]);
    fireEvent.click(within(cardOf('Standup')).getByRole('button', { name: 'events.delete' }));
    expect(await screen.findByTestId('delete-question')).toHaveTextContent('event_repeats');
    await answer('recurrence_scope.delete_all_events');
    await waitFor(() => expect(store.deleteEvent).toHaveBeenCalledWith(client, 'e1', undefined));
  });

  it('counts the other participants who get a cancellation, for the organizer only', () => {
    const person = (address: string, roles: Record<string, boolean>) => ({ '@type': 'Participant', email: address, calendarAddress: `mailto:${address}`, roles, participationStatus: 'accepted' });
    const meeting = makeEvent({
      start: '2099-10-12T10:00:00',
      organizerCalendarAddress: 'mailto:me@example.com',
      participants: { o: person('me@example.com', { owner: true, attendee: true }), a: person('ann@example.org', { attendee: true }), b: person('bob@example.org', { attendee: true }) } as never,
    });
    expect(cancellationsSent(meeting, ['me@example.com'], true)).toBe(2);
    expect(cancellationsSent({ ...meeting, isOrigin: false }, ['ann@example.org'], true)).toBe(0);
    // Nobody is written to about a meeting that is over.
    expect(cancellationsSent({ ...meeting, start: '2020-10-12T10:00:00' }, ['me@example.com'], true)).toBe(0);
  });

  describe('a meeting whose people can\'t be told', () => {
    const denied = (offer: boolean) => store.deleteEvent.mockImplementation(async (_c: unknown, _id: string, send?: boolean) => {
      if (send !== false) throw new SchedulingDeniedError("the mail server can't be reached", offer);
      return true;
    });
    const askToDelete = async () => {
      const person = (address: string, roles: Record<string, boolean>) => ({ '@type': 'Participant', email: address, calendarAddress: `mailto:${address}`, roles, participationStatus: 'accepted' });
      setUp([makeEvent({ organizerCalendarAddress: 'mailto:me@example.com', participants: { o: person('me@example.com', { owner: true }), b: person('bob@example.org', { attendee: true }) } as never })]);
      return async () => {
        renderApp();
        fireEvent.click(screen.getAllByRole('button', { name: /Standup/ })[0]);
        fireEvent.click(within(cardOf('Standup')).getByRole('button', { name: 'events.delete' }));
        await answer('events.delete');
      };
    };

    it('can be deleted without telling them, once the reason was shown', async () => {
      const run = await askToDelete();
      denied(true);
      await run();
      const ask = await screen.findByRole('alertdialog', { name: 'notifications.telling_denied_title' });
      expect(toastTitles()).not.toContain('notifications.event_deleted');
      fireEvent.click(within(ask).getByRole('button', { name: 'notifications.delete_without_telling' }));
      await waitFor(() => expect(store.deleteEvent).toHaveBeenLastCalledWith(client, 'e1', false));
      await waitFor(() => expect(toastTitles()).toContain('notifications.event_deleted'));
    });

    it('offers the same for a whole series', async () => {
      const person = (address: string, roles: Record<string, boolean>) => ({ '@type': 'Participant', email: address, calendarAddress: `mailto:${address}`, roles, participationStatus: 'accepted' });
      setUp([{ ...weekly, organizerCalendarAddress: 'mailto:me@example.com', participants: { o: person('me@example.com', { owner: true }), b: person('bob@example.org', { attendee: true }) } } as never]);
      denied(true);
      renderApp();
      fireEvent.click(screen.getAllByRole('button', { name: /Standup/ })[0]);
      fireEvent.click(within(cardOf('Standup')).getByRole('button', { name: 'events.delete' }));
      await answer('recurrence_scope.delete_all_events');
      fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'notifications.telling_denied_title' }))
        .getByRole('button', { name: 'notifications.delete_without_telling' }));
      await waitFor(() => expect(store.deleteEvent).toHaveBeenLastCalledWith(client, 'e1', false));
      expect(store.deleteEvent.mock.calls.map((call: unknown[]) => call[2])).toEqual([true, false]);
    });

    it('stays when the user says no', async () => {
      const run = await askToDelete();
      denied(true);
      await run();
      const ask = await screen.findByRole('alertdialog', { name: 'notifications.telling_denied_title' });
      fireEvent.click(within(ask).getByRole('button', { name: 'cancel' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(store.deleteEvent).toHaveBeenCalledTimes(1);
      expect(toastTitles()).not.toContain('notifications.event_deleted');
    });

    it('only gives the reason on a server that doesn\'t offer it', async () => {
      const run = await askToDelete();
      denied(false);
      await run();
      await waitFor(() => expect(toastTitles()).toContain("notifications.event_delete_error. The mail server can't be reached."));
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
  });

  it('asks in the row of a task in the list, for Del and the menu', async () => {
    setUp([], 'tasks');
    const task = { id: 't1', '@type': 'Task', title: 'Buy milk', calendarIds: { cal: true }, progress: 'needs-action', priority: 0, due: null, showWithoutTime: true } as never;
    useTaskStore.setState({ tasks: [task] } as never);
    client.getCalendarTasks.mockResolvedValue([task]);
    const deleteCalendarTask = vi.fn().mockResolvedValue(undefined);
    Object.assign(client, { deleteCalendarTask });
    renderApp();
    fireEvent.keyDown((await screen.findByText('Buy milk')).closest('button')!, { key: 'Delete' });
    const question = await screen.findByTestId('delete-question');
    expect(question).toHaveTextContent('delete_dialog.task_message');
    fireEvent.click(within(question).getByRole('button', { name: 'cancel' }));
    expect(screen.queryByTestId('delete-question')).toBeNull();
    expect(deleteCalendarTask).not.toHaveBeenCalled();

    fireEvent.contextMenu(screen.getByText('Buy milk').closest('[data-task-id]')!, { clientX: 5, clientY: 5 });
    fireEvent.click(await screen.findByTestId('task-menu-delete'));
    await answer('tasks.delete');
    await waitFor(() => expect(deleteCalendarTask).toHaveBeenCalledWith('t1'));
    await waitFor(() => expect(toastTitles()).toContain('notifications.task_deleted'));
  });

  it('asks in the task editor before it deletes the task', async () => {
    setUp([], 'tasks');
    const task = { id: 't1', '@type': 'Task', title: 'Buy milk', calendarIds: { cal: true }, progress: 'needs-action', priority: 0, due: null, showWithoutTime: true } as never;
    useTaskStore.setState({ tasks: [task] } as never);
    client.getCalendarTasks.mockResolvedValue([task]);
    const deleteCalendarTask = vi.fn().mockResolvedValue(undefined);
    Object.assign(client, { deleteCalendarTask });
    renderApp();
    fireEvent.click(await screen.findByText('Buy milk'));
    fireEvent.click(screen.getByRole('button', { name: 'tasks.delete' }));
    expect(within(screen.getByRole('dialog', { name: 'tasks.edit' })).getByTestId('delete-question')).toBeInTheDocument();
    expect(deleteCalendarTask).not.toHaveBeenCalled();
    await answer('tasks.delete');
    await waitFor(() => expect(deleteCalendarTask).toHaveBeenCalledWith('t1'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'tasks.edit' })).toBeNull());
  });
});

describe('CalendarApp read-only events', () => {
  const readOnlyCalendar = {
    ...calendars[0], id: 'ro', name: 'Holidays', isDefault: false,
    myRights: { ...RIGHTS, mayWriteAll: false, mayWriteOwn: false, mayDelete: false, mayRSVP: false },
  } as unknown as Calendar;
  const holiday = makeEvent({ id: 'h1', title: 'Holiday', calendarIds: { ro: true } });

  beforeEach(() => {
    setUp([holiday]);
    useCalendarStore.setState({ calendars: [...calendars, readOnlyCalendar], selectedCalendarIds: ['cal', 'ro'] } as never);
  });

  it('offers no Edit or Delete in the right-click menu', async () => {
    renderApp();
    fireEvent.contextMenu(screen.getAllByRole('button', { name: /Holiday/ })[0], { clientX: 50, clientY: 50 });
    expect(await screen.findByRole('menuitem', { name: 'events.duplicate' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'events.edit' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'events.delete' })).toBeNull();
  });

  it('can be neither dragged nor resized', () => {
    const { container } = renderApp();
    const card = screen.getAllByRole('button', { name: /Holiday/ })[0];
    expect(card).not.toHaveAttribute('draggable', 'true');
    expect(container.querySelectorAll('[data-resize-handle]')).toHaveLength(0);
  });

  it('keeps an editable event draggable', () => {
    setUp([makeEvent()]);
    renderApp();
    expect(screen.getAllByRole('button', { name: /Standup/ })[0]).toHaveAttribute('draggable', 'true');
  });
});

function dropOnMonthDay(day: RegExp, event: CalendarEvent) {
  const cell = monthCell(day);
  if (!cell) throw new Error(`no cell ${day}`);
  const json = JSON.stringify({ type: 'calendar-event', eventId: event.id, originalStart: event.start, duration: event.duration });
  fireEvent.drop(cell, { dataTransfer: draggedData({ 'application/x-calendar-event': json }) });
}

describe('CalendarApp dragging', () => {
  it('asks which occurrences a drag of a series moves', async () => {
    setUp([weekly], 'month');
    renderApp();
    dropOnMonthDay(/October 14, 2026/, weekly);
    const scope = await screen.findByRole('dialog', { name: 'edit_title' });
    expect(store.updateEvent).not.toHaveBeenCalled();
    fireEvent.click(within(scope).getByRole('button', { name: 'cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'edit_title' })).toBeNull());
    expect(store.updateEvent).not.toHaveBeenCalled();
  });

  it('moves one event at once and can move it back', async () => {
    setUp([makeEvent()], 'month');
    renderApp();
    dropOnMonthDay(/October 14, 2026/, makeEvent());
    await waitFor(() => expect(store.updateEvent).toHaveBeenCalledTimes(1));
    expect(store.updateEvent.mock.calls[0][2]).toMatchObject({ start: '2026-10-14T10:00:00' });
    const moved = await waitFor(() => {
      const found = useToastStore.getState().toasts.find((t) => t.title === 'notifications.event_moved');
      expect(found).toBeTruthy();
      return found!;
    });
    // The toast keeps clear of the event it is about (pim-p3-17).
    await waitFor(() => expect(document.querySelector(`[data-event-id="${makeEvent().id}"]`)).toHaveAttribute('data-toast-avoid', 'bottom'));
    moved.action!.onClick();
    await waitFor(() => expect(store.updateEvent).toHaveBeenCalledTimes(2));
    expect(store.updateEvent.mock.calls[1][2]).toMatchObject({ start: '2026-10-12T10:00:00', duration: 'PT1H' });
  });

  // #1752: a drag of a meeting either goes out to its attendees or moves
  // only the user's copy; both are asked first.
  const person = (address: string, roles: Record<string, boolean>) => ({
    '@type': 'Participant', email: address, calendarAddress: `mailto:${address}`, roles, participationStatus: 'accepted',
  });
  const meeting = (organizer: string, own: boolean) => makeEvent({
    organizerCalendarAddress: `mailto:${organizer}`,
    isOrigin: own,
    participants: {
      o: person(organizer, { owner: true }),
      a: person('bob@example.org', { attendee: true }),
    } as never,
  });

  it('asks the organizer before the move goes out to the attendees', async () => {
    const event = meeting('me@example.com', true);
    setUp([event], 'month');
    renderApp();

    dropOnMonthDay(/October 14, 2026/, event);
    const ask = await screen.findByRole('alertdialog', { name: 'move_confirm_organizer_title' });
    expect(within(ask).getByText('move_confirm_organizer_message')).toBeInTheDocument();
    fireEvent.click(within(ask).getByRole('button', { name: 'cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog', { name: 'move_confirm_organizer_title' })).toBeNull());
    expect(store.updateEvent).not.toHaveBeenCalled();

    dropOnMonthDay(/October 14, 2026/, event);
    fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'move_confirm_organizer_title' }))
      .getByRole('button', { name: 'move_confirm_organizer_confirm' }));
    await waitFor(() => expect(store.updateEvent).toHaveBeenCalledTimes(1));
    expect(store.updateEvent.mock.calls[0][2]).toMatchObject({ start: '2026-10-14T10:00:00' });
    expect(store.updateEvent.mock.calls[0][3]).toBe(true);
    expect(store.updateEvent.mock.calls[0][2].participants.a.participationStatus).toBe('needs-action');

    // Undo puts the answers back with the time.
    const moved = await waitFor(() => {
      const found = useToastStore.getState().toasts.find((t) => t.title === 'notifications.event_moved');
      expect(found).toBeTruthy();
      return found!;
    });
    moved.action!.onClick();
    await waitFor(() => expect(store.updateEvent).toHaveBeenCalledTimes(2));
    expect(store.updateEvent.mock.calls[1][2]).toMatchObject({ start: '2026-10-12T10:00:00', participants: event.participants });
  });

  it('moves it without telling them when they can\'t be told and the user wants it all the same', async () => {
    const event = meeting('me@example.com', true);
    setUp([event], 'month');
    store.updateEvent.mockImplementation(async (_c: unknown, _id: string, _u: unknown, send?: boolean) => {
      if (send) throw new SchedulingDeniedError("the mail server can't be reached", true);
      return true;
    });
    renderApp();
    dropOnMonthDay(/October 14, 2026/, event);
    fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'move_confirm_organizer_title' }))
      .getByRole('button', { name: 'move_confirm_organizer_confirm' }));
    fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'notifications.telling_denied_title' }))
      .getByRole('button', { name: 'notifications.save_without_telling' }));
    const moved = await waitFor(() => {
      const found = useToastStore.getState().toasts.find((t) => t.title === 'notifications.event_moved');
      expect(found).toBeTruthy();
      return found!;
    });
    // They never heard of the move, so nobody hears that it was taken back.
    moved.action!.onClick();
    await waitFor(() => expect(store.updateEvent).toHaveBeenCalledTimes(3));
    expect(store.updateEvent.mock.calls.map((call) => call[3])).toEqual([true, false, false]);
  });

  it('tells an attendee that only their copy moves', async () => {
    const event = meeting('boss@example.org', false);
    setUp([event], 'month');
    renderApp();

    dropOnMonthDay(/October 14, 2026/, event);
    const ask = await screen.findByRole('alertdialog', { name: 'move_confirm_attendee_title' });
    expect(within(ask).getByText('move_confirm_attendee_message')).toBeInTheDocument();
    fireEvent.click(within(ask).getByRole('button', { name: 'move_confirm_attendee_confirm' }));
    await waitFor(() => expect(store.updateEvent).toHaveBeenCalledTimes(1));
    expect(store.updateEvent.mock.calls[0][3]).toBeUndefined();
  });

  it('says it in the scope question of a series, not in a second dialog', async () => {
    const series = { ...meeting('me@example.com', true), recurrenceRules: weekly.recurrenceRules } as CalendarEvent;
    setUp([series], 'month');
    renderApp();

    dropOnMonthDay(/October 14, 2026/, series);
    const scope = await screen.findByRole('dialog', { name: 'edit_title' });
    expect(within(scope).getByText('move_confirm_organizer_message')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog', { name: 'move_confirm_organizer_title' })).toBeNull();
  });
});

describe('CalendarApp task feedback', () => {
  const task = { id: 't1', '@type': 'Task', title: 'Buy milk', calendarIds: { cal: true }, progress: 'needs-action', priority: 0, due: null, showWithoutTime: true } as never;

  it('says when a task couldn\'t be saved and keeps the form open', async () => {
    setUp([], 'tasks');
    Object.assign(client, { createCalendarTask: vi.fn().mockRejectedValue(new Error('boom')) });
    renderApp();
    fireEvent.keyDown(document.body, { key: 'n', code: 'KeyN' });
    fireEvent.change(screen.getByPlaceholderText('tasks.title_placeholder'), { target: { value: 'Buy milk' } });
    fireEvent.click(screen.getByRole('button', { name: 'tasks.save' }));
    await waitFor(() => expect(toastTitles()).toContain('notifications.task_save_error'));
    expect(screen.getByPlaceholderText('tasks.title_placeholder')).toHaveValue('Buy milk');
  });

  it('says when ticking a task off failed', async () => {
    setUp([], 'tasks');
    useTaskStore.setState({ tasks: [task] } as never);
    client.getCalendarTasks.mockResolvedValue([task]);
    Object.assign(client, { updateCalendarTask: vi.fn().mockRejectedValue(new Error('boom')) });
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'tasks.mark_complete' }));
    await waitFor(() => expect(toastTitles()).toContain('notifications.task_update_error'));
  });

  it('adds a quick task to a calendar it may write to', async () => {
    setUp([], 'tasks');
    const readOnly = { ...calendars[0], id: 'ro', isDefault: false, myRights: { ...RIGHTS, mayWriteAll: false, mayWriteOwn: false } };
    useCalendarStore.setState({ calendars: [readOnly, { ...calendars[0], isDefault: false }], selectedCalendarIds: ['ro', 'cal'] } as never);
    const createCalendarTask = vi.fn().mockImplementation(async (data: object) => ({ ...data, id: 't9' }));
    Object.assign(client, { createCalendarTask });
    renderApp();
    const input = await screen.findByPlaceholderText('tasks.quick_add_placeholder');
    fireEvent.change(input, { target: { value: 'Call Bob' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(createCalendarTask).toHaveBeenCalled());
    expect(createCalendarTask.mock.calls[0][0]).toMatchObject({ title: 'Call Bob', calendarIds: { cal: true } });
    await waitFor(() => expect(toastTitles()).toContain('notifications.task_created'));
  });

  it('shows completed tasks under All', async () => {
    setUp([], 'tasks');
    const done = { ...(task as object), id: 't2', title: 'Pay rent', progress: 'completed' } as never;
    useTaskStore.setState({ tasks: [task, done], filter: 'all', showCompleted: false } as never);
    client.getCalendarTasks.mockResolvedValue([task, done]);
    renderApp();
    expect(await screen.findByText('Pay rent')).toBeInTheDocument();
    expect(screen.queryByText('tasks.show_completed')).toBeNull();
  });
});

describe('CalendarApp quick editor', () => {
  // Usability report 2026-11-04: Save stayed off until a title was typed.
  // Google Calendar saves it without one and shows "(No title)" (pim-p3-12:
  // an empty title, not the words, goes to the server).
  it('saves an event without a title, shown as "(No title)"', async () => {
    renderApp();
    fireEvent.click(slots()[3]);
    const quick = await screen.findByRole('dialog', { name: 'quick_create.aria_label' }, { timeout: 2000 });
    const save = within(quick).getByRole('button', { name: 'form.save' });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(store.createEvent).toHaveBeenCalledTimes(1));
    expect(store.createEvent.mock.calls[0][1]).toMatchObject({ title: '', showWithoutTime: false });
    // A timed event blocks its time (#1684).
    expect(store.createEvent.mock.calls[0][1].freeBusyStatus).toBe('busy');
  });
});

describe('CalendarApp inviting', () => {
  it.each([
    ['says that the invitations were sent', [], 'notifications.invitation_sent'],
    ['doesn\'t say so when somebody wasn\'t told', [{ code: 'over', description: 'the meeting is over' }], 'notifications.event_created'],
  ])('%s', async (_what, reasons, title) => {
    store.createEvent.mockImplementation(async (_c: unknown, data: Partial<CalendarEvent>) => {
      noteNotTold({ created: { a: { id: 'new' } }, notTold: { a: reasons } });
      return { ...makeEvent(), ...data, id: 'new' };
    });
    renderApp();
    fireEvent.keyDown(document.body, { key: 'n', code: 'KeyN' });
    const editor = await screen.findByRole('dialog', { name: 'events.create' });
    const who = within(editor).getByPlaceholderText('email_placeholder');
    fireEvent.change(who, { target: { value: 'bob@example.org' } });
    fireEvent.keyDown(who, { key: 'Enter' });
    fireEvent.click(within(editor).getByRole('button', { name: /form.save|send/ }));
    await waitFor(() => expect(store.createEvent).toHaveBeenCalledTimes(1));
    expect(store.createEvent.mock.calls[0][2]).toBe(true);
    await waitFor(() => expect(toastTitles()).toContain(title));
    expect(toastTitles().filter((shown) => shown?.startsWith('notifications.'))).toEqual([title]);
  });
});

describe('CalendarApp creating in the month view', () => {
  it('opens the quick editor for an all-day event on a single click', async () => {
    setUp([], 'month');
    renderApp();
    const day = monthCell(/October 15, 2026/)!;
    fireEvent.click(day);
    const quick = await screen.findByRole('dialog', { name: 'quick_create.aria_label' });
    expect(within(quick).getByText('events.all_day')).toBeInTheDocument();
    fireEvent.change(within(quick).getByLabelText('form.title'), { target: { value: 'Holiday' } });
    fireEvent.click(within(quick).getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(store.createEvent).toHaveBeenCalledTimes(1));
    expect(store.createEvent.mock.calls[0][1]).toMatchObject({
      title: 'Holiday', start: '2026-10-15T00:00:00', duration: 'P1D', showWithoutTime: true,
    });
    // An all-day event starts as free, as in the full editor (#1684).
    expect(store.createEvent.mock.calls[0][1].freeBusyStatus).toBe('free');
  });

  // Usability report 2026-11-04: a drag over the month's days did nothing.
  it('opens the quick editor for the days a drag picked and saves them as one all-day event', async () => {
    setUp([], 'month');
    renderApp();
    // Thursday 15 to Tuesday 20 October, across two week rows.
    const thursday = monthCell(/October 15, 2026/)!;
    const tuesday = monthCell(/October 20, 2026/)!;
    thursday.closest('[data-week]')!.getBoundingClientRect = () => ({ top: 0, bottom: 100, left: 0, right: 700 }) as DOMRect;
    tuesday.closest('[data-week]')!.getBoundingClientRect = () => ({ top: 100, bottom: 200, left: 0, right: 700 }) as DOMRect;
    thursday.getBoundingClientRect = () => ({ top: 0, bottom: 100, left: 300, right: 400 }) as DOMRect;
    tuesday.getBoundingClientRect = () => ({ top: 100, bottom: 200, left: 100, right: 200 }) as DOMRect;
    const mouse = { pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0 };
    fireEvent.pointerDown(thursday, { ...mouse, clientX: 350, clientY: 80 });
    fireEvent.pointerMove(thursday, { ...mouse, clientX: 150, clientY: 180 });
    fireEvent.pointerUp(thursday, { ...mouse, clientX: 150, clientY: 180 });

    const quick = await screen.findByRole('dialog', { name: 'quick_create.aria_label' });
    expect(within(quick).getByText('events.all_day')).toBeInTheDocument();
    expect(within(quick).getByText(/Oct 15 2026.* – .*Oct 20 2026/)).toBeInTheDocument();
    // No title needed: it saves without one.
    const save = within(quick).getByRole('button', { name: 'form.save' });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(store.createEvent).toHaveBeenCalledTimes(1));
    expect(store.createEvent.mock.calls[0][1]).toMatchObject({
      title: '', start: '2026-10-15T00:00:00', duration: 'P6D', showWithoutTime: true, calendarIds: { cal: true },
    });
  });

  it('opens the full editor on the same days from "More options"', async () => {
    setUp([], 'month');
    renderApp();
    const thursday = monthCell(/October 15, 2026/)!;
    const friday = monthCell(/October 16, 2026/)!;
    thursday.closest('[data-week]')!.getBoundingClientRect = () => ({ top: 0, bottom: 100, left: 0, right: 700 }) as DOMRect;
    thursday.getBoundingClientRect = () => ({ top: 0, bottom: 100, left: 300, right: 400 }) as DOMRect;
    friday.getBoundingClientRect = () => ({ top: 0, bottom: 100, left: 400, right: 500 }) as DOMRect;
    const mouse = { pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0 };
    fireEvent.pointerDown(thursday, { ...mouse, clientX: 350, clientY: 80 });
    fireEvent.pointerMove(thursday, { ...mouse, clientX: 450, clientY: 80 });
    fireEvent.pointerUp(thursday, { ...mouse, clientX: 450, clientY: 80 });
    const quick = await screen.findByRole('dialog', { name: 'quick_create.aria_label' });
    fireEvent.click(within(quick).getByRole('button', { name: 'quick_create.more_options' }));
    const editor = within(await screen.findByRole('dialog', { name: 'events.create' }));
    expect(editor.getByLabelText('form.start_date')).toHaveValue('10/15/2026');
    expect(editor.getByLabelText('form.end_date')).toHaveValue('10/16/2026');
  });

  it('offers no new event in the month view without a calendar that can take one', () => {
    setUp([], 'month');
    useCalendarStore.setState({
      calendars: [{ ...calendars[0], myRights: { ...RIGHTS, mayWriteAll: false, mayWriteOwn: false } }],
    } as never);
    renderApp();
    const day = monthCell(/October 15, 2026/)!;
    fireEvent.click(day);
    fireEvent.keyDown(day.querySelector('[data-day-button]')!, { key: 'ArrowRight', shiftKey: true });
    expect(screen.queryByRole('dialog', { name: 'quick_create.aria_label' })).toBeNull();
    expect(day.closest('[role="grid"]')!.getAttribute('aria-multiselectable')).toBeNull();
  });

  // The synced view is the one the user picks; a look at one day from the
  // phone's month view must not move the other devices to Day (#1953).
  it('opens the day on a phone tap instead, without taking it as a view picked', () => {
    media.mobile = true;
    media.desktop = false;
    phoneLeftOn('month');
    setUp([], 'month');
    const before = readLocalSettingStamps().calendarView;
    renderApp();
    fireEvent.click(monthCell(/October 15, 2026/)!);
    expect(screen.queryByRole('dialog', { name: 'quick_create.aria_label' })).toBeNull();
    expect(useCalendarStore.getState().viewMode).toBe('day');
    expect(readLocalSettingStamps().calendarView).toBe(before);
  });
});

describe('CalendarApp on a phone', () => {
  it('asks in the event view which occurrences an answer is for', async () => {
    media.mobile = true;
    media.desktop = false;
    phoneLeftOn('week');
    const me = { '@type': 'Participant', email: 'me@example.com', calendarAddress: 'mailto:me@example.com', roles: { attendee: true }, participationStatus: 'needs-action' };
    const boss = { '@type': 'Participant', email: 'boss@example.org', calendarAddress: 'mailto:boss@example.org', roles: { owner: true }, participationStatus: 'accepted' };
    setUp([makeEvent({
      recurrenceRules: weekly.recurrenceRules, recurrenceId: '2026-10-12T10:00:00', isOrigin: false,
      organizerCalendarAddress: 'mailto:boss@example.org', participants: { boss, me } as never,
    })]);
    useCalendarStore.setState({ participantIdentities: [{ id: 'i', calendarAddress: 'mailto:me@example.com', isDefault: true }] } as never);
    store.rsvpEvent.mockResolvedValue(true);
    renderApp();
    fireEvent.click(screen.getAllByRole('button', { name: /Standup/ })[0]);
    const view = await screen.findByRole('dialog', { name: 'Standup' });
    fireEvent.click(within(view).getByRole('button', { name: 'participants.accept' }));
    const question = await within(view).findByTestId('answer-scope-question');
    expect(store.rsvpEvent).not.toHaveBeenCalled();
    fireEvent.click(within(question).getByRole('button', { name: 'this_event' }));
    await waitFor(() => expect(store.rsvpEvent).toHaveBeenCalledTimes(1));
    expect(store.rsvpEvent.mock.calls[0]).toEqual([client, 'e1', 'me', 'accepted', undefined, 'occurrence', undefined]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Standup' })).toBeNull());
    useCalendarStore.setState({ participantIdentities: [] } as never);
  });

  it('opens on the week strip and the list, whatever view the desktop keeps', async () => {
    media.mobile = true;
    media.desktop = false;
    setUp([makeEvent()], 'month');
    const before = readLocalSettingStamps().calendarView;
    renderApp();
    expect(useCalendarStore.getState().viewMode).toBe('agenda');
    expect(await screen.findByTestId('phone-week-strip')).toBeInTheDocument();
    // A look, not a pick: the desktop's view and the synced choice stay.
    expect(readLocalSettingStamps().calendarView).toBe(before);
  });

  it('keeps a view picked in the title menu for this phone only', async () => {
    media.mobile = true;
    media.desktop = false;
    setUp([], 'week');
    const before = readLocalSettingStamps().calendarView;
    renderApp();
    fireEvent.click(screen.getByTestId('calendar-title-menu'));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'views.month' }));
    expect(useCalendarStore.getState().viewMode).toBe('month');
    expect(localStorage.getItem(PHONE_VIEW_KEY)).toBe('month');
    expect(readLocalSettingStamps().calendarView).toBe(before);
  });

  it('pages the agenda by the week of its strip', () => {
    media.mobile = true;
    media.desktop = false;
    setUp([makeEvent()], 'agenda');
    renderApp();
    const start = useCalendarStore.getState().selectedDate;
    fireEvent.keyDown(document.body, { key: 'ArrowRight', code: 'ArrowRight' });
    const moved = useCalendarStore.getState().selectedDate;
    expect(Math.round((moved.getTime() - start.getTime()) / 86_400_000)).toBe(7);
  });
});

describe('CalendarApp on touch screens', () => {
  it("has Import, Subscribe and Refresh in the phone header's ⋮", async () => {
    media.mobile = true;
    media.desktop = false;
    renderApp();
    // The shell's phone ⋮, labelled by its own namespace (top_bar.more).
    // Error toasts of earlier tests add an unread count to its name.
    fireEvent.click(screen.getByRole('button', { name: /^more/ }));
    expect(await screen.findByRole('menuitem', { name: 'toolbar.import' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'toolbar.subscribe' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'refresh' })).toBeInTheDocument();
  });

  it('offers the event menu from a ⋮ in the phone event view', async () => {
    media.mobile = true;
    media.desktop = false;
    setUp([makeEvent()], 'day');
    renderApp();
    fireEvent.click(screen.getAllByRole('button', { name: /Standup/ })[0]);
    const view = await screen.findByRole('dialog', { name: 'Standup' });
    fireEvent.click(within(view).getByRole('button', { name: 'toolbar.more' }));
    fireEvent.click(await screen.findByTestId('ctx-more'));
    expect(await screen.findByRole('menuitem', { name: 'events.export_ics' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'events.copy_title' })).toBeInTheDocument();
  });

  it('opens the event menu on a long press', async () => {
    renderApp();
    const card = screen.getAllByRole('button', { name: /Standup/ })[0];
    fireEvent.touchStart(card, { touches: [{ clientX: 40, clientY: 40 }] });
    expect(await screen.findByRole('menuitem', { name: 'events.duplicate' }, { timeout: 2000 })).toBeInTheDocument();
    fireEvent.touchEnd(card);
  });
});

describe('CalendarApp event menu', () => {
  it('opens the form from Edit event, not the summary', async () => {
    renderApp();
    fireEvent.contextMenu(screen.getAllByRole('button', { name: /Standup/ })[0], { clientX: 50, clientY: 50 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'events.edit' }));
    expect(await screen.findByPlaceholderText('form.title_example')).toHaveValue('Standup');
  });

  it('keeps the event info popup open when copying title from the three-dot menu', async () => {
    renderApp();
    const card = screen.getAllByRole('button', { name: /Standup/ })[0];
    fireEvent.click(card);
    const popup = await screen.findByRole('dialog', { name: 'Standup' });
    const moreButton = within(popup).getByRole('button', { name: 'toolbar.more' });
    fireEvent.click(moreButton);

    fireEvent.click(await screen.findByTestId('ctx-more'));
    const copyTitle = await screen.findByRole('menuitem', { name: 'events.copy_title' });
    fireEvent.click(copyTitle);

    expect(screen.queryByRole('menuitem', { name: 'events.copy_title' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Standup' })).toBeInTheDocument();
  });
});

describe('CalendarApp from the keyboard', () => {
  it('gives the month grid one tab stop and moves between days with the arrows', () => {
    setUp([], 'month');
    const { container } = renderApp();
    const tabbable = container.querySelectorAll('[data-day-button][tabindex="0"]');
    expect(tabbable).toHaveLength(1);
    const today = tabbable[0] as HTMLButtonElement;
    today.focus();
    fireEvent.keyDown(today, { key: 'ArrowRight' });
    expect(useCalendarStore.getState().selectedDate).toEqual(new Date(2026, 9, 13));
    expect(document.activeElement).toBe(container.querySelector('[data-day-button="2026-10-13"]'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(useCalendarStore.getState().selectedDate).toEqual(new Date(2026, 9, 20));
    // The arrows moved the selection, not the calendar a month on.
    expect(useCalendarStore.getState().viewMode).toBe('month');
  });

  it('moves the focus into an opened event card and back to the event on Escape', async () => {
    renderApp();
    const card = screen.getAllByRole('button', { name: /Standup/ })[0];
    card.focus();
    fireEvent.click(card, { detail: 0 });
    const popover = await screen.findByRole('dialog', { name: 'Standup' });
    await waitFor(() => expect(popover.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Standup' })).toBeNull());
    expect(document.activeElement).toBe(card);
  });

  it('reaches a task with Tab and opens it', async () => {
    setUp([], 'tasks');
    const task = { id: 't1', '@type': 'Task', title: 'Buy milk', calendarIds: { cal: true }, progress: 'needs-action', priority: 0, due: null, showWithoutTime: true } as never;
    useTaskStore.setState({ tasks: [task] } as never);
    client.getCalendarTasks.mockResolvedValue([task]);
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: /Buy milk/ }));
    expect(screen.getByRole('heading', { name: 'tasks.edit' })).toBeInTheDocument();
  });
});

describe('CalendarApp control names', () => {
  it('names close buttons Close and tells the arrows apart', async () => {
    renderApp();
    fireEvent.keyDown(document.body, { key: 'n', code: 'KeyN' });
    expect(screen.getByRole('button', { name: 'close' })).toBeInTheDocument();
    // Cancel is the text button in the footer, not the X.
    expect(screen.getAllByRole('button', { name: 'form.cancel' })).toHaveLength(1);
    // The mini calendar's arrows step months, the toolbar's the view.
    expect(screen.getByRole('button', { name: 'mini_prev_month' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'nav_prev' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'nav_hide_sidebar' })).toBeInTheDocument();
  });

  it('names the task editor fields and its close button', async () => {
    setUp([], 'tasks');
    renderApp();
    fireEvent.keyDown(document.body, { key: 'n', code: 'KeyN' });
    expect(screen.getByRole('button', { name: 'close' })).toBeInTheDocument();
    expect(screen.getByLabelText('tasks.due_date').tagName).toBe('INPUT');
    expect(screen.getByLabelText('tasks.priority').tagName).toBe('SELECT');
    expect(screen.getByLabelText('tasks.quick_add_placeholder')).toBeInTheDocument();
    // Toasts stand beside the panel, or above its buttons (pim-p2-19).
    const save = screen.getByRole('button', { name: 'tasks.save' });
    expect(save.closest('[data-end-sheet]')).not.toBeNull();
    expect(save.closest('[data-toast-avoid="bottom"]')).not.toBeNull();
  });

  it('reads an all-day event as all day, not as midnight to 23:00', () => {
    setUp([makeEvent({ title: 'Trip', showWithoutTime: true, start: '2026-10-12T00:00:00', duration: 'P1D' })], 'month');
    renderApp();
    expect(screen.getAllByRole('button', { name: /Trip/ })[0].getAttribute('aria-label')).toContain('events.all_day');
  });
});

describe('CalendarApp in the demo', () => {
  it('leaves Import and Subscribe out, which need a mail server', async () => {
    config.demoMode = true;
    try {
      renderApp();
      fireEvent.click(screen.getByRole('button', { name: 'toolbar.more' }));
      expect(await screen.findByRole('menuitem', { name: 'refresh' })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'toolbar.import' })).toBeNull();
      expect(screen.queryByRole('menuitem', { name: 'toolbar.subscribe' })).toBeNull();
    } finally {
      config.demoMode = false;
    }
  });
});

describe('CalendarApp in Lite', () => {
  it('leaves Subscribe out, since the static build has no feed proxy', async () => {
    lite.on = true;
    try {
      render(<><CalendarApp /><PaletteGroups /></>);
      fireEvent.click(screen.getByRole('button', { name: 'toolbar.more' }));
      expect(await screen.findByRole('menuitem', { name: 'toolbar.import' })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'toolbar.subscribe' })).toBeNull();
      expect(screen.getByTestId('palette').textContent).not.toContain('toolbar.subscribe');
    } finally {
      lite.on = false;
    }
  });
});

describe('CalendarApp view menu', () => {
  it('opens as a menu the keyboard can use and switches the view', async () => {
    renderApp();
    fireEvent.click(screen.getByTestId('calendar-view-menu'), { detail: 0 });
    const day = await screen.findByRole('menuitemradio', { name: /views\.day/ });
    await waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('menuitemradio'));
    fireEvent.click(day);
    expect(useCalendarStore.getState().viewMode).toBe('day');
  });
});

describe('CalendarApp long names', () => {
  it('shows the full name of a cut-off calendar on hover', () => {
    const long = { ...calendars[0], name: 'Quarterly planning with the regional sales team (usera@internal.bulwarkmail.org)' };
    useCalendarStore.setState({ calendars: [long] } as never);
    renderApp();
    expect(screen.getByTestId('calendar-item').querySelector('[title]')).toHaveAttribute('title', long.name);
  });
});

// #1731: a shared calendar the user hasn't subscribed to leaves the sidebar
// and the grid while they hide unsubscribed ones.
describe('CalendarApp unsubscribed shared calendars', () => {
  const room = {
    ...calendars[0], id: 'owner:room', originalId: 'room', accountId: 'owner', accountName: 'Owner',
    name: 'Room 2', isDefault: false, isShared: true, isSubscribed: false,
  } as Calendar;
  const offsite = makeEvent({ id: 'e2', uid: 'u2', title: 'Room booking', calendarIds: { 'owner:room': true } });

  function showRoom(hide: boolean) {
    setUp([makeEvent(), offsite]);
    useCalendarStore.setState({ calendars: [...calendars, room], selectedCalendarIds: ['cal', 'owner:room'] } as never);
    useSettingsStore.setState({ hideUnsubscribedCalendars: hide } as never);
    renderApp();
  }
  const listed = () => screen.getAllByTestId('calendar-item').map((el) => el.textContent ?? '');

  it('lists it and its events while the setting is off', () => {
    showRoom(false);
    expect(listed().some((text) => text.includes('Room 2'))).toBe(true);
    expect(screen.getAllByText('Room booking').length).toBeGreaterThan(0);
  });

  it('leaves it and its events out while the setting is on', () => {
    showRoom(true);
    expect(listed().some((text) => text.includes('Room 2'))).toBe(false);
    expect(screen.queryByText('Room booking')).toBeNull();
    expect(screen.getAllByText('Standup').length).toBeGreaterThan(0);
  });
});

describe('CalendarApp after saving', () => {
  it('brings a new event into view when it starts outside the hours shown', async () => {
    useSettingsStore.setState({ calendarLimitHours: true, calendarDayStartHour: 8, calendarDayEndHour: 18 } as never);
    try {
      renderApp();
      expect(screen.queryAllByRole('button', { name: /01:00$/ })).toHaveLength(0);
      fireEvent.keyDown(document.body, { key: 'n', code: 'KeyN' });
      fireEvent.change(screen.getByPlaceholderText('form.title_example'), { target: { value: 'Night train' } });
      fireEvent.change(screen.getByLabelText('form.start_time'), { target: { value: '01:00' } });
      fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
      await waitFor(() => expect(store.createEvent).toHaveBeenCalled());
      await waitFor(() => expect(screen.getAllByRole('button', { name: /01:00$/ }).length).toBeGreaterThan(0));
    } finally {
      useSettingsStore.setState({ calendarLimitHours: false } as never);
    }
  });
});

describe('CalendarApp empty agenda', () => {
  it('offers to create the first event', () => {
    setUp([], 'agenda');
    renderApp();
    fireEvent.click(screen.getByRole('button', { name: 'events.new_event' }));
    expect(screen.getByRole('heading', { name: 'events.create' })).toBeInTheDocument();
  });
});

describe('CalendarApp selected event', () => {
  it('rings the event whose card is open', async () => {
    renderApp();
    const card = screen.getAllByRole('button', { name: /Standup/ })[0];
    expect(card.style.boxShadow).not.toContain('--color-primary');
    fireEvent.click(card);
    await screen.findByRole('dialog', { name: 'Standup' });
    expect(screen.getAllByRole('button', { name: /Standup/ })[0].style.boxShadow).toContain('var(--color-primary)');
  });
});

describe('CalendarApp day view tasks', () => {
  it('draws a due task with the same chip as the week and month grids', async () => {
    setUp([], 'day');
    const task = { id: 't1', '@type': 'Task', title: 'Buy milk', calendarIds: { cal: true }, progress: 'needs-action', priority: 0, due: '2026-10-12', showWithoutTime: true } as never;
    useSettingsStore.setState({ showTasksOnCalendar: true } as never);
    useTaskStore.setState({ tasks: [task] } as never);
    client.getCalendarTasks.mockResolvedValue([task]);
    try {
      renderApp();
      const chip = await waitFor(() => {
        const found = document.querySelector('[data-calendar-task="t1"]');
        expect(found).not.toBeNull();
        return found as HTMLElement;
      });
      // The shared chip: the title is its own button that opens the task.
      fireEvent.click(within(chip).getByRole('button', { name: 'Buy milk' }));
      expect(screen.getByRole('heading', { name: 'tasks.edit' })).toBeInTheDocument();
    } finally {
      useSettingsStore.setState({ showTasksOnCalendar: false } as never);
    }
  });

  // A task-only list is never among the selected calendars: its tasks follow
  // the task list tick instead.
  it.each([
    [[], true],
    [['todo'], false],
  ])('draws the tasks of a task-only list by its task list tick (hidden: %j)', async (hiddenTaskListIds, shown) => {
    setUp([], 'day');
    const todo = { ...calendars[0], id: 'todo', name: 'To-do', isTasksOnly: true, isDefault: false };
    const task = { id: 't2', '@type': 'Task', title: 'Water plants', calendarIds: { todo: true }, progress: 'needs-action', priority: 0, due: '2026-10-12', showWithoutTime: true } as never;
    useCalendarStore.setState({ calendars: [...calendars, todo], hiddenTaskListIds } as never);
    useSettingsStore.setState({ showTasksOnCalendar: true } as never);
    useTaskStore.setState({ tasks: [task] } as never);
    client.getCalendarTasks.mockResolvedValue([task]);
    try {
      renderApp();
      if (shown) {
        await waitFor(() => expect(document.querySelector('[data-calendar-task="t2"]')).not.toBeNull());
      } else {
        expect(document.querySelector('[data-calendar-task="t2"]')).toBeNull();
      }
    } finally {
      useSettingsStore.setState({ showTasksOnCalendar: false } as never);
      useCalendarStore.setState({ hiddenTaskListIds: [] } as never);
    }
  });
});

describe('CalendarApp company calendars on a phone', () => {
  it('lists them in the drawer\'s calendar list, where hiding one is the synced choice', async () => {
    media.mobile = true;
    media.desktop = false;
    const policy = usePolicyStore.getState().policy;
    usePolicyStore.setState({ policy: { ...policy, organisation: { ...DEFAULT_ORGANISATION_POLICY, calendars: { feeds: [{ id: 'hol', name: 'Holidays', url: '', urlHeld: true, color: '#16a34a', refreshMinutes: 60 }], freeBusyGroup: '' } } } });
    useSettingsStore.setState({ hiddenCompanyCalendars: [] } as never);
    try {
      renderApp();
      // The drawer the menu opens lists every calendar, the company's too.
      fireEvent.click(screen.getByRole('button', { name: 'nav_open_menu' }));
      const drawer = screen.getByTestId('calendar-sidebar-drawer');
      fireEvent.click(await within(drawer).findByRole('checkbox', { name: /Holidays/ }));
      expect(useSettingsStore.getState().hiddenCompanyCalendars).toEqual(['hol']);
    } finally {
      usePolicyStore.setState({ policy });
    }
  });
});

// Below the full desktop the sidebar is the same drawer as Mail's folders
// (usability test 2026-11-04): from the window's edge, the page dimmed,
// Escape closes it, and the focus goes in and back to the menu button.
describe('CalendarApp sidebar drawer', () => {
  beforeEach(() => {
    media.desktop = false;
  });

  const drawer = () => screen.getByTestId('calendar-sidebar-drawer');
  const menu = () => screen.getByRole('button', { name: 'nav_open_menu' });

  it("opens from the window's edge, over the app rail and under the top bar", () => {
    renderApp();
    const classes = drawer().className.split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(['fixed', 'start-0', 'top-[var(--drawer-top)]', 'bottom-0']));
    expect(classes).not.toContain('absolute');
    // Where the window's controls are over the page, app/globals.css places it by this.
    expect(drawer()).toHaveAttribute('data-window-drawer');
  });

  it("is out of reach while closed, so Tab doesn't walk into the hidden calendars", () => {
    renderApp();
    expect(drawer()).toHaveAttribute('inert');
    fireEvent.click(menu());
    expect(drawer()).not.toHaveAttribute('inert');
  });

  it('takes the focus in, keeps Tab there and gives it back to the menu button on Escape', () => {
    renderApp();
    menu().focus();
    fireEvent.click(menu());
    expect(drawer().contains(document.activeElement)).toBe(true);
    const stops = Array.from(drawer().querySelectorAll<HTMLElement>('button:not(:disabled)'));
    stops.at(-1)!.focus();
    fireEvent.keyDown(stops.at(-1)!, { key: 'Tab' });
    expect(document.activeElement).toBe(stops[0]);

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(drawer()).toHaveAttribute('inert');
    expect(document.activeElement).toBe(menu());
  });

  it('closes on a click on the dimmed window and gives the focus back to the menu button', () => {
    renderApp();
    menu().focus();
    fireEvent.click(menu());
    const scrim = screen.getByTestId('drawer-scrim');
    expect(scrim.className.split(/\s+/)).toEqual(expect.arrayContaining(['fixed', 'inset-0']));
    (document.activeElement as HTMLElement).blur();
    fireEvent.click(scrim);
    expect(drawer()).toHaveAttribute('inert');
    expect(document.activeElement).toBe(menu());
  });
});

// Two zones that change their clocks on different nights: a machine set to
// one of them reads the other's two grid hours as two hours of its own.
it.each([
  ['Europe/Berlin', 29],
  ['America/New_York', 8],
])('uses the selected grid hours in the display zone when saving a quick event (%s)', async (zone, day) => {
  const { timeZone, defaultEventLength, calendarLimitHours } = useSettingsStore.getState();
  useSettingsStore.setState({ timeZone: zone, defaultEventLength: 120, calendarLimitHours: false });
  useCalendarStore.setState({ selectedDate: new Date(2026, 2, day), viewMode: 'day' });
  store.createEvent.mockClear();
  const app = renderApp();
  const date = `2026-03-${String(day).padStart(2, '0')}`;
  try {
    const column = document.querySelector(`[data-time-column="${date}"]`)!;
    fireEvent.doubleClick(column.querySelectorAll('[data-slot]')[1]);
    const quick = await screen.findByRole('dialog', { name: 'quick_create.aria_label' });
    fireEvent.click(within(quick).getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(store.createEvent).toHaveBeenCalledOnce());
    expect(store.createEvent.mock.calls[0][1]).toMatchObject({
      start: `${date}T01:00:00`, timeZone: zone, duration: 'PT1H',
    });
  } finally {
    app.unmount();
    useSettingsStore.setState({ timeZone, defaultEventLength, calendarLimitHours });
  }
});

describe('a webcal link opened on an account without calendars', () => {
  it('offers the logins that have calendars instead of going back to mail', async () => {
    const withCalendars = { ...client, supportsCalendars: () => true };
    const auth = useAuthStore.getState();
    const accounts = useAccountStore.getState().accounts;
    useAuthStore.setState({
      client: { ...client, supportsCalendars: () => false } as never,
      getAllConnectedClients: () => new Map([['work', withCalendars], ['home', withCalendars]]) as never,
    });
    useAccountStore.setState({
      accounts: [
        ...['acc', 'work', 'home'].map((id) => ({ id, email: `${id}@example.com`, isConnected: true })),
      ] as never,
    });
    useCalendarStore.setState({ supportsCalendar: false, calendars: [] } as never);
    savePendingWebcal({
      originalUrl: 'webcal://example.com/team.ics',
      subscriptionUrl: 'https://example.com/team.ics',
      suggestedName: 'Team',
    });
    router.push.mockClear();
    const app = renderApp();
    try {
      const picker = await screen.findByRole('dialog', { name: 'select_account_title' });
      expect(picker.querySelectorAll('[data-account-option]')).toHaveLength(2);
      expect(router.push).not.toHaveBeenCalledWith('/');
    } finally {
      app.unmount();
      useAuthStore.setState({ client: auth.client, getAllConnectedClients: auth.getAllConnectedClients });
      useAccountStore.setState({ accounts });
    }
  });
});
