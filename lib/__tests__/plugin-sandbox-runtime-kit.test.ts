/**
 * What the sandbox runtime does for the UI kit: a slot frame's <html> follows
 * the page's Large targets, layout and motion settings at start and on every
 * change; it says whether the frame is a page (for the empty and error
 * states); the regional settings reach the date fields; the host's answers
 * to a kit Menu reach the Menu; the kit's links go to the host as
 * ui.openExternalUrl.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup, screen, waitFor } from '@testing-library/react';
import { markTestHostMessage } from './helpers/host-message';

const HOST_ORIGIN = window.location.origin;
const BUNDLE = `module.exports = { slots: { 'email-banner': { component: function (props) {
  return React.createElement('span', null, props.label);
} } } };`;

function post(source: unknown, data: unknown): void {
  const ev = new MessageEvent('message', { data, origin: HOST_ORIGIN });
  Object.defineProperty(ev, 'source', { value: source });
  window.dispatchEvent(markTestHostMessage(ev));
}

let hostWindow: { postMessage: ReturnType<typeof vi.fn> };
const realParent = Object.getOwnPropertyDescriptor(window, 'parent');
const root = document.documentElement;

beforeEach(() => {
  vi.resetModules();
  hostWindow = { postMessage: vi.fn() };
  Object.defineProperty(window, 'parent', { configurable: true, get: () => hostWindow as unknown as Window });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  for (const a of ['data-large-targets', 'data-interface-layout', 'data-motion', 'data-contrast', 'data-kit-room']) root.removeAttribute(a);
  if (realParent) Object.defineProperty(window, 'parent', realParent);
});

async function boot(theme: Record<string, unknown>) {
  const { SandboxRuntime } = await import('@/lib/plugin-sandbox/runtime');
  render(React.createElement(SandboxRuntime));
  post(hostWindow, {
    type: 'init',
    payload: {
      mode: 'slot', pluginId: 'x', tier: 'privileged', slot: 'email-banner', locale: 'de',
      regional: { locale: 'de', dateLocale: 'de-AT', hour12: false, timeZone: 'Europe/Vienna', firstDayOfWeek: 1 },
      manifest: { id: 'x', version: '1.0.0', permissions: [], settings: {} },
      code: BUNDLE, extraProps: { label: 'ready' },
      theme,
    },
  });
  await waitFor(() => expect(screen.getByText('ready')).toBeInTheDocument());
}

describe('the sandbox runtime and the kit', () => {
  it('copies Large targets and the layout onto the frame at start and follows changes', async () => {
    await boot({ dark: false, fontFamily: 'sans-serif', vars: {}, attrs: { 'data-large-targets': 'on', 'data-interface-layout': 'mountain-view' } });
    expect(root.getAttribute('data-large-targets')).toBe('on');
    expect(root.getAttribute('data-interface-layout')).toBe('mountain-view');
    // A reader banner is no page: its empty state takes only the room it needs.
    expect(root.dataset.kitRoom).toBe('part');
    expect((globalThis as { __PLUGIN_REGIONAL__?: { dateLocale: string } }).__PLUGIN_REGIONAL__?.dateLocale).toBe('de-AT');

    post(hostWindow, { type: 'theme-change', theme: { dark: false, fontFamily: 'sans-serif', vars: { '--density-item-py': '4px' }, attrs: { 'data-motion': 'reduce' } } });
    await waitFor(() => expect(root.hasAttribute('data-large-targets')).toBe(false));
    expect(root.hasAttribute('data-interface-layout')).toBe(false);
    expect(root.getAttribute('data-motion')).toBe('reduce');
    expect(document.getElementById('__plugin_host_theme')!.textContent).toContain('--density-item-py: 4px;');
  }, 30_000);

  it('hands the host\'s pick to the kit Menu and sends the kit\'s links to the host', async () => {
    await boot({ dark: false, fontFamily: 'sans-serif', vars: {} });
    const bridge = await import('@/lib/plugin-sandbox/ui-kit/floating-dropdown-bridge');
    const events: unknown[] = [];
    bridge.openFloatingMenu({ id: 'm1', rect: { left: 0, top: 0, bottom: 10, width: 10, height: 10 }, items: [{ id: 'a', kind: 'item', label: 'A' }] }, (e) => events.push(e));
    expect(hostWindow.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'floating-menu-open', id: 'm1' }), HOST_ORIGIN);

    post(hostWindow, { type: 'floating-menu-select', id: 'm1', itemId: 'a' });
    post(hostWindow, { type: 'floating-menu-dismiss', id: 'm1' });
    await waitFor(() => expect(events).toEqual([{ type: 'select', itemId: 'a' }, { type: 'dismiss' }]));

    bridge.openKitLink('https://example.org/x');
    await waitFor(() => expect(hostWindow.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'api-request', method: 'ui.openExternalUrl', args: ['https://example.org/x'] }),
      HOST_ORIGIN,
    ));
  }, 30_000);
});
