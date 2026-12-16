// The last height of each plugin slot frame, so the host can give the frame's
// place that height from the first paint, before the frame has started.
// Without it every frame mounted at 0 px and pushed the page down when its
// content arrived.
//
// Kept per plugin in localStorage (`plugin-slot-heights:<id>`) next to the
// remembered slot offers (loader.ts), and only for the bundle hash it was
// measured with: a new bundle starts over. Each record holds at most
// MAX_ENTRIES sizes (the latest kept), keyed by slot and the kind of place the
// slot is in (the layout's device type, plus what the caller adds: the page of
// an app-page slot). Only numbers the host measured itself are stored, clamped
// to the slot's limit. Removed with the plugin (forgetSlotHeights).

import { MAX_INLINE_SLOT_WIDTH, maxSlotHeight } from './slot-layout';
import { forgetSlotUse, noteSlotUsed } from './slot-use';

const PREFIX = 'plugin-slot-heights:';
/** Sizes kept per plugin; the oldest goes first. */
export const MAX_SLOT_HEIGHT_ENTRIES = 32;
/** Longest key part a caller may add (a page id). */
const MAX_KIND_LENGTH = 64;

export interface RememberedSize {
  height: number;
  /** Inline slots only: the frame's width. */
  width?: number;
}

interface HeightRecord {
  hash: string;
  /** `<slot>|<kind>` → [height, width?], oldest first. */
  sizes: Record<string, [number, number?]>;
}

function keyOf(slot: string, kind: string): string {
  return `${slot}|${kind.slice(0, MAX_KIND_LENGTH)}`;
}

function read(pluginId: string, hash: string): HeightRecord | null {
  try {
    const raw = localStorage.getItem(PREFIX + pluginId);
    if (!raw) return null;
    const rec = JSON.parse(raw) as Partial<HeightRecord>;
    if (rec.hash !== hash || !rec.sizes || typeof rec.sizes !== 'object') return null;
    return { hash, sizes: rec.sizes };
  } catch {
    return null;
  }
}

function whole(value: unknown, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(max, Math.max(0, Math.round(value)));
}

/** The size this slot had the last time, for the same bundle, or null. */
export function rememberedSlotSize(pluginId: string, hash: string | undefined, slot: string, kind: string): RememberedSize | null {
  if (!hash || typeof localStorage === 'undefined') return null;
  const entry = read(pluginId, hash)?.sizes[keyOf(slot, kind)];
  if (!Array.isArray(entry)) return null;
  const height = whole(entry[0], maxSlotHeight(slot));
  if (height === null) return null;
  const width = whole(entry[1], MAX_INLINE_SLOT_WIDTH);
  return width === null ? { height } : { height, width };
}

/** Keep the size the slot settled at, for the next time it is drawn. */
export function rememberSlotSize(pluginId: string, hash: string | undefined, slot: string, kind: string, size: RememberedSize): void {
  if (!hash || typeof localStorage === 'undefined') return;
  const height = whole(size.height, maxSlotHeight(slot));
  if (height === null) return;
  if (height > 0) noteSlotUsed(pluginId, slot, kind);
  const width = size.width === undefined ? null : whole(size.width, MAX_INLINE_SLOT_WIDTH);
  const rec = read(pluginId, hash) ?? { hash, sizes: {} };
  const key = keyOf(slot, kind);
  const prev = rec.sizes[key];
  if (Array.isArray(prev) && prev[0] === height && (prev[1] ?? null) === width) return;
  delete rec.sizes[key];
  rec.sizes[key] = width === null ? [height] : [height, width];
  const keys = Object.keys(rec.sizes);
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_SLOT_HEIGHT_ENTRIES))) delete rec.sizes[old];
  try {
    localStorage.setItem(PREFIX + pluginId, JSON.stringify(rec));
  } catch {
    // Storage blocked or full: the frame just starts without a reserved height.
  }
}

/** Forget a plugin's sizes (it was removed). */
export function forgetSlotHeights(pluginId: string): void {
  try { localStorage.removeItem(PREFIX + pluginId); } catch { /* ignore */ }
  forgetSlotUse(pluginId);
}
