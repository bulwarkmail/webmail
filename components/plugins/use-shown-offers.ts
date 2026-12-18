'use client';

import { useEffect, useMemo, useState } from 'react';
import { get as getActivePlugin } from '@/lib/plugin-sandbox/registry';
import { slotPropsFor } from '@/lib/plugin-sandbox/permissions';
import { pluginDeviceType, useUIStore } from '@/stores/ui-store';
import type { SlotName } from '@/lib/plugin-types';

/**
 * The plugins whose offer of `slot` shows here: each one's shouldShow (asked
 * in its background frame with the props it may see, and the device type)
 * said yes, or it has none. Until a plugin answers its offer doesn't count,
 * so a button or menu entry never opens a panel that shows nothing.
 * `props`: keep it memoised; a new object asks again.
 */
export function useShownPluginIds(
  pluginOffers: readonly { pluginId: string; hasShouldShow: boolean }[],
  slot: SlotName,
  props: Record<string, unknown>,
): string[] {
  const [answers, setAnswers] = useState<Record<string, boolean>>({});
  const deviceType = useUIStore(pluginDeviceType);
  const key = pluginOffers.map((o) => `${o.pluginId}:${o.hasShouldShow ? 1 : 0}`).join(',');
  useEffect(() => {
    let live = true;
    for (const offer of pluginOffers) {
      const active = getActivePlugin(offer.pluginId);
      if (!offer.hasShouldShow || !active?.background?.evaluateShouldShow) {
        setAnswers((prev) => (prev[offer.pluginId] === true ? prev : { ...prev, [offer.pluginId]: true }));
        continue;
      }
      const seen = slotPropsFor(active.plugin, slot, props);
      active.background.evaluateShouldShow(slot, { deviceType, ...seen })
        .then((show) => { if (live) setAnswers((prev) => (prev[offer.pluginId] === show ? prev : { ...prev, [offer.pluginId]: show })); })
        .catch(() => { if (live) setAnswers((prev) => ({ ...prev, [offer.pluginId]: false })); });
    }
    return () => { live = false; };
    // The offers by their key; new props ask again (the plugin may decide by them).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, slot, props, deviceType]);
  return useMemo(() => pluginOffers.filter((o) => answers[o.pluginId] === true).map((o) => o.pluginId), [pluginOffers, answers]);
}
