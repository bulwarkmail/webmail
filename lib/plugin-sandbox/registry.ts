// Process-wide registry of active sandboxed plugins. The loader populates it
// after a successful boot; PluginIframeSlot reads it to spawn slot iframes
// and to call evaluateShouldShow on the background instance.
//
// `offersForSlot` results are memoised per slot name so that
// `useSyncExternalStore` sees a stable reference between unrelated renders.
// The cache is invalidated whenever the set of active plugins changes.

import type { Disposable, InstalledPlugin, SlotName, PluginTier } from '../plugin-types';
import type { SandboxInstance } from './host-bridge';
import type { BundleSignature } from './protocol';
import { forgetCarriedSlots, offersNow, subscribeSlotNarrowing } from './slot-narrowing';
import { createListeners } from '../listeners';
import { HookFrameGoneError } from '../plugin-hook-bus';

export interface SlotOffer {
  name: SlotName;
  order: number;
  hasShouldShow: boolean;
  /** The frame fills its panel (panel slots only; see slot-layout.ts). */
  fill?: boolean;
  /** The panel starts folded until the user or the plugin opens it (panel slots only). */
  startFolded?: boolean;
  /**
   * The height the host keeps for the frame until it has drawn, when it has
   * never been drawn on this device (`slots[name].placeholderHeight`).
   */
  placeholderHeight?: number;
}

export interface ActivePlugin {
  plugin: InstalledPlugin;
  /** Verified bundle source. Reused when spinning up slot iframes. */
  code: string;
  /** SHA-256 of `code`: what the host remembers about the plugin's frames is kept per bundle. */
  bundleHash?: string;
  /** For a privileged frame on the plugin origin (protocol.ts). */
  codeSignatures?: BundleSignature[];
  /** Resolved execution tier. Slot iframes must use the SAME tier as the
   * background instance, so `PluginIframeSlot` reads it from here. */
  tier: PluginTier;
  background: SandboxInstance;
  slotOffers: SlotOffer[];
  hookDisposables: Disposable[];
  /**
   * The plugin failed to start (why). Its slots from the last start stay, and
   * each draws a line saying the plugin could not be shown, instead of
   * vanishing without a word. Its background frame is gone.
   */
  failed?: string;
}

export interface ResolvedSlotOffer {
  pluginId: string;
  order: number;
  hasShouldShow: boolean;
  fill?: boolean;
  startFolded?: boolean;
  /** The plugin failed to start (ActivePlugin.failed). */
  failed?: boolean;
}

const active = new Map<string, ActivePlugin>();
const listeners = createListeners();

// Per-slot snapshot cache. Cleared on any registry mutation.
const offersCache = new Map<SlotName, readonly ResolvedSlotOffer[]>();
const EMPTY: readonly ResolvedSlotOffer[] = Object.freeze([]);

function invalidate(): void {
  offersCache.clear();
  listeners.notify();
}

export function register(entry: ActivePlugin): void {
  active.set(entry.plugin.id, entry);
  invalidate();
}

export function deregister(pluginId: string): ActivePlugin | undefined {
  const e = active.get(pluginId);
  if (!e) return undefined;
  active.delete(pluginId);
  forgetCarriedSlots(pluginId);
  invalidate();
  return e;
}

export function get(pluginId: string): ActivePlugin | undefined {
  return active.get(pluginId);
}

/**
 * What to record for a failed call of this background frame. One the host has
 * taken down doesn't count against the plugin, nor against the frame it runs
 * in now; one that closed by itself does.
 */
export function callError(pluginId: string, background: Pick<SandboxInstance, 'closed'>, err: unknown): unknown {
  return background.closed && active.get(pluginId)?.background !== background
    ? new HookFrameGoneError('The plugin was stopped while it was being asked', { cause: err })
    : err;
}

export function all(): ActivePlugin[] {
  return [...active.values()];
}

/**
 * Returns the cached, frozen list of plugins offering this slot, sorted by
 * `order`. The returned array is referentially stable until the active-plugin
 * set changes, so it is safe to pass to `useSyncExternalStore`.
 */
export function offersForSlot(slot: SlotName): readonly ResolvedSlotOffer[] {
  const cached = offersCache.get(slot);
  if (cached) return cached;
  const out: ResolvedSlotOffer[] = [];
  for (const entry of active.values()) {
    // A slot the plugin narrowed away for now (api.ui.setOfferedSlots) is not offered.
    if (!offersNow(entry.plugin.id, slot)) continue;
    for (const offer of entry.slotOffers) {
      if (offer.name === slot) {
        out.push({ pluginId: entry.plugin.id, order: offer.order, hasShouldShow: offer.hasShouldShow, ...(offer.fill ? { fill: true } : {}), ...(offer.startFolded ? { startFolded: true } : {}), ...(entry.failed ? { failed: true } : {}) });
      }
    }
  }
  out.sort((a, b) => a.order - b.order);
  const snapshot = out.length === 0 ? EMPTY : Object.freeze(out);
  offersCache.set(slot, snapshot);
  return snapshot;
}

// A plugin narrowed or widened its offers: every slot asks again.
subscribeSlotNarrowing(invalidate);

export const subscribe = listeners.subscribe;
