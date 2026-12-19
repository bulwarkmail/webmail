import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { generateScript } from '@/lib/sieve/generator';
import { parseScript } from '@/lib/sieve/parser';
import { STALWART_VACATION_SCRIPT, mockStalwartAccount } from '@/lib/filters/__tests__/sieve-mock';

// "Vacation responder is active" opens Settings > Out of Office, not
// whichever settings page was open last.

const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: nav.push, back: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/',
  Link: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ startTour: vi.fn(), resetTourCompletion: vi.fn(), activeTour: null, endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/contexts/drag-drop-context', () => ({ useDragDropContext: () => ({ isDragging: false }) }));
vi.mock('@/hooks/use-mailbox-drop', () => ({
  useMailboxDrop: () => ({ dropHandlers: {}, isValidDropTarget: false, isInvalidDropTarget: false }),
}));
vi.mock('@/hooks/use-tag-drop', () => ({ useTagDrop: () => ({ dropHandlers: {}, isValidDropTarget: false }) }));
vi.mock('../account-switcher', () => ({ AccountSwitcher: () => null }));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn(), progress: vi.fn(), dismiss: vi.fn() }));
vi.mock('@/stores/toast-store', () => ({ toast }));

const { Sidebar } = await import('../sidebar');
const { VacationFiltersError, useVacationStore } = await import('@/stores/vacation-store');
const { buildSettingsPath } = await import('@/lib/deep-links');
const { useAuthStore } = await import('@/stores/auth-store');
const { clearAllStores, restoreAccount, snapshotAccount } = await import('@/lib/account-state-manager');
// The sidebar loads the banner itself once the client can answer out of
// office: loaded ahead here, it is on screen within a tick.
await import('../sidebar/vacation-banner');

const initial = { vacation: useVacationStore.getState(), auth: useAuthStore.getState() };
afterEach(() => {
  vi.useRealTimers();
  useVacationStore.setState(initial.vacation, true);
  useAuthStore.setState(initial.auth, true);
  toast.error.mockClear();
});

// Away from 5 to 16 Oct.
const FROM = '2026-10-05T06:00:00Z';
const UNTIL = '2026-10-16T16:00:00Z';
const EXTENSIONS = ['fileinto', 'mailbox', 'mailboxid', 'imap4flags', 'include', 'envelope', 'copy', 'date', 'relational', 'spamtestplus', 'comparator-i;ascii-numeric'];
/** A client that can answer out of office, which the sidebar asks before it shows the banner. */
const canAnswer = <T extends object>(client: T = {} as T) => Object.assign(client, { supportsVacationResponse: () => true });

