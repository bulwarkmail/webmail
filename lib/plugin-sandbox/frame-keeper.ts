// Slot frames kept between uses. A plugin's slot frame that leaves the page
// (the phone's conversation closes, the composer closes, the event details
// close, a banner's shouldShow says no for the next message) used to be
// destroyed, and the next message booted a new one: 300 ms to 1 s of the
// main thread per frame on a desktop, several seconds on a phone, while the
// message body rendered.
//
// Now the frame moves into a hidden lot instead, with the plugin's component
// unmounted inside it, and the next slot of the same plugin, slot and kind
// takes it back and mounts the component again with its own props. Moving
// keeps the frame's document only with `Element.moveBefore` (Chromium 133 and
// later); where the browser has no such move, frames are destroyed as before.
//
// What a kept frame can reach while it waits in the lot (host-bridge.ts
// SandboxInstance.park): no props (the runtime drops them and unmounts the
// component), no callbacks of the surface it was on, no event streams, no
// answers to API calls (held until it is shown again, dropped with it), no
// focus or input (the lot is inert and hidden). It still hears what every
// frame of the plugin hears: theme, language, settings, its own storage and
// config changes.
//
// Limits: at most KEPT_FRAMES (KEPT_FRAMES_PHONE on a phone) wait in the lot,
// the least recently parked go first (a spare copy of a kind before
// them); none for a plugin that stops running or
// changes its bundle; all are dropped when the tab stays hidden for
// HIDDEN_DROP_MS.

import { get as getActivePlugin, subscribe as subscribeRegistry } from './registry';
import { onForgetPluginAccount } from './storage-scope';
import type { SandboxInstance } from './host-bridge';
import { pluginDeviceType, useUIStore } from '@/stores/ui-store';

/** Frames kept in the lot on a desktop or tablet. */
export const KEPT_FRAMES = 24;
/** Frames kept in the lot on a phone. */
export const KEPT_FRAMES_PHONE = 12;
/** A tab hidden this long drops its kept frames. */
export const HIDDEN_DROP_MS = 5 * 60_000;

/** The part of a kept frame the keeper uses (SandboxInstance). */
export type KeepableFrame = Pick<SandboxInstance, 'iframe' | 'pluginId' | 'destroy' | 'park' | 'closed'>;

interface Kept {
  key: string;
  pluginId: string;
  bundleHash: string | undefined;
  frame: KeepableFrame;
  /** The frame's width style before it was parked. */
  width: string;
}

const lot: Kept[] = [];
let lotElement: HTMLElement | null = null;
let watching = false;
let hiddenTimer: ReturnType<typeof setTimeout> | null = null;

type MoveBefore = (node: Node, child: Node | null) => void;

/** Whether this browser moves a frame without reloading it. */
export function canKeepFrames(): boolean {
  return typeof Element !== 'undefined' && typeof (Element.prototype as unknown as { moveBefore?: unknown }).moveBefore === 'function';
}

/** What a kept frame must match to be used again: plugin, bundle, tier, slot, whether it fills its panel, and the account it is for when its place names one. */
export function keepKey(pluginId: string, bundleHash: string | undefined, tier: string, slot: string, fill: boolean, account?: string | null): string {
  return [pluginId, bundleHash ?? '', tier, slot, fill ? 'fill' : 'flow', account ?? ''].join('\n');
}

function move(parent: Element, node: Element): boolean {
  try {
    (parent as unknown as { moveBefore: MoveBefore }).moveBefore(node, null);
    return true;
  } catch {
    return false;
  }
}

function ensureLot(): HTMLElement {
  if (lotElement?.isConnected) return lotElement;
  const el = document.createElement('div');
  el.dataset.pluginFrameLot = '';
  el.setAttribute('aria-hidden', 'true');
  el.inert = true;
  // Out of sight, out of layout and out of the Tab order. Hidden frames are
  // not rendered, so a frame in the lot costs no paint.
  el.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none;contain:strict';
  document.body.appendChild(el);
  lotElement = el;
  watch();
  return el;
}

function watch(): void {
  if (watching) return;
  watching = true;
  // A plugin turned off, failed or updated: its kept frames go.
  subscribeRegistry(() => {
    for (const kept of [...lot]) {
      const active = getActivePlugin(kept.pluginId);
      if (!active || active.failed || active.bundleHash !== kept.bundleHash) drop(kept);
    }
  });
  // A sign-out (of one account or all) or a wipe: no frame that showed the
  // account's mail waits for the next one (its realm keeps what the plugin
  // kept in module scope).
  onForgetPluginAccount(() => dropKeptFrames());
  document.addEventListener('visibilitychange', () => {
    if (hiddenTimer) clearTimeout(hiddenTimer);
    hiddenTimer = null;
    if (document.visibilityState === 'hidden') hiddenTimer = setTimeout(() => dropKeptFrames(), HIDDEN_DROP_MS);
  });
}

