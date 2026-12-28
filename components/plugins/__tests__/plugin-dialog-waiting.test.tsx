import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A plugin's dialog keeps its frame hidden until the frame has drawn. On a
// phone that showed a sheet with only its title bar for half a second and
// more. The body now shows the app's spinner after a moment, at a height that
// keeps the sheet from jumping, until the frame is there or has failed.

const frame = vi.hoisted(() => ({ settle: null as null | ((shown: boolean) => void) }));
vi.mock('../plugin-iframe-slot', () => ({
  PluginIframeSlot: ({ onShownChange }: { onShownChange?: (shown: boolean) => void }) => {
    frame.settle = onShownChange ?? null;
    return <iframe data-testid="custom-frame" title="frame" />;
  },
}));

import { PluginDialogHost } from '../plugin-dialog-host';
import { awaitCustomDialog, head, resetDialogLimits, resolveHead } from '@/lib/plugin-sandbox/host-dialog';
import { useUIStore } from '@/stores/ui-store';
import { stubViewportWidth } from './viewport';

beforeEach(() => {
  vi.useFakeTimers();
  while (head()) resolveHead(null);
  resetDialogLimits();
  stubViewportWidth(390);
  useUIStore.setState({ isMobile: true, isCompact: false });
});
afterEach(() => {
  cleanup();
  while (head()) resolveHead(null);
  useUIStore.setState({ isMobile: false, isCompact: false });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const waiting = () => document.querySelector('[data-plugin-dialog-waiting]');
const body = () => screen.getByTestId('custom-frame').parentElement as HTMLElement;

describe('a plugin dialog whose frame is still starting', () => {
  it('shows the spinner after a moment and keeps its height until the frame has drawn', () => {
    render(<PluginDialogHost />);
    act(() => { void awaitCustomDialog({ pluginId: 'parcels', title: 'Add tracking number', message: '', slot: 'plugin-dialog', anchor: { left: 0, top: 0, right: 10, bottom: 10 } }); });
    // A quick frame comes without a spinner.
    expect(waiting()).toBeNull();
    expect(body().style.minHeight).not.toBe('');
    expect(body()).toHaveAttribute('aria-busy', 'true');
    act(() => { vi.advanceTimersByTime(200); });
    expect(waiting()).not.toBeNull();
    expect(screen.getByRole('status', { name: 'loading' })).toBeInTheDocument();
    act(() => { frame.settle?.(true); });
    expect(waiting()).toBeNull();
    expect(body().style.minHeight).toBe('');
    expect(body()).not.toHaveAttribute('aria-busy');
  });

  it.each([
    ['its content has drawn', () => frame.settle?.(true)],
    ['its content takes a moment', () => vi.advanceTimersByTime(200)],
  ])('shows a popover beside its button once %s, not at its waiting height first', (_, comes) => {
    stubViewportWidth(1280);
    useUIStore.setState({ isMobile: false, isCompact: false });
    render(<PluginDialogHost />);
    act(() => { void awaitCustomDialog({ pluginId: 'flights', title: 'Flight', message: '', slot: 'plugin-dialog', anchor: { left: 0, top: 0, right: 10, bottom: 10 } }); });
    const panel = document.querySelector('[data-plugin-dialog-popover] [data-plugin-dialog="flights"]')!;
    expect(panel).toHaveClass('opacity-0');
    act(() => { comes(); });
    expect(panel).not.toHaveClass('opacity-0');
    expect(panel).toHaveClass('animate-in');
  });

  it('stops waiting when the frame fails, so its line isn\'t covered', () => {
    render(<PluginDialogHost />);
    act(() => { void awaitCustomDialog({ pluginId: 'papra', title: 'Attach from Papra', message: '', slot: 'plugin-dialog' }); });
    act(() => { vi.advanceTimersByTime(200); });
    expect(waiting()).not.toBeNull();
    act(() => { frame.settle?.(false); });
    expect(waiting()).toBeNull();
  });
});
