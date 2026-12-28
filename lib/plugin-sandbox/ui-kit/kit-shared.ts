// Helpers the kit's parts share. Not part of the kit's API: index.ts hands
// plugins only what components.tsx and the part files export as components.

import { TOUCH_HIT_AREA } from '@/components/ui/button';

/**
 * 44 px to hit on a touch screen, and with a mouse when the user turned
 * Large targets on (the frame's <html> carries the setting, runtime.tsx
 * applyHostTheme), drawn the same size: the app Button's TOUCH_HIT_AREA.
 */
export const KIT_HIT_AREA = TOUCH_HIT_AREA;

/** Whether a link may leave the frame: web addresses only. */
export function isOpenableHref(href: unknown): href is string {
  if (typeof href !== 'string') return false;
  try {
    const url = new URL(href);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/** The app's regional settings as the runtime mirrors them into the frame (runtime.tsx applyLocale). */
export interface KitRegional {
  locale: string;
  dateLocale: string;
  hour12: boolean;
  firstDayOfWeek: 0 | 1 | 6;
  /** The zone the app shows times in; unset, the browser's. */
  timeZone?: string;
}

export function kitRegional(): KitRegional {
  const g = globalThis as unknown as { __PLUGIN_REGIONAL__?: Partial<KitRegional>; __PLUGIN_LOCALE__?: string };
  const r = g.__PLUGIN_REGIONAL__ ?? {};
  const locale = r.locale || g.__PLUGIN_LOCALE__ || 'en';
  return {
    locale,
    dateLocale: r.dateLocale || locale,
    hour12: r.hour12 === true,
    firstDayOfWeek: r.firstDayOfWeek === 0 || r.firstDayOfWeek === 6 ? r.firstDayOfWeek : 1,
    timeZone: r.timeZone,
  };
}
