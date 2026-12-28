// Test helpers: pretend a running plugin offers a frame slot, without booting
// a sandbox. The "iframe" shows the props it would receive with
//   vi.mock('@/components/plugins/plugin-iframe-slot', () => import('@/components/plugins/__tests__/fake-plugin-offer'));

import React from 'react';
import { register, deregister } from '@/lib/plugin-sandbox/registry';
import type { ActivePlugin } from '@/lib/plugin-sandbox/registry';
import type { InstalledPlugin, SlotName } from '@/lib/plugin-types';

const offered = new Set<string>();
const lastProps = new Map<string, Record<string, unknown>>();

/** The props (functions included) the fake iframe of a slot last received. */
export function lastSlotProps(slot: string): Record<string, unknown> {
  return lastProps.get(slot) ?? {};
}

/** A plugin as it is installed and running. */
export function fakePlugin(id: string, name = id, permissions: string[] = []): InstalledPlugin {
  return {
    id, name, version: '1.0.0', author: '', description: '', type: 'ui-extension',
    permissions, grantedPermissions: permissions, entrypoint: 'index.js',
    enabled: true, status: 'running', settings: {},
  };
}

/** Registers a plugin that offers the given slots; `fill` names the panel slots whose frame fills the panel, `startFolded` those that start folded, `shouldShow` is its answer when asked (not asked without one). */
export function offerPlugin(plugin: InstalledPlugin, slots: string[] = [], { fill = [], startFolded = [], shouldShow }: { fill?: string[]; startFolded?: string[]; shouldShow?: boolean } = {}): InstalledPlugin {
  register({
    plugin,
    code: '',
    tier: 'untrusted',
    background: { evaluateShouldShow: async () => shouldShow ?? true },
    slotOffers: slots.map((name) => ({ name: name as SlotName, order: 100, hasShouldShow: shouldShow !== undefined, ...(fill.includes(name) ? { fill: true } : {}), ...(startFolded.includes(name) ? { startFolded: true } : {}) })),
    hookDisposables: [],
  } as unknown as ActivePlugin);
  offered.add(plugin.id);
  return plugin;
}

/** The same for a plugin of which only the id matters. */
export function offerSlots(pluginId: string, slots: string[], opts: { fill?: string[]; startFolded?: string[] } = {}): void {
  offerPlugin(fakePlugin(pluginId), slots, opts);
}

/** Removes every plugin registered here. */
export function clearOffers(): void {
  for (const id of offered) deregister(id);
  offered.clear();
}

/** Stand-in for PluginIframeSlot: a div carrying the slot name and its props as JSON. */
export function FakeIframeSlot({ pluginId, slot, extraProps, fill }: { pluginId: string; slot: string; extraProps?: Record<string, unknown>; fill?: boolean }) {
  lastProps.set(slot, extraProps ?? {});
  return React.createElement('div', {
    'data-testid': `slot-${slot}`,
    'data-plugin': pluginId,
    'data-props': JSON.stringify(extraProps ?? {}),
    'data-fill': fill ? 'true' : undefined,
  });
}
export { FakeIframeSlot as PluginIframeSlot };

/** The props the fake iframe of a slot received. */
export function slotProps(el: HTMLElement): Record<string, unknown> {
  return JSON.parse(el.getAttribute('data-props') ?? '{}');
}
