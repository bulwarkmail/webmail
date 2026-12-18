import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Plugin dialogs on a phone: a custom dialog is a full-screen view and
// ignores the plugin's width; a popover and the confirm, alert and prompt are
// sheets from the bottom with the buttons in reach. Back and a swipe down on
// a sheet close them. On every device Tab can't leave the dialog through the
// plugin's frame: guards around its content send the focus round.

vi.mock('next-intl', () => ({ useTranslations: () => (key: string, values?: Record<string, string>) => (values?.name ? `${key}:${values.name}` : key) }));
vi.mock('../plugin-iframe-slot', () => ({ PluginIframeSlot: () => <iframe data-testid="custom-frame" title="frame" /> }));

import { PluginDialogHost, SHEET_CLOSE_DRAG } from '../plugin-dialog-host';
import { awaitCustomDialog, awaitDialog, head, resetDialogLimits, resolveHead } from '@/lib/plugin-sandbox/host-dialog';
import { useUIStore } from '@/stores/ui-store';
import { stubViewportWidth } from './viewport';

const anchor = { left: 100, top: 50, right: 124, bottom: 74 };

beforeEach(() => {
  while (head()) resolveHead(null);
  resetDialogLimits();
  stubViewportWidth(390);
  useUIStore.setState({ isMobile: true, isCompact: false });
});
afterEach(() => {
  cleanup();
  while (head()) resolveHead(null);
  useUIStore.setState({ isMobile: false, isCompact: false });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a plugin dialog on a phone', () => {
  it('is a full-screen view without the plugin\'s width, its buttons at the bottom', () => {
    render(<PluginDialogHost />);
    act(() => { void awaitCustomDialog({ pluginId: 'paperless', title: 'Save to Paperless', message: '', slot: 'plugin-dialog', width: 900 }); });
    const layer = screen.getByRole('dialog', { name: 'Save to Paperless' });
    expect(layer).toHaveAttribute('data-plugin-dialog-sheet', 'full');
    const panel = layer.querySelector<HTMLElement>('[data-plugin-dialog="paperless"]')!;
    expect(panel.style.maxWidth).toBe('');
    expect(panel.style.width).toBe('');
    // The host's header names the plugin and closes it.
    expect(layer.querySelector('[data-plugin-dialog-source]')).toHaveTextContent('from_plugin:paperless');
    expect(screen.getByRole('button', { name: 'close' })).toBeInTheDocument();
  });

  it('is a sheet from the bottom when it was a popover', () => {
    render(<PluginDialogHost />);
    act(() => { void awaitCustomDialog({ pluginId: 'follow-ups', title: 'Follow up', message: '', slot: 'plugin-dialog', width: 320, anchor }); });
    const layer = screen.getByRole('dialog', { name: 'Follow up' });
    expect(layer).toHaveAttribute('data-plugin-dialog-sheet', 'sheet');
    const panel = layer.querySelector<HTMLElement>('[data-plugin-dialog="follow-ups"]')!;
    // Not placed beside its anchor.
    expect(panel.style.left).toBe('');
    expect(panel.style.top).toBe('');
  });

  it('closes a confirm when the sheet is swiped down, and keeps it on a short drag', async () => {
    render(<PluginDialogHost />);
    let answer: Promise<boolean>;
    act(() => { answer = awaitDialog({ pluginId: 'send-checks', kind: 'confirm', title: 'Send anyway?', message: 'An IBAN is in the text.' }); });
    const layer = screen.getByRole('dialog', { name: 'Send anyway?' });
    expect(layer).toHaveAttribute('data-plugin-dialog-sheet', 'sheet');
    const handle = layer.querySelector<HTMLElement>('[data-plugin-dialog-handle]')!;

    fireEvent.pointerDown(handle, { clientY: 400, pointerId: 1, button: 0 });
    fireEvent.pointerMove(handle, { clientY: 420, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientY: 420, pointerId: 1 });
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.pointerDown(handle, { clientY: 400, pointerId: 1, button: 0, timeStamp: 0 });
    fireEvent.pointerMove(handle, { clientY: 400 + SHEET_CLOSE_DRAG + 10, pointerId: 1 });
    await act(async () => { fireEvent.pointerUp(handle, { clientY: 400 + SHEET_CLOSE_DRAG + 10, pointerId: 1 }); });
    await expect(answer!).resolves.toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes on the phone\'s back gesture', async () => {
    render(<PluginDialogHost />);
    let answer: Promise<boolean>;
    act(() => { answer = awaitDialog({ pluginId: 'send-checks', kind: 'confirm', title: 'Send anyway?', message: '' }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate', { state: null })); });
    await expect(answer!).resolves.toBe(false);
  });

  it('stays the centred dialog above a phone', () => {
    stubViewportWidth(768);
    useUIStore.setState({ isMobile: false, isCompact: true });
    render(<PluginDialogHost />);
    act(() => { void awaitCustomDialog({ pluginId: 'paperless', title: 'Save to Paperless', message: '', slot: 'plugin-dialog', width: 900 }); });
    const layer = screen.getByRole('dialog', { name: 'Save to Paperless' });
    expect(layer).not.toHaveAttribute('data-plugin-dialog-sheet');
    expect(layer.querySelector<HTMLElement>('[data-plugin-dialog="paperless"]')!.style.maxWidth).toBe('900px');
  });
});

describe('Tab at the edge of a plugin dialog', () => {
  it('comes back to the first control after the frame, and to the last before it', () => {
    stubViewportWidth(1280);
    useUIStore.setState({ isMobile: false });
    // jsdom lays nothing out: count every element as drawn.
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    render(<PluginDialogHost />);
    act(() => { void awaitCustomDialog({ pluginId: 'paperless', title: 'Save to Paperless', message: '', slot: 'plugin-dialog' }); });
    const panel = document.querySelector<HTMLElement>('[data-plugin-dialog="paperless"]')!;
    const menu = screen.getByRole('button', { name: 'plugin_menu:paperless' });
    const frame = screen.getByTestId('custom-frame');
    // Tab out of the frame, the last stop: the guard after it.
    act(() => { panel.querySelector<HTMLElement>('[data-focus-guard="first"]')!.focus(); });
    expect(menu).toHaveFocus();
    // Shift+Tab out of the first control: the guard before it.
    act(() => { panel.querySelector<HTMLElement>('[data-focus-guard="last"]')!.focus(); });
    expect(document.activeElement).toBe(frame);
  });
});

describe('the device type on every page', () => {
  it('follows the window wherever the dialogs are drawn, not only in the mail view', () => {
    useUIStore.setState({ isMobile: false, isCompact: false, isDesktop: true });
    stubViewportWidth(390);
    render(<PluginDialogHost />);
    expect(useUIStore.getState().isMobile).toBe(true);
    // So a plugin's dialog opened in Calendar on a phone is the phone's.
    act(() => { void awaitCustomDialog({ pluginId: 'ai', title: 'AI assistant', message: '', slot: 'plugin-dialog' }); });
    expect(screen.getByRole('dialog', { name: 'AI assistant' })).toHaveAttribute('data-plugin-dialog-sheet', 'full');
  });
});
