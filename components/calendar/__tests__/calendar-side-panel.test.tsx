import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { clearOffers, slotProps, offerSlots } from '@/components/plugins/__tests__/fake-plugin-offer';
import type { Calendar } from '@/lib/jmap/types';

// The plugin side panel (app-side-panel) in Calendar: its button at the end
// of the toolbar row, the panel last in the row under it, and the event the
// user opened in its context.

vi.mock('@/components/plugins/plugin-iframe-slot', () => import('@/components/plugins/__tests__/fake-plugin-offer'));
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
const config = vi.hoisted(() => ({ demoMode: false }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => config }));

import { CalendarApp } from '../calendar-app';
import { setUp } from './helpers/calendar-page';

vi.setConfig({ testTimeout: 30000 });

beforeEach(() => {
  media.mobile = false;
  media.desktop = true;
  localStorage.clear();
  setUp();
});
afterEach(() => clearOffers());

const frame = () => screen.queryByTestId('slot-app-side-panel');

describe('Calendar side panel', () => {
  it('has no button and no panel without a plugin', () => {
    render(<CalendarApp />);
    expect(document.querySelector('[data-plugin-panel-toggle]')).toBeNull();
    expect(frame()).toBeNull();
  });

  it('puts the button at the end of the toolbar row and the panel under it, with the open event', async () => {
    offerSlots('p1', ['app-side-panel']);
    render(<CalendarApp />);
    const toggle = document.querySelector<HTMLElement>('[data-plugin-panel-toggle]')!;
    const row = screen.getByTestId('calendar-view-menu').closest('.h-14')!;
    // The last control of the row: after the view menu.
    const buttons = Array.from(row.querySelectorAll('button'));
    expect(buttons[buttons.length - 1]).toBe(toggle);
    expect(toggle).toHaveAccessibleName('plugin_panel');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');

    // Open by default; the last thing in the row below the toolbar.
    const panel = document.querySelector<HTMLElement>('[data-app-side-panel]')!;
    expect(panel.parentElement!.lastElementChild).toBe(panel);
    expect(panel.parentElement!.getAttribute('data-tour')).toBe('calendar-view');
    expect(slotProps(frame()!)).toEqual({ view: 'calendar', context: {}, focusRequest: 0 });

    fireEvent.click(screen.getAllByRole('button', { name: /Standup/ })[0]);
    await screen.findByRole('dialog', { name: 'Standup' });
    await waitFor(() => expect((slotProps(frame()!).context as { event?: { title: string } }).event?.title).toBe('Standup'));

    fireEvent.click(toggle);
    expect(frame()).toBeNull();
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
  });

  it('has no panel on a phone', () => {
    media.mobile = true;
    media.desktop = false;
    offerSlots('p1', ['app-side-panel']);
    act(() => { render(<CalendarApp />); });
    expect(document.querySelector('[data-plugin-panel-toggle]')).toBeNull();
    expect(frame()).toBeNull();
  });
});
