import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, it, vi } from 'vitest';

vi.unmock('next-intl');
vi.mock('@/i18n/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/' }));

import { useOfflineStore, type AreaConflict } from '@/lib/offline/state';
import { setStoreBackend, type StoreBackend } from '@/lib/store/client/api';
import { useAuthStore } from '@/stores/auth-store';
import messages from '@/locales/en/common.json';
import { OfflineBanner } from '../offline-banner';
import { OutboxList } from '../outbox-list';

afterEach(() => {
  setStoreBackend(null);
  useOfflineStore.setState({ enabled: [], areaConflicts: [], waitingChanges: [] });
});

/** Offline mode loads with the click, which takes a while on a busy machine. */
const LOADING = { timeout: 20_000 };

it('gives the reason nobody can be told of a change made offline, and makes it without telling them on a click', async () => {
  const area = vi.fn(async (_account: string, _name: string, _params?: unknown) => undefined);
  setStoreBackend({ supported: () => true, area } as unknown as StoreBackend);
  useAuthStore.setState({ activeAccountId: 'acc' });
  const change = (id: number, code: string, destroy = false): AreaConflict => ({
    area: 'calendar', id, account: 'acc', title: `Event ${id}`, createdAt: Date.UTC(2026, 10, 3), reason: 'refused', destroy, detail: 'said by the server', telling: { code, description: 'said by the server' },
  });
  // The message about the third one is out: there is nothing to go on without.
  useOfflineStore.setState({ enabled: ['acc'], outbox: [], conflicts: [], areaConflicts: [change(1, 'notSetUp'), change(2, 'fromTheFuture', true), change(3, 'notSaved')] });
  render(<NextIntlClientProvider locale="en" messages={messages}><OutboxList /></NextIntlClientProvider>);

  const rows = screen.getAllByTestId('offline-conflict-row');
  expect(rows[0].textContent).toContain(messages.calendar.telling.notSetUp);
  expect(rows[1].textContent).toContain('Said by the server.');
  expect(rows.map((row) => Array.from(row.querySelectorAll('button')).map((button) => button.textContent))).toEqual([
    [messages.calendar.notifications.save_without_telling, messages.offlineConflicts.dismiss],
    [messages.calendar.notifications.delete_without_telling, messages.offlineConflicts.dismiss],
    [messages.offlineConflicts.dismiss],
  ]);
  await act(async () => { fireEvent.click(rows[0].querySelector('button')!); });
  await waitFor(() => expect(area).toHaveBeenCalledWith('acc', 'calendar.goOnWithoutTelling', { id: 1 }), LOADING);
}, 30_000);

it('shows a change that still waits with its reason, and sends it without telling them on a click', async () => {
  const area = vi.fn(async (_account: string, _name: string, _params?: unknown) => undefined);
  setStoreBackend({ supported: () => true, area } as unknown as StoreBackend);
  useAuthStore.setState({ activeAccountId: 'acc' });
  const waits = (id: number, destroy: boolean, telling: AreaConflict['telling']): AreaConflict => ({
    area: 'calendar', id, account: 'acc', title: `Event ${id}`, createdAt: Date.UTC(2026, 10, 3), reason: 'refused', destroy, detail: null, telling, waiting: true,
  });
  useOfflineStore.setState({ enabled: ['acc'], outbox: [], conflicts: [], areaConflicts: [], waitingChanges: [
    waits(4, false, { code: 'unreachable', description: 'said by the server' }),
    waits(5, true, { code: 'tooMany', limit: 2, emails: ['a@example.org'], description: 'said by the server' }),
  ] });
  render(<NextIntlClientProvider locale="en" messages={messages}><OutboxList /><OfflineBanner /></NextIntlClientProvider>);

  expect(screen.getByTestId('offline-banner-changes-waiting').textContent).toBe('Changes that still wait: 2');
  expect(screen.queryByTestId('offline-conflicts')).toBeNull();
  const rows = screen.getAllByTestId('offline-waiting-row');
  expect(rows[0].textContent).toContain(messages.calendar.telling.unreachable);
  expect(rows[1].textContent).toContain('Try again later.');
  // It isn't given up, so there is nothing to dismiss.
  expect(rows.map((row) => Array.from(row.querySelectorAll('button')).map((button) => button.textContent))).toEqual([
    [messages.calendar.notifications.save_without_telling],
    [messages.calendar.notifications.delete_without_telling],
  ]);
  await act(async () => { fireEvent.click(rows[1].querySelector('button')!); });
  await waitFor(() => expect(area).toHaveBeenCalledWith('acc', 'calendar.sendWithoutTelling', { id: 5, destroy: true }), LOADING);
}, 30_000);

it('says that a meeting with more people than ever get a message has too many, not to try again later', () => {
  const telling = { code: 'tooMany', limit: 2, emails: ['a@example.org', 'b@example.org', 'c@example.org'], description: 'said by the server' };
  useOfflineStore.setState({ enabled: ['acc'], outbox: [], conflicts: [], areaConflicts: [
    { area: 'calendar', id: 6, account: 'acc', title: 'Event 6', createdAt: Date.UTC(2026, 10, 3), reason: 'refused', destroy: false, detail: null, telling },
  ] });
  render(<NextIntlClientProvider locale="en" messages={messages}><OutboxList /></NextIntlClientProvider>);
  expect(screen.getByTestId('offline-conflict-row').textContent).toContain(messages.calendar.telling.tooManyGuests.replace('{limit}', '2'));
});
