import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { CalendarEvent } from '@/lib/jmap/types';
import { useCalendarStore } from '@/stores/calendar-store';
import { eventDraftFromEmail, savePendingEventDraft } from '@/lib/event-from-mail';

// The whole calendar page, with the shell around it stubbed out and the
// stores holding a fixed set of calendars and events.

vi.mock('@/hooks/use-media-query', async () => (await import('./helpers/media-query')).screenSize());
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/sidebar-apps-modal', () => ({ SidebarAppsModal: () => null }));
vi.mock('@/components/layout/inline-app-view', () => ({ InlineAppView: () => null }));
vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
vi.mock('@/components/plugins/app-top-banner-slot', () => ({ AppTopBannerSlot: () => null }));
vi.mock('@/hooks/use-refresh-gesture', () => ({ useRefreshGesture: () => ({ indicator: null }) }));
vi.mock('@/hooks/use-calendar-push-refresh', () => ({ useCalendarPushRefresh: () => {} }));
vi.mock('@/hooks/use-account-principal-emails', () => ({ useAccountPrincipalEmails: () => [] }));
const config = vi.hoisted(() => ({ demoMode: false }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => config }));

import { CalendarApp } from '../calendar-app';
import { makeEvent, store, setUp } from './helpers/calendar-page';

// The first render loads the whole page and is slow under load.
vi.setConfig({ testTimeout: 30000 });

function renderApp() {
  return render(<CalendarApp />);
}

beforeEach(() => {
  setUp([makeEvent({
    description: 'Agenda in the doc',
    locations: { l: { '@type': 'Location', name: 'Room 4' } },
    participants: {
      me: { '@type': 'Participant', email: 'me@example.com', roles: { owner: true, attendee: true }, participationStatus: 'accepted' },
      ben: { '@type': 'Participant', email: 'ben@example.com', name: 'Ben', roles: { attendee: true }, participationStatus: 'needs-action' },
    },
  } as never)]);
  useCalendarStore.setState({ participantIdentities: [{ id: 'pi', name: 'Me', calendarAddress: 'mailto:me@example.com', isDefault: true }] } as never);
});

// pim-p2-17: Duplicate saved a copy one day later at once and opened it to
// view, so a mistaken click left an event behind. Google and Outlook open the
// editor with an unsaved copy at the same time instead.
describe('Duplicate opens an unsaved copy in the editor', () => {
  async function duplicateFromMenu() {
    renderApp();
    fireEvent.contextMenu(screen.getAllByRole('button', { name: /Standup/ })[0], { clientX: 50, clientY: 50 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'events.duplicate' }));
    return screen.findByRole('dialog', { name: 'events.create' });
  }

  it('saves nothing until Save, and the form holds the copy at the same date and time', async () => {
    await duplicateFromMenu();
    expect((screen.getByLabelText('form.title') as HTMLInputElement).value).toBe('Standup');
    expect(screen.getByLabelText('form.start_date')).toHaveValue('10/12/2026');
    expect((screen.getByLabelText('form.start_time') as HTMLInputElement).value).toBe('10:00');
    expect(store.createEvent).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(store.createEvent).toHaveBeenCalledTimes(1));
    const data = store.createEvent.mock.calls[0][1] as Partial<CalendarEvent>;
    expect(data).toMatchObject({ title: 'Standup', start: '2026-10-12T10:00:00', calendarIds: { cal: true }, description: 'Agenda in the doc' });
    expect(data.uid).toBeTruthy();
    expect(data.uid).not.toBe('u1');
    expect(Object.values(data.locations ?? {})[0]?.name).toBe('Room 4');
    const emails = Object.values(data.participants ?? {}).map((p) => p.email);
    expect(emails).toContain('ben@example.com');
    // The copy is the user's own: the user organizes it.
    const owner = Object.values(data.participants ?? {}).find((p) => p.roles?.owner);
    expect(owner?.email).toBe('me@example.com');
  });

  it('leaves nothing behind when the copy is closed', async () => {
    await duplicateFromMenu();
    fireEvent.click(screen.getByRole('button', { name: 'form.cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'events.create' })).toBeNull());
    expect(store.createEvent).not.toHaveBeenCalled();
  });
});

// #1579: "Create event…" on a message parks a draft and goes to the
// calendar, which opens the editor on it. Nothing is saved until Save.
describe('A new event from a message', () => {
  beforeEach(() => sessionStorage.clear());

  it('opens the editor filled in from the message, and saves only on Save', async () => {
    savePendingEventDraft(eventDraftFromEmail({
      subject: 'Re: Site visit on Friday',
      from: [{ name: 'Ben', email: 'ben@example.com' }],
      to: [{ name: 'Me', email: 'me@example.com' }],
      preview: 'Can we meet at the gate?',
    }, { ownEmails: ['me@example.com'], link: 'https://mail.example.com/mail/message/m1', linkLine: (link) => `Email: ${link}` }));
    renderApp();

    await screen.findByRole('dialog', { name: 'events.create' });
    expect((screen.getByLabelText('form.title') as HTMLInputElement).value).toBe('Site visit on Friday');
    expect(store.createEvent).not.toHaveBeenCalled();
    // Taken once: a reload doesn't open it again.
    expect(sessionStorage.length).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(store.createEvent).toHaveBeenCalledTimes(1));
    const data = store.createEvent.mock.calls[0][1] as Partial<CalendarEvent>;
    expect(data).toMatchObject({ title: 'Site visit on Friday', calendarIds: { cal: true } });
    expect(data.description).toBe('Can we meet at the gate?\n\nEmail: https://mail.example.com/mail/message/m1');
    const emails = Object.values(data.participants ?? {}).map((p) => p.email);
    expect(emails).toContain('ben@example.com');
  });

  it('opens no editor without a draft', async () => {
    renderApp();
    await screen.findAllByRole('button', { name: /Standup/ });
    expect(screen.queryByRole('dialog', { name: 'events.create' })).toBeNull();
  });
});
