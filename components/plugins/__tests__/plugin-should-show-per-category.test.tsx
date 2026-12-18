/**
 * The message details draw the email-details-section slot once per category,
 * and a plugin's shouldShow says yes under one of them only (Time zone
 * helper: "Recipients & routing"). The host remembered the answer per message
 * and slot, so the categories' answers overwrote each other: the last one, a
 * no, hid the row under the category the plugin had said yes to.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import type { InstalledPlugin } from '@/lib/plugin-types';

const plugin: InstalledPlugin = {
  id: 'timezones', name: 'Time zone helper', version: '1.0.0', author: '', description: '', type: 'ui-extension',
  permissions: ['ui:email-details', 'email:read'], grantedPermissions: ['ui:email-details', 'email:read'], entrypoint: 'index.js',
  enabled: true, status: 'running', settings: {},
};
const asked = vi.hoisted(() => ({ answer: (ctx: { category?: unknown }) => Promise.resolve(ctx.category === 'recipients_routing') }));
vi.mock('@/lib/plugin-sandbox/registry', () => ({
  get: (id: string) => (id === 'timezones' ? {
    plugin, code: '', bundleHash: 'hash-1', tier: 'untrusted',
    background: { evaluateShouldShow: (_slot: string, ctx: { category?: unknown }) => asked.answer(ctx) },
    slotOffers: [{ name: 'email-details-section', hasShouldShow: true, order: 100 }],
  } : undefined),
  all: () => [],
  subscribe: () => () => {},
}));
vi.mock('@/lib/plugin-sandbox/host-bridge', () => ({
  createSlotInstance: (opts: { hostContainer: HTMLElement }) => {
    const iframe = document.createElement('iframe');
    opts.hostContainer.appendChild(iframe);
    return { iframe, initPromise: Promise.resolve({}), destroy: () => iframe.remove(), park: vi.fn(), reuse: vi.fn(() => Promise.resolve()), updateProps: vi.fn(), setTheme: vi.fn() };
  },
}));
vi.mock('@/lib/plugin-sandbox/host-theme', () => ({ snapshotHostTheme: () => ({}) }));

import { PluginIframeSlot } from '../plugin-iframe-slot';
import { forgetAnswersForMessages } from '@/lib/plugin-sandbox/should-show-memory';

const CATEGORIES = ['recipients_routing', 'authentication_security', 'identifiers_threading', 'message_properties', 'mailing_list', null];
const email = { id: 'm1', headers: { Date: 'Tue, 14 Oct 2026 23:40:00 -0500' } };

function Details() {
  return (
    <div>
      {CATEGORIES.map((category) => (
        <div key={String(category)} data-category={String(category)}>
          <PluginIframeSlot pluginId="timezones" slot="email-details-section" extraProps={{ email, category }} />
        </div>
      ))}
    </div>
  );
}

const shownUnder = (container: HTMLElement) => CATEGORIES.filter((category) => {
  const wrapper = container.querySelector<HTMLElement>(`[data-category="${String(category)}"] [data-plugin-iframe-slot="timezones:email-details-section"]`);
  return !!wrapper && wrapper.style.visibility !== 'hidden';
});

beforeEach(() => {
  localStorage.clear();
  forgetAnswersForMessages();
});

describe('a details row the plugin shows under one category', () => {
  it('stays under that category after the others said no', async () => {
    const view = render(<Details />);
    await waitFor(() => expect(shownUnder(view.container)).toEqual(['recipients_routing']));
    // The viewer draws the details again (a new list, the message marked read).
    view.rerender(<Details />);
    expect(shownUnder(view.container)).toEqual(['recipients_routing']);
    view.unmount();
  });

  it('is there from the first render when the details open again', async () => {
    const first = render(<Details />);
    await waitFor(() => expect(shownUnder(first.container)).toEqual(['recipients_routing']));
    first.unmount();
    // The plugin hasn't answered yet this time.
    asked.answer = () => new Promise(() => {});
    const again = render(<Details />);
    expect(shownUnder(again.container)).toEqual(['recipients_routing']);
    again.unmount();
  });
});
