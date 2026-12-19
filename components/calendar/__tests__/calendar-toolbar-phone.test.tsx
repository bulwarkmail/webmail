import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { CalendarToolbar } from '../calendar-toolbar';

// The phone's header is one row: the menu, the period with the views' menu
// under it, search, today, and the shell's ⋮ and avatar (cal-12). It used
// to take three rows: the title, the arrows and Today, then the view pills.

vi.mock('@/components/layout/phone-header-actions', () => ({ PhoneHeaderActions: () => null }));

function renderToolbar(overrides: Partial<React.ComponentProps<typeof CalendarToolbar>> = {}) {
  const props = {
    selectedDate: new Date(2026, 9, 28),
    viewMode: 'day' as const,
    onPrev: vi.fn(),
    onNext: vi.fn(),
    onToday: vi.fn(),
    onViewModeChange: vi.fn(),
    onCreateEvent: vi.fn(),
    onOpenSearch: vi.fn(),
    isMobile: true,
    onMenuClick: vi.fn(),
    ...overrides,
  };
  render(<CalendarToolbar {...props} />);
  return props;
}

/** Room for the title and the width of its full text, as the layout would measure them. */
function measure(room: number, text: number) {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(room);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(text);
}

afterEach(() => vi.restoreAllMocks());

describe('phone toolbar', () => {
  it('keeps everything in one row, without arrows or view pills', () => {
    measure(300, 120);
    renderToolbar({ viewMode: 'agenda' });
    expect(screen.getByTestId('calendar-title-menu').closest('[data-window-top-row]')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'nav_prev' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'nav_next' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'views.month' })).toBeNull();
    expect(screen.getByRole('button', { name: 'search.title' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'views.today' })).toBeInTheDocument();
  });

  it('opens the views from the title and switches to the one picked', () => {
    measure(300, 120);
    const props = renderToolbar({ viewMode: 'agenda', enableCalendarTasks: true });
    const title = screen.getByTestId('calendar-title-menu');
    expect(title).toHaveAttribute('aria-haspopup', 'menu');
    expect(title).toHaveTextContent('toolbar.select_view');
    fireEvent.click(title);
    const items = screen.getAllByRole('menuitemradio');
    expect(items.map((i) => i.textContent)).toEqual(['views.day', 'views.week', 'views.month', 'views.agenda', 'views.tasks']);
    expect(screen.getByRole('menuitemradio', { name: 'views.agenda' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'views.month' }));
    expect(props.onViewModeChange).toHaveBeenCalledWith('month');
  });

  it('lists the Team views after the others when the server shares free/busy (#1878)', () => {
    measure(300, 120);
    const props = renderToolbar({ viewMode: 'team-week', showTeamViews: true });
    fireEvent.click(screen.getByTestId('calendar-title-menu'));
    const items = screen.getAllByRole('menuitemradio');
    expect(items.map((i) => i.textContent)).toEqual(['views.day', 'views.week', 'views.month', 'views.agenda', 'views.team_week', 'views.team_month']);
    expect(screen.getByRole('menuitemradio', { name: 'views.team_week' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'views.team_month' }));
    expect(props.onViewModeChange).toHaveBeenCalledWith('team-month');
  });

  it('leaves the Team views out without free/busy', () => {
    measure(300, 120);
    renderToolbar({ viewMode: 'month' });
    fireEvent.click(screen.getByTestId('calendar-title-menu'));
    expect(screen.queryByRole('menuitemradio', { name: 'views.team_week' })).toBeNull();
  });

  it('names the month in full when it fits and short when it does not', () => {
    measure(300, 120);
    renderToolbar({ viewMode: 'month' });
    expect(screen.getByTestId('calendar-title-menu')).toHaveTextContent('October 2026');
  });

  it('falls back to the short month in a narrow row', () => {
    measure(120, 120);
    renderToolbar({ viewMode: 'month' });
    const title = screen.getByTestId('calendar-title-menu');
    expect(title).toHaveTextContent('Oct 2026');
    expect(title).not.toHaveTextContent('October');
  });

  it('names the day short, with the full date as its tooltip', () => {
    renderToolbar();
    const title = screen.getByTestId('calendar-title-menu');
    expect(title).toHaveTextContent('Oct 28');
    expect(title).toHaveAttribute('title', 'Wednesday, October 28, 2026');
  });

  it('puts the way back to the month in the menu button\'s place', () => {
    renderToolbar({ onNavigateBack: vi.fn() });
    expect(screen.getByRole('button', { name: 'back_to_month' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'nav_open_menu' })).toBeNull();
  });

  it('keeps the menu when there is no way back', () => {
    renderToolbar();
    expect(screen.getByRole('button', { name: 'nav_open_menu' })).toBeInTheDocument();
  });
});

describe('week title', () => {
  it('names the three days on screen in a narrow pane, from the selected day', () => {
    renderToolbar({ viewMode: 'week', isMobile: false, selectedDate: new Date(2026, 11, 12), visibleSpan: 3 });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/Dec 12\D+14, 2026/);
  });

  it('names the whole week from its first day otherwise', () => {
    renderToolbar({ viewMode: 'week', isMobile: false, selectedDate: new Date(2026, 11, 12), weekStartsOn: 1 } as never);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/Dec 7\D+13, 2026/);
  });
});
