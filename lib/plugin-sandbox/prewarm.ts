// Plugin frames started ahead of need. Once the plugins have started and the
// page is idle, the frames of the reader's slots (and then the composer's)
// start one at a time into the host's lot of kept frames (frame-keeper.ts),
// without their components mounted. The first message opened takes them
// from there and draws its banners with the body, where every frame used to
// boot after the click.
//
// Only frames the user will likely see: a slot that drew something on this
// device kind in one of the user's last page loads (slot-use.ts), and not one
// whose frame drew nothing the last time or whose plugin's shouldShow said no
// the last times. A frame started this way gets no props, no callbacks and no
// answers to API calls until it is taken (it is parked from its start).
//
// Each such frame costs memory (2-3 MB of JS heap and its document) and main
// thread time at idle, so how many depends on the device (prewarmBudget):
// none on phones, on devices with little memory or few cores and with
// data saving on; a few elsewhere.

import { all as activePlugins, type ActivePlugin } from './registry';
import { keepKey, keptFramesLimit, keptFramesOf, keptFrameCount, prewarmFrame } from './frame-keeper';
import { queueBackgroundStart } from './frame-start-queue';
import { loadHostBridge } from './load-host-bridge';
import { rememberedSlotSize } from './slot-heights';
import { slotUsedRecently } from './slot-use';
import { likelyHidden } from './should-show-memory';
import { pluginDeviceType, useUIStore } from '@/stores/ui-store';
import type { SlotName } from '../plugin-types';

/** Frames started ahead of need on a desktop with at least 8 GB and 8 cores. */
export const PREWARM_MAX = 6;
/** On a tablet or a smaller desktop (4-8 GB or 4-7 cores). */
export const PREWARM_SMALL = 3;

interface DeviceHints {
  deviceMemory?: number;
  hardwareConcurrency?: number;
  connection?: { saveData?: boolean };
}

/** How many frames this device starts ahead of need. */
export function prewarmBudget(kind: string, nav: DeviceHints | undefined = typeof navigator === 'undefined' ? undefined : navigator as DeviceHints): number {
  if (kind === 'mobile' || !nav) return 0;
  if (nav.connection?.saveData) return 0;
  const memory = typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null;
  const cores = typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : null;
  if ((memory !== null && memory < 4) || (cores !== null && cores < 4)) return 0;
  if (kind === 'tablet' || (memory !== null && memory < 8) || (cores !== null && cores < 8)) return PREWARM_SMALL;
  return PREWARM_MAX;
}

/** The slots started ahead of need, in this order; the reader's toolbar row only on a desktop. */
const READER_SLOTS: SlotName[] = ['reader-header', 'reader-below-subject', 'email-banner', 'email-footer'];
const DESKTOP_READER_SLOTS: SlotName[] = ['toolbar-actions'];
const COMPOSER_SLOTS: SlotName[] = ['composer-above-body', 'composer-below-body', 'composer-toolbar'];

let started = false;

function wanted(active: ActivePlugin, slot: SlotName, kind: string): boolean {
  if (active.failed) return false;
  const offer = active.slotOffers.find((o) => o.name === slot);
  if (!offer || offer.fill) return false;
  if (!slotUsedRecently(active.plugin.id, slot, kind)) return false;
  const size = rememberedSlotSize(active.plugin.id, active.bundleHash, slot, kind);
  if (size && size.height === 0) return false;
  if (offer.hasShouldShow && likelyHidden(active.plugin.id, active.bundleHash, slot, kind)) return false;
  return keptFramesOf(keepKey(active.plugin.id, active.bundleHash, active.tier, slot, false)) === 0;
}

/** Start the frames the reader and the composer will likely want, once per page load. */
export function prewarmFrames(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  const kind = pluginDeviceType(useUIStore.getState());
  const slots = [...READER_SLOTS, ...(kind === 'desktop' ? DESKTOP_READER_SLOTS : []), ...COMPOSER_SLOTS];
  const locale = (globalThis as unknown as { __APP_LOCALE__?: string }).__APP_LOCALE__ ?? 'en';
  const budget = prewarmBudget(kind);
  let planned = keptFrameCount();
  let count = 0;
  for (const slot of slots) {
    for (const active of activePlugins()) {
      if (planned >= keptFramesLimit() || count >= budget) return;
      if (!wanted(active, slot, kind)) continue;
      planned++;
      count++;
      const key = keepKey(active.plugin.id, active.bundleHash, active.tier, slot, false);
      queueBackgroundStart(async () => {
        const { createSlotInstance } = await loadHostBridge();
        const now = activePlugins().find((a) => a.plugin.id === active.plugin.id);
        if (!now || !wanted(now, slot, kind)) return;
        await prewarmFrame(key, now.plugin.id, (container) => createSlotInstance({
          plugin: now.plugin,
          slot,
          code: now.code,
          codeSignatures: now.codeSignatures,
          locale,
          tier: now.tier,
          extraProps: {},
          parked: true,
          hostContainer: container,
          onResize: () => {},
        }));
      });
    }
  }
}

/** For tests: start again on the next call. */
export function resetPrewarm(): void {
  started = false;
}
