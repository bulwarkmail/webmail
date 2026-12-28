import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalendarEventNotification } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));
const info = vi.fn();
const warning = vi.fn();
vi.mock('@/stores/toast-store', () => ({ toast: { info: (...a: unknown[]) => info(...a), warning: (...a: unknown[]) => warning(...a) } }));
const recorded = vi.fn();
vi.mock('@/stores/notification-center-store', () => ({ recordNotification: (...a: unknown[]) => recorded(...a) }));

const { useAuthStore } = await import('@/stores/auth-store');
const { useCalendarEventNotificationStore } = await import('@/stores/calendar-event-notification-store');
const { CalendarEventNotificationToaster } = await import('../calendar-event-notification-toaster');

const note = (id: string, over: Partial<CalendarEventNotification> = {}): CalendarEventNotification => ({
  id,
  created: '2026-11-06T10:00:00Z',
  type: 'updated',
  calendarEventId: `e-${id}`,
  isDraft: false,
  changedBy: { name: 'Alice', email: 'alice@example.com' },
  event: { title: `Event ${id}` },
  ...over,
} as CalendarEventNotification);

const client = {
  supportsCalendars: () => true,
  getCalendarEventNotifications: async () => [],
  destroyCalendarEventNotifications: async () => {},
} as unknown as IJMAPClient;

function show(pending: CalendarEventNotification[]) {
  render(<CalendarEventNotificationToaster client={client} />);
  act(() => useCalendarEventNotificationStore.setState({ pending }));
}

beforeEach(() => {
  info.mockClear();
  warning.mockClear();
  recorded.mockClear();
  useCalendarEventNotificationStore.setState({ pending: [] });
});

describe('CalendarEventNotificationToaster', () => {
  it('shows a few notifications one toast each', () => {
    show([note('1'), note('2'), note('3', { type: 'destroyed' })]);
    expect(info).toHaveBeenCalledTimes(2);
    expect(warning).toHaveBeenCalledTimes(1);
  });

  it('lists invitations with a link to the event, and cancellations with one too', () => {
    show([note('1'), note('3', { type: 'destroyed' })]);
    expect(recorded).toHaveBeenCalledWith(expect.objectContaining({ level: 'info', path: '/calendar/event/e-1' }));
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('cancelled'), expect.objectContaining({ path: '/calendar/event/e-3' }));
  });

  it('sums up many at once in one toast (a script filled the calendars)', () => {
    show(Array.from({ length: 1680 }, (_, i) => note(String(i))));
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith('summary {"count":1680}');
    expect(warning).not.toHaveBeenCalled();
  });

  describe('in a calendar shared with the user (#2156)', () => {
    const shared = (id: string, over: Partial<CalendarEventNotification> = {}) =>
      note(`jean:${id}`, { calendarEventId: `e-${id}`, accountId: 'jean', accountName: 'jean@example.com', isShared: true, ...over });

    it('says whose calendar it is and links to the event there', () => {
      show([shared('1', { comment: 'Moved' })]);
      expect(info).toHaveBeenCalledWith('updated {"name":"Alice","title":"Event jean:1"}', {
        message: 'calendar_of {"owner":"jean@example.com"} · Moved',
        path: '/calendar/event/e-1?account=jean',
      });
    });

    it('does not call a new event an invitation', () => {
      show([shared('1', { type: 'created' })]);
      expect(info).toHaveBeenCalledWith(expect.stringMatching(/^added /), expect.anything());
    });

    it('includes the originating login in the recorded link so switching accounts opens the right server (#2156)', () => {
      const prevAuth = useAuthStore.getState();
      useAuthStore.setState({ client, activeAccountId: 'login-a' } as never);
      try {
        show([shared('1')]);
        expect(recorded).toHaveBeenCalledWith(expect.objectContaining({
          path: '/calendar/event/e-1?account=jean&login=login-a',
        }));
      } finally {
        useAuthStore.setState(prevAuth, true);
      }
    });

    it('sums them up apart from the user\'s own events', () => {
      show([note('1'), ...Array.from({ length: 4 }, (_, i) => shared(String(i)))]);
      expect(info.mock.calls.map(([message]) => message)).toEqual([
        'updated {"name":"Alice","title":"Event 1"}',
        'shared_summary {"count":4}',
      ]);
    });
  });

  it('does not count the user\'s own drafts', () => {
    show([note('1'), note('2'), note('3'), note('4', { isDraft: true }), note('5', { isDraft: true })]);
    expect(info).toHaveBeenCalledTimes(3);
    expect(info).not.toHaveBeenCalledWith(expect.stringContaining('summary'));
  });
});

it('shows a notice of the next login whose id the last one used too', async () => {
  const login = (title: string) => ({
    ...client,
    getCalendarEventNotifications: async () => [note('1', { event: { title } } as Partial<CalendarEventNotification>)],
    destroyCalendarEventNotifications: vi.fn(async () => {}),
  } as unknown as IJMAPClient);
  const [a, b] = [login('Of A'), login('Of B')];
  const view = render(<CalendarEventNotificationToaster client={a} />);
  await vi.waitFor(() => expect(info).toHaveBeenCalledWith(expect.stringContaining('Of A'), expect.anything()));
  view.rerender(<CalendarEventNotificationToaster client={b} />);
  await vi.waitFor(() => expect(info).toHaveBeenCalledWith(expect.stringContaining('Of B'), expect.anything()));
  expect(b.destroyCalendarEventNotifications).toHaveBeenCalledWith(['1']);
  expect(info).toHaveBeenCalledTimes(2);
});
