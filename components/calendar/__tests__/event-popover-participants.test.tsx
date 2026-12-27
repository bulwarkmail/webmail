import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { EventDetailPopover } from '../event-detail-popover';
import { useOfflineStore } from '@/lib/offline/state';
import { useAuthStore } from '@/stores/auth-store';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';

// #1940: "+N more" opens every participant in place, "Show less" folds them.

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values && 'count' in values ? `${key}:${values.count}` : key,
  useLocale: () => 'en',
  useFormatter: () => ({ dateTime: (d: Date | string) => String(d), relativeTime: (d: Date | string) => String(d), number: (n: number) => String(n) }),
}));

const calendar = { id: 'cal-1', name: 'Work', myRights: { mayWriteAll: true, mayWriteOwn: true } } as unknown as Calendar;

function renderPopover(count: number, comment?: string, organizer?: string) {
  const participants: Record<string, unknown> = {};
  for (let i = 1; i <= count; i++) {
    participants[`p${i}`] = {
      '@type': 'Participant', name: `Person ${i}`, email: `person${i}@example.org`,
      sendTo: { imip: `mailto:person${i}@example.org` }, roles: { attendee: true }, participationStatus: 'accepted',
      ...(comment && i === 2 ? { participationComment: comment } : {}),
    };
  }
  const event = {
    id: 'evt-1', calendarIds: { 'cal-1': true }, title: 'Committee', start: '2026-11-20T10:00:00', duration: 'PT1H',
    timeZone: 'Europe/Berlin', showWithoutTime: false, participants, alerts: null, useDefaultAlerts: false,
    ...(organizer ? { organizerCalendarAddress: `mailto:${organizer}` } : {}),
  } as unknown as CalendarEvent;
  render(
    <EventDetailPopover event={event} calendar={calendar} anchorRect={new DOMRect(100, 100, 50, 20)}
      onEdit={vi.fn()} onDelete={vi.fn()} onMore={vi.fn()} onClose={vi.fn()} onSaveNote={vi.fn()} />,
  );
  return screen.getByTestId('event-popover-participants');
}

const names = (list: HTMLElement) =>
  within(list).getAllByRole('listitem').map((li) => li.textContent?.match(/Person \d+/)?.[0]);

describe('event popover participants', () => {
  it('lists the first five and opens the rest with the +N button', () => {
    const list = renderPopover(16);
    expect(names(list)).toHaveLength(5);

    const more = screen.getByRole('button', { name: 'events.more:11' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);

    expect(names(list)).toHaveLength(16);
    expect(names(list)).toContain('Person 16');
    expect(list.className).toContain('overflow-y-auto');

    const less = screen.getByRole('button', { name: 'events.show_less' });
    expect(less.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(less);
    expect(names(list)).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'events.more:11' })).toBeTruthy();
  });

  it('shows what a guest wrote with the answer, under their name', () => {
    const rows = within(renderPopover(3, 'I am 10 minutes late')).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent?.includes('I am 10 minutes late'))).toEqual([false, true, false]);
  });

  it('unfolds a long comment', () => {
    const heights = [vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(400), vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(60)];
    renderPopover(3, 'I am 10 minutes late');
    const comment = screen.getByText('I am 10 minutes late');
    expect(comment.className).toContain('line-clamp-3');
    fireEvent.click(screen.getByRole('button', { name: 'events.show_more' }));
    expect(comment.className).not.toContain('line-clamp');
    heights.forEach((height) => height.mockRestore());
  });

  it('says that the organizer doesn\'t know of the user\'s own answer yet', () => {
    useAuthStore.setState({ activeAccountId: 'acc' });
    useOfflineStore.setState({ untoldEvents: { acc: ['evt-1'] } });
    renderPopover(3, undefined, 'boss@example.org');
    expect(screen.getByText('telling.not_yet_organizer')).toBeInTheDocument();
    useOfflineStore.setState({ untoldEvents: {} });
    useAuthStore.setState({ activeAccountId: null });
  });

  it('says that the others don\'t know of a change that waits, for that event only', () => {
    useAuthStore.setState({ activeAccountId: 'acc' });
    try {
      useOfflineStore.setState({ untoldEvents: { acc: ['evt-2'], other: ['evt-1'] } });
      renderPopover(3);
      expect(screen.queryByText('telling.not_yet')).toBeNull();
      act(() => useOfflineStore.setState({ untoldEvents: { acc: ['evt-1'] } }));
      expect(screen.getByText('telling.not_yet')).toBeInTheDocument();
    } finally {
      useOfflineStore.setState({ untoldEvents: {} });
      useAuthStore.setState({ activeAccountId: null });
    }
  });

  it('shows no button when every participant fits', () => {
    const list = renderPopover(5);
    expect(names(list)).toHaveLength(5);
    expect(screen.queryByRole('button', { name: /events\.more/ })).toBeNull();
  });
});