describe('vacation banner', () => {
  it('opens the Out of Office settings', async () => {
    useAuthStore.setState({ client: canAnswer() as never });
    useVacationStore.setState({ isEnabled: true, isSupported: true } as never);
    render(<Sidebar mailboxes={[]} />);
    fireEvent.click(await screen.findByRole('button', { name: /vacation_active/ }));
    expect(nav.push).toHaveBeenCalledWith(buildSettingsPath('vacation'));
    expect(buildSettingsPath('vacation')).not.toBe('/settings');
  });

  // settings-p2-12: the banner says "Out of office is on", as the setting is
  // called, and turns it off without a trip to Settings, like Gmail's "End now".
  it('turns out of office off on the server', async () => {
    const update = vi.fn(async () => true);
    useAuthStore.setState({ client: canAnswer() as never });
    useVacationStore.setState({ isEnabled: true, isSupported: true, updateVacationResponse: update } as never);
    render(<Sidebar mailboxes={[]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'vacation_turn_off' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith(expect.anything(), { isEnabled: false }, undefined));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([
    ['the reply', () => new Error('down'), 'vacation_save_failed'],
    ['only its forwarding', () => new VacationFiltersError(new Error('down')), 'vacation_filters_save_failed'],
  ])('says so when turning off %s fails', async (_part, failure, message) => {
    const update = vi.fn(async () => { throw failure(); });
    useAuthStore.setState({ client: canAnswer() as never });
    useVacationStore.setState({ isEnabled: true, isSupported: true, updateVacationResponse: update } as never);
    render(<Sidebar mailboxes={[]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'vacation_turn_off' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message));
  });

  it('shows while out of office runs: not before its period, nor after it', async () => {
    vi.useFakeTimers({ now: new Date('2026-10-05T05:59:30Z') });
    useAuthStore.setState({ client: canAnswer() as never });
    useVacationStore.setState({ isEnabled: true, isSupported: true, fromDate: FROM, toDate: UNTIL } as never);
    render(<Sidebar mailboxes={[]} />);
    const banner = () => screen.queryByRole('button', { name: 'vacation_turn_off' });
    expect(banner()).toBeNull();
    // It comes as the period starts, with nothing else changing on screen...
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(banner()).not.toBeNull();
    // ...and goes once it ends, also when the computer slept through the end.
    vi.setSystemTime(new Date('2026-10-16T15:59:30Z'));
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(banner()).toBeNull();
  });

  // Forwarding ran on in its period after the auto-reply was turned off here,
  // with the banner gone and nothing left to say so.
  it('turns forwarding off with the auto-reply, keeping its address for next time', async () => {
    vi.useFakeTimers({ now: new Date('2026-10-10T08:00:00Z'), shouldAdvanceTime: true });
    const forward = { enabled: true, to: 'kollege@example.com', keepCopy: false, activeFrom: FROM, activeUntil: UNTIL };
    const server = mockStalwartAccount('b', [
      { name: 'filters', content: generateScript([], undefined, { extensions: EXTENSIONS, includeVacation: true, vacationForward: forward }), isActive: true },
      { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: false },
    ], EXTENSIONS, { vacation: { fromDate: FROM, toDate: UNTIL, subject: 'Abwesend', textBody: 'Ich bin nicht da.' } });
    useAuthStore.setState({ client: canAnswer(server.client) as never });
    useVacationStore.setState({ isSupported: true });
    await useVacationStore.getState().fetchVacationResponse(server.client as never);
    expect(useVacationStore.getState()).toMatchObject({ isEnabled: true, forward: { enabled: true } });
    expect(server.content('filters')).toContain('redirect "kollege@example.com";');

    render(<Sidebar mailboxes={[]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'vacation_turn_off' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'vacation_turn_off' })).toBeNull());

    expect(server.client.setVacationResponse).toHaveBeenCalledWith(expect.objectContaining({ isEnabled: false }), undefined);
    const written = server.content('filters');
    expect(written).not.toContain('redirect');
    expect(written).not.toContain('include');
    expect(server.active()).toBe('filters');
    expect(parseScript(written).vacationForward).toMatchObject({ enabled: false, to: 'kollege@example.com', keepCopy: false });
    expect(useVacationStore.getState()).toMatchObject({ isEnabled: false, forward: { enabled: false, to: 'kollege@example.com' } });
    expect(toast.error).not.toHaveBeenCalled();
  });

  /** Away to another account and back: the stores come back from what was kept of them. */
  function switchAwayAndBack(client: unknown) {
    snapshotAccount('b');
    clearAllStores();
    expect(restoreAccount('b', client as never)).toBe(true);
  }

  // Switching back kept only the switch, and the banner said out of office
  // was on whatever its period.
  it('goes by the period also after switching back to the account', async () => {
    vi.useFakeTimers({ now: new Date('2026-10-16T15:59:00Z'), shouldAdvanceTime: true });
    const server = mockStalwartAccount('b', [
      { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: true },
    ], EXTENSIONS, { vacation: { fromDate: FROM, toDate: UNTIL, subject: 'Abwesend', textBody: 'Ich bin nicht da.' } });
    useAuthStore.setState({ client: canAnswer(server.client) as never });
    useVacationStore.setState({ isSupported: true });
    await useVacationStore.getState().fetchVacationResponse(server.client as never);
    switchAwayAndBack(server.client);

    render(<Sidebar mailboxes={[]} />);
    expect(await screen.findByRole('button', { name: 'vacation_turn_off' })).not.toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(90_000));
    expect(screen.queryByRole('button', { name: 'vacation_turn_off' })).toBeNull();
  });

  // Turned off from what the store held, forwarding the server had ran on:
  // after switching back without an end at all, as the store had no period.
  it('turns off what the server has: forwarding set up elsewhere since, after switching back to the account', async () => {
    vi.useFakeTimers({ now: new Date('2026-10-10T08:00:00Z'), shouldAdvanceTime: true });
    const server = mockStalwartAccount('b', [
      { name: 'filters', content: generateScript([], undefined, { extensions: EXTENSIONS, includeVacation: true }), isActive: true },
      { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: false },
    ], EXTENSIONS, { vacation: { fromDate: FROM, toDate: UNTIL, subject: 'Abwesend', textBody: 'Ich bin nicht da.' } });
    useAuthStore.setState({ client: canAnswer(server.client) as never });
    useVacationStore.setState({ isSupported: true });
    await useVacationStore.getState().fetchVacationResponse(server.client as never);
    expect(useVacationStore.getState().isEnabled).toBe(true);
    expect(useVacationStore.getState().forward?.enabled ?? false).toBe(false);
    switchAwayAndBack(server.client);
    // Meanwhile on another device: forwarding to a deputy for the period.
    const elsewhere = { enabled: true, to: 'vertretung@example.com', keepCopy: true, activeFrom: FROM, activeUntil: UNTIL };
    server.put('filters', generateScript([], undefined, { extensions: EXTENSIONS, includeVacation: true, vacationForward: elsewhere }));

    render(<Sidebar mailboxes={[]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'vacation_turn_off' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'vacation_turn_off' })).toBeNull());

    expect(server.client.setVacationResponse).toHaveBeenLastCalledWith({ isEnabled: false }, undefined);
    const written = server.content('filters');
    expect(written).not.toContain('redirect');
    expect(parseScript(written).vacationForward).toMatchObject({ ...elsewhere, enabled: false });
    expect(toast.error).not.toHaveBeenCalled();
  });
});
