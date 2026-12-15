import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { CalendarWeekView } from '../calendar-week-view';
import { useSettingsStore } from '@/stores/settings-store';
import type { Calendar } from '@/lib/jmap/types';

// pim-p3-13: at 800px the week's seven columns turned overlapping events
// into 30px slivers. A pane under 900px shows three days a page, as Google
// Calendar does; a toggle in the corner brings back the whole week.

const calendars = [{ id: 'cal-1', name: 'Work', color: '#123456' }] as unknown as Calendar[];

function renderAt(width: number) {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
  render(
    <CalendarWeekView
      focus={{ date: new Date(2026, 8, 9), nonce: 0 }}
      windowKey="week:2026-09-07"
      rangeStart={new Date(2026, 8, 7)}
      rangeEnd={new Date(2026, 8, 13)}
      selectedDate={new Date(2026, 8, 9)}
      events={[]}
      calendars={calendars}
      onSelectDate={vi.fn()}
      onSelectEvent={vi.fn()}
      onCreateAtTime={vi.fn()}
    />,
  );
}

/** The width of one day column, from the header row's grid. */
const columnWidth = () => {
  const grid = Array.from(document.querySelectorAll<HTMLElement>('.grid')).find((el) => el.style.gridTemplateColumns);
  return parseFloat(/,\s*([\d.]+)px/.exec(grid!.style.gridTemplateColumns)![1]);
};

describe('Week view in a narrow pane', () => {
  beforeEach(() => useSettingsStore.setState({ calendarNarrowWeekAllDays: false }));
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows three days a page under 900px, and the whole week on demand', () => {
    renderAt(800);
    expect(columnWidth()).toBeCloseTo((800 - 56) / 3);
    const toggle = screen.getByRole('button', { name: 'week_all_days' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle);
    expect(useSettingsStore.getState().calendarNarrowWeekAllDays).toBe(true);
    expect(columnWidth()).toBeCloseTo((800 - 56) / 7);
    expect(screen.getByRole('button', { name: 'week_all_days' })).toHaveAttribute('aria-pressed', 'true');
  });

  // A 1280px window with the sidebar open: the week view showed three days
  // under a title naming seven.
  it('keeps seven days in the pane of a 1280px window with the sidebar', () => {
    renderAt(968);
    expect(columnWidth()).toBeCloseTo((968 - 56) / 7);
    expect(screen.queryByRole('button', { name: 'week_all_days' })).toBeNull();
  });

  it('keeps seven days and no toggle in a wide pane', () => {
    renderAt(1366);
    expect(columnWidth()).toBeCloseTo((1366 - 56) / 7);
    expect(screen.queryByRole('button', { name: 'week_all_days' })).toBeNull();
  });

  // With every day on screen the fractional columns still rounded the strip a
  // pixel past the pane, and Windows showed a horizontal scrollbar.
  it('scrolls sideways only when there are days off screen', () => {
    renderAt(1366);
    expect(screen.getByRole('grid', { name: 'views.week' }).style.overflowX).toBe('hidden');
    cleanup();
    renderAt(800);
    expect(screen.getByRole('grid', { name: 'views.week' }).style.overflowX).toBe('');
  });
});

// Opening the event editor beside the week made it three days a page,
// starting at the selected day (a Saturday in the report). The week kept
// that start once the editor closed, under a title of seven days from it.
describe('Week view leaving three days a page', () => {
  const lefts = new WeakMap<Element, number>();
  beforeEach(() => {
    useSettingsStore.setState({ calendarNarrowWeekAllDays: false });
    vi.spyOn(HTMLElement.prototype, 'scrollLeft', 'get').mockImplementation(function (this: HTMLElement) { return lefts.get(this) ?? 0; });
    vi.spyOn(HTMLElement.prototype, 'scrollLeft', 'set').mockImplementation(function (this: HTMLElement, value: number) { lefts.set(this, value); });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function renderSaturday(onVisibleSpanChange = vi.fn()) {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
    const view = (nonce: number) => (
      <CalendarWeekView
        focus={{ date: new Date(2026, 11, 12), nonce }}
        windowKey="week:2026-12-07"
        rangeStart={new Date(2026, 10, 30)}
        rangeEnd={new Date(2026, 11, 20)}
        selectedDate={new Date(2026, 11, 12)}
        events={[]}
        calendars={calendars}
        onSelectDate={vi.fn()}
        onSelectEvent={vi.fn()}
        onCreateAtTime={vi.fn()}
        onVisibleSpanChange={onVisibleSpanChange}
      />
    );
    // Mounted, then sent to the Saturday, as a save does with the editor open.
    const { rerender } = render(view(0));
    rerender(view(1));
    return onVisibleSpanChange;
  }

  const strip = () => screen.getByRole('grid', { name: 'views.week' });

  it('goes back to the start of the week when the whole week fits again', () => {
    renderSaturday();
    // Compact: the Saturday (day 12 of the 21 loaded from Nov 30) is first.
    expect(strip().scrollLeft).toBeCloseTo(12 * columnWidth());
    fireEvent.click(screen.getByRole('button', { name: 'week_all_days' }));
    // Monday, Dec 7: day 7.
    expect(strip().scrollLeft).toBeCloseTo(7 * columnWidth());
  });

  it('tells the title how many days are on screen', () => {
    const span = renderSaturday();
    expect(span).toHaveBeenLastCalledWith(3);
    fireEvent.click(screen.getByRole('button', { name: 'week_all_days' }));
    expect(span).toHaveBeenLastCalledWith(null);
  });
});
