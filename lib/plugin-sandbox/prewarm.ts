// Plugin frames started ahead of need. Once the plugins have started and the
// page is idle, the frames of the reader's slots (and then the composer's)
// start one at a time into the host's lot of kept frames (frame-keeper.ts),
// without their components mounted. The first message opened takes them
// from there and draws its banners with the body, where every frame used to
// boot after the click.
//
// Only frames that are likely to show: a slot whose frame drew nothing the
// last time here, or whose plugin's shouldShow didn't say yes the last times,
// isn't started. No more than the lot holds. A frame started this way gets
// no props, no callbacks and no answers to API calls until it is taken (it
// is parked from its start).

import { all as activePlugins, type ActivePlugin } from './registry';
import { keepKey, keptFramesLimit, keptFramesOf, keptFrameCount, prewarmFrame } from './frame-keeper';
import { queueBackgroundStart } from './frame-start-queue';
import { loadHostBridge } from './load-host-bridge';
import { rememberedSlotSize } from './slot-heights';
import { likelyShown } from './should-show-memory';
import { pluginDeviceType, useUIStore } from '@/stores/ui-store';
import type { SlotName } from '../plugin-types';

/** The slots started ahead of need, in this order; the reader's toolbar row only on a desktop. */
const READER_SLOTS: SlotName[] = ['reader-header', 'reader-below-subject', 'email-banner', 'email-footer'];
const DESKTOP_READER_SLOTS: SlotName[] = ['toolbar-actions'];
const COMPOSER_SLOTS: SlotName[] = ['composer-above-body', 'composer-below-body', 'composer-toolbar'];

let started = false;

function wanted(active: ActivePlugin, slot: SlotName, kind: string): boolean {
  if (active.failed) return false;
  const offer = active.slotOffers.find((o) => o.name === slot);
  if (!offer || offer.fill) return false;
  const size = rememberedSlotSize(active.plugin.id, active.bundleHash, slot, kind);
  if (size && size.height === 0) return false;
  if (offer.hasShouldShow && !likelyShown(active.plugin.id, active.bundleHash, slot, kind)) return false;
  return keptFramesOf(keepKey(active.plugin.id, active.bundleHash, active.tier, slot, false)) === 0;
}

/** Start the frames the reader and the composer will likely want, once per page load. */
export function prewarmFrames(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  const kind = pluginDeviceType(useUIStore.getState());
  const slots = [...READER_SLOTS, ...(kind === 'desktop' ? DESKTOP_READER_SLOTS : []), ...COMPOSER_SLOTS];
  const locale = (globalThis as unknown as { __APP_LOCALE__?: string }).__APP_LOCALE__ ?? 'en';
  let planned = keptFrameCount();
  for (const slot of slots) {
    for (const active of activePlugins()) {
      if (planned >= keptFramesLimit()) return;
      if (!wanted(active, slot, kind)) continue;
      planned++;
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
