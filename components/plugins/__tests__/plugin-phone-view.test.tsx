import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A plugin's panel on a phone: a view over the whole screen, under the host's
// header (back, title, the plugin's name, the menu that turns it off), with
// the frame told it is on a phone and that the host shows the title. Back,
// Escape (in the page and in the frame) close it, and the focus goes back to
// what opened it. The phone header's ⋮ lists the side panels and the rail
// frames that have no place of their own on a phone.

vi.mock('next-intl', () => ({ useTranslations: () => (key: string, values?: Record<string, string>) => (values?.name ? `${key}:${values.name}` : key) }));
const frames = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('../plugin-iframe-slot', () => ({
  PluginIframeSlot: (props: Record<string, unknown>) => {
    frames.push(props);
    return <iframe data-testid={`frame-${String(props.slot)}`} data-plugin={String(props.pluginId)} title="frame" />;
  },
}));

import { PluginDialogHost } from '../plugin-dialog-host';
import { PluginPhoneMenuEntries } from '../plugin-phone-view-host';
import { clearOffers, offerSlots } from './fake-plugin-offer';
import { requestPanel, resetPanelRequests } from '@/lib/plugin-sandbox/panel-requests';
import { currentPhoneView, resetPhoneViews } from '@/lib/plugin-sandbox/phone-views';
import { FRAME_ESCAPE_EVENT } from '@/lib/plugin-sandbox/frame-escape';
import { useUIStore } from '@/stores/ui-store';
import { stubViewportWidth } from './viewport';

const lastFrame = () => frames[frames.length - 1];

beforeEach(() => {
  frames.length = 0;
  stubViewportWidth(390);
  useUIStore.setState({ isMobile: true, isCompact: false });
});
afterEach(() => {
  cleanup();
  clearOffers();
  resetPanelRequests();
  resetPhoneViews();
  useUIStore.setState({ isMobile: false, isCompact: false });
  vi.unstubAllGlobals();
});

function App() {
  return (
    <>
      <button type="button">opener</button>
      <PluginDialogHost />
    </>
  );
}

describe('a side panel on a phone', () => {
  it('opens over the whole screen on the plugin\'s request, under the host\'s header', () => {
    offerSlots('notes', ['side-panel'], { fill: ['side-panel'] });
    render(<App />);
    let answer: boolean | null = null;
    act(() => { answer = requestPanel('notes', 'side-panel', 'open', undefined); });
    expect(answer).toBe(true);

    const view = screen.getByRole('dialog', { name: 'notes' });
    expect(view).toHaveAttribute('data-plugin-phone-view', 'notes');
    expect(view.querySelector('[data-plugin-phone-view-source]')).toHaveTextContent('from_plugin:notes');
    expect(screen.getByRole('button', { name: 'back' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'plugin_menu:notes' })).toBeInTheDocument();
    // No dropdown list the plugin asks for may lie over the row that names it.
    expect(view.querySelector('[data-plugin-phone-view-header]')).toHaveAttribute('data-plugin-list-avoid');
    // The same frame as beside the mail, filling the view; the host shows the title.
    expect(screen.getByTestId('frame-side-panel')).toHaveAttribute('data-plugin', 'notes');
    expect(lastFrame()).toMatchObject({ slot: 'side-panel', fill: true, hostShowsTitle: true, extraProps: { focusRequest: 1 } });
  });

  it('takes the focus in, and gives it back to what opened it on Escape', async () => {
    offerSlots('notes', ['side-panel']);
    render(<App />);
    const opener = screen.getByRole('button', { name: 'opener' });
    opener.focus();
    act(() => { requestPanel('notes', 'side-panel', 'open', undefined); });
    expect(screen.getByRole('button', { name: 'back' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
  });

  it('closes on Escape in the plugin\'s frame, on Back and on the back arrow', async () => {
    offerSlots('notes', ['side-panel']);
    render(<App />);
    act(() => { requestPanel('notes', 'side-panel', 'open', undefined); });
    act(() => { screen.getByTestId('frame-side-panel').dispatchEvent(new CustomEvent(FRAME_ESCAPE_EVENT, { bubbles: true, cancelable: true })); });
    expect(currentPhoneView()).toBeNull();

    act(() => { requestPanel('notes', 'side-panel', 'open', undefined); });
    // The view holds a history entry of its own (after a tick); the phone's back gesture leaves it.
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    act(() => { window.dispatchEvent(new PopStateEvent('popstate', { state: null })); });
    expect(currentPhoneView()).toBeNull();

    act(() => { requestPanel('notes', 'side-panel', 'toggle', undefined); });
    fireEvent.click(screen.getByRole('button', { name: 'back' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is not a view above a phone', () => {
    stubViewportWidth(768);
    useUIStore.setState({ isMobile: false, isCompact: true });
    offerSlots('notes', ['side-panel']);
    render(<App />);
    let answer: boolean | null = true;
    act(() => { answer = requestPanel('notes', 'side-panel', 'open', undefined); });
    expect(answer).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes when the phone becomes a tablet', () => {
    offerSlots('notes', ['side-panel']);
    render(<App />);
    act(() => { requestPanel('notes', 'side-panel', 'open', undefined); });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    act(() => { useUIStore.setState({ isMobile: false, isCompact: true }); });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('the phone header\'s ⋮ entries', () => {
  it('lists each side panel and rail frame, and opens it over the screen', async () => {
    offerSlots('notes', ['side-panel']);
    offerSlots('clock', ['navigation-rail-bottom']);
    const ran = vi.fn();
    render(<><PluginPhoneMenuEntries onRan={ran} /><PluginDialogHost /></>);
    const side = await screen.findByTestId('plugin-phone-entry-side-panel-notes');
    const rail = await screen.findByTestId('plugin-phone-entry-navigation-rail-bottom-clock');
    expect(side).toHaveTextContent('notes');
    expect(rail).toHaveTextContent('clock');

    fireEvent.click(rail);
    expect(ran).toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'clock' })).toBeInTheDocument();
    expect(screen.getByTestId('frame-navigation-rail-bottom')).toHaveAttribute('data-plugin', 'clock');
  });

  it('has none above a phone', () => {
    stubViewportWidth(1280);
    useUIStore.setState({ isMobile: false });
    offerSlots('notes', ['side-panel']);
    offerSlots('clock', ['navigation-rail-bottom']);
    render(<PluginPhoneMenuEntries onRan={() => {}} />);
    expect(screen.queryByRole('menuitem')).toBeNull();
  });

  it('leaves out a plugin whose shouldShow says no', async () => {
    const { register, deregister } = await import('@/lib/plugin-sandbox/registry');
    const evaluateShouldShow = vi.fn(async () => false);
    register({
      plugin: { id: 'quiet', name: 'Quiet', permissions: ['ui:navigation-rail'] },
      code: '', tier: 'untrusted', background: { evaluateShouldShow },
      slotOffers: [{ name: 'navigation-rail-bottom', order: 100, hasShouldShow: true }], hookDisposables: [],
    } as never);
    try {
      render(<PluginPhoneMenuEntries onRan={() => {}} />);
      await waitFor(() => expect(evaluateShouldShow).toHaveBeenCalledWith('navigation-rail-bottom', { deviceType: 'mobile' }));
      expect(screen.queryByRole('menuitem')).toBeNull();
    } finally {
      deregister('quiet');
    }
  });
});