function drop(kept: Kept): void {
  const i = lot.indexOf(kept);
  if (i >= 0) lot.splice(i, 1);
  try { kept.frame.destroy(); } catch { /* gone already */ }
}

/**
 * Over the limit, the least recently parked frame goes, a second copy of a
 * kind first (a thread with two open messages parks two of each): one frame
 * of every kind is worth more than two of one.
 */
function trim(): void {
  const cap = keptFramesLimit();
  while (lot.length > cap) {
    const spare = lot.find((kept, i) => lot.some((other, j) => j > i && other.key === kept.key));
    drop(spare ?? lot[0]);
  }
}

/**
 * Keep a frame that leaves the page: it moves into the lot, with its
 * component unmounted. Call before its place is taken out of the page (the
 * frame must still be in the document). False when it can't be kept; the
 * caller destroys it then.
 */
export function parkFrame(key: string, frame: KeepableFrame): boolean {
  if (!canKeepFrames() || frame.closed || !frame.iframe.isConnected) return false;
  const active = getActivePlugin(frame.pluginId);
  if (!active || active.failed) return false;
  // Kept at its width, so the frame doesn't lay out again at 0 px in the lot.
  const width = frame.iframe.style.width;
  if (width === '100%') {
    const w = frame.iframe.getBoundingClientRect().width;
    if (w > 0) frame.iframe.style.width = `${Math.round(w)}px`;
  }
  if (!move(ensureLot(), frame.iframe)) {
    frame.iframe.style.width = width;
    return false;
  }
  frame.park();
  lot.push({ key, pluginId: frame.pluginId, bundleHash: active.bundleHash, frame, width });
  trim();
  return true;
}

/**
 * A kept frame for this key, moved into `into`; null when none is kept. The
 * frame stays hidden until it has drawn the props it is given next
 * (SandboxInstance.reuse).
 */
export function takeFrame<T extends KeepableFrame = SandboxInstance>(key: string, into: HTMLElement): T | null {
  if (!into.isConnected) return null;
  for (let i = lot.length - 1; i >= 0; i--) {
    const kept = lot[i];
    if (kept.key !== key) continue;
    lot.splice(i, 1);
    if (kept.frame.closed) continue;
    kept.frame.iframe.style.width = kept.width;
    if (!move(into, kept.frame.iframe)) {
      drop(kept);
      return null;
    }
    return kept.frame as T;
  }
  return null;
}

/** The lot's limit on this device. */
export function keptFramesLimit(): number {
  return pluginDeviceType(useUIStore.getState()) === 'mobile' ? KEPT_FRAMES_PHONE : KEPT_FRAMES;
}

/** How many frames of this key wait in the lot (or are starting into it). */
export function keptFramesOf(key: string): number {
  return lot.filter((kept) => kept.key === key).length + (starting.get(key) ?? 0);
}

/** Frames starting into the lot, per key. */
const starting = new Map<string, number>();

/**
 * Start a frame ahead of need straight into the lot (SlotInit.parked): the
 * plugin's code runs, its component doesn't mount. Once started it waits
 * there like a kept frame, for the first place of its kind. `create` makes
 * the frame in the container it is given. Resolves when it is in the lot (or
 * gave up).
 */
export async function prewarmFrame(key: string, pluginId: string, create: (container: HTMLElement) => KeepableFrame & { initPromise: Promise<unknown> }): Promise<void> {
  if (!canKeepFrames() || typeof document === 'undefined') return;
  if (lot.length + [...starting.values()].reduce((a, b) => a + b, 0) >= keptFramesLimit()) return;
  const active = getActivePlugin(pluginId);
  if (!active || active.failed) return;
  starting.set(key, (starting.get(key) ?? 0) + 1);
  let frame: (KeepableFrame & { initPromise: Promise<unknown> }) | null = null;
  try {
    frame = create(ensureLot());
    const width = frame.iframe.style.width;
    // Laid out at a likely width while it waits, not at the lot's 0 px.
    if (width === '100%') frame.iframe.style.width = `${PREWARM_WIDTH}px`;
    await frame.initPromise;
    const still = getActivePlugin(pluginId);
    if (!still || still.failed || still.bundleHash !== active.bundleHash || frame.closed) {
      frame.destroy();
      return;
    }
    lot.push({ key, pluginId, bundleHash: active.bundleHash, frame, width });
    trim();
  } catch {
    try { frame?.destroy(); } catch { /* gone */ }
  } finally {
    const n = (starting.get(key) ?? 1) - 1;
    if (n > 0) starting.set(key, n);
    else starting.delete(key);
  }
}

/** The width a frame started ahead of need is laid out at in the lot. */
const PREWARM_WIDTH = 640;

/** Destroy kept frames: one plugin's, or all. */
export function dropKeptFrames(pluginId?: string): void {
  for (const kept of [...lot]) if (pluginId === undefined || kept.pluginId === pluginId) drop(kept);
}

/** How many frames wait in the lot; for tests and the perf probes. */
export function keptFrameCount(): number {
  return lot.length;
}
