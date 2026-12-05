import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { EventDetailPopover } from '../event-detail-popover';
import type { CalendarEvent } from '@/lib/jmap/types';

// #1820: categories other clients set on an event (JSCalendar keywords) were
// nowhere to be seen in Bulwark.

function renderPopover(keywords: CalendarEvent['keywords']) {
  const event = {
    id: 'evt-1', calendarIds: { 'cal-1': true }, title: 'Review', start: '2026-11-20T10:00:00', duration: 'PT1H',
    timeZone: 'Europe/Berlin', showWithoutTime: false, participants: null, alerts: null, keywords,
  } as unknown as CalendarEvent;
  render(
    <EventDetailPopover
      event={event}
      anchorRect={new DOMRect(100, 100, 50, 20)}
      onEdit={vi.fn()}
      onDelete={vi.fn()}
      onDuplicate={vi.fn()}
      onClose={vi.fn()}
      onSaveNote={vi.fn()}
    />,
  );
}

describe('EventDetailPopover categories', () => {
  it('lists the categories as chips, without the blank one iOS writes', () => {
    renderPopover({ Work: true, Study: true, '': true });
    const chips = screen.getByTestId('event-categories').querySelectorAll('li');
    expect(Array.from(chips, (chip) => chip.textContent)).toEqual(['Work', 'Study']);
  });

  it('shows no row for an event without categories', () => {
    renderPopover(null);
    expect(screen.queryByTestId('event-categories')).toBeNull();
  });
});
