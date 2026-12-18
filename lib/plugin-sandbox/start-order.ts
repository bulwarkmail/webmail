// Which plugins start with the app and which when they are first needed.
//
// Every plugin used to start at once after sign-in: 31 background frames
// booting together on one thread, the first done seconds after the mail list,
// the sidebar sections and banners among the last. Now a plugin whose last
// start showed it is only needed around a message (it offered only slots of
// the reader, the composer, the calendar, contacts or files, and registered
// only hooks that fire when a message is opened) starts later: when the
// page is idle after the others, or as soon as a message opens. Its slot
// frames start with it from the remembered offers, and the loader hands it
// the message that is open (onEmailOpen) once it is up. Anything else starts
// with the app: a plugin seen for the first time, one with a part of its own
// on every page (a sidebar section, a top banner, a list header, a page), or
// one with a hook on the list, new mail, sending, settings and the rest.
//
// Within the plugins that start with the app, those with a part on every
// page go first, a few at a time (startPlugins); then those that draw in the
// reader (a reader slot, reader notices or detail rows), so the first message
// opened doesn't pay for their start, the ones that gave notices for the most
// messages lately first; then the rest.

import type { InstalledPlugin } from '@/lib/plugin-types';
import { slotSpec } from '@/lib/plugin-slot-catalog';
import { rememberedHooks } from '@/lib/plugin-send-guards';
import { SLOT_OFFERS_PREFIX } from './host-keys';
import { readAccountRecord } from './account-records';

/** Hooks that draw in the reader: a plugin with one starts right after the list. */
const READER_HOOKS = new Set(['onReaderNotices', 'onEmailDetailRows']);

/** Slots of these areas are drawn only around a message, an event, a contact or a file. */
const ON_DEMAND_AREAS = new Set(['reader', 'composer', 'calendar', 'contacts', 'files']);
/**
 * Hooks a plugin that starts late still gets in time: onEmailOpen is handed
 * the open message once the plugin is up; the others fire on later steps of
 * reading, and onAction and shortcuts on a click or a key.
 */
const ON_DEMAND_HOOKS = new Set(['onEmailOpen', 'onEmailClose', 'onThreadExpand', 'onEmailContentRender', 'onAction']);

const normalHash = (hash: string | null | undefined) => (hash ?? '').replace(/^"|"$/g, '').trim().toLowerCase();

function rememberedSlots(plugin: Pick<InstalledPlugin, 'id' | 'bundleHash'>): string[] | null {
  try {
    const raw = localStorage.getItem(SLOT_OFFERS_PREFIX + plugin.id);
    if (!raw) return null;
    const rec = JSON.parse(raw) as { hash?: unknown; slots?: unknown };
    if (!plugin.bundleHash || rec.hash !== normalHash(plugin.bundleHash) || !Array.isArray(rec.slots)) return null;
    return rec.slots.map((s) => (s && typeof s === 'object' ? (s as { name?: unknown }).name : null)).filter((n): n is string => typeof n === 'string');
  } catch {
    return null;
  }
}

export type StartNeed = 'page' | 'reader' | 'app' | 'demand';

/**
 * 'page': a part on every page, starts first. 'reader': draws in the reader,
 * starts next. 'app': starts with the app. 'demand': starts when a message
 * opens or the page is idle.
 */
export function startNeed(plugin: Pick<InstalledPlugin, 'id' | 'version' | 'bundleHash'>): StartNeed {
  const slots = rememberedSlots(plugin);
  const hooks = rememberedHooks(plugin);
  if (slots === null || hooks === null) return 'app';
  if (slots.some((s) => !ON_DEMAND_AREAS.has(slotSpec(s)?.area ?? ''))) return 'page';
  if (slots.some((s) => slotSpec(s)?.area === 'reader') || hooks.some((h) => READER_HOOKS.has(h))) return 'reader';
  if (hooks.some((h) => !h.startsWith('shortcut:') && !ON_DEMAND_HOOKS.has(h))) return 'app';
  return 'demand';
}

/**
 * How many messages the plugin gave notices for lately, as kept for the
 * account signed in now (reader-notices.ts), for the same bundle; 0 if none.
 */
export function noticeMessagesLately(plugin: Pick<InstalledPlugin, 'id' | 'bundleHash'>): number {
  try {
    const raw = readAccountRecord(plugin.id, 'reader-notices');
    const rec = raw ? JSON.parse(raw) as { hash?: unknown; messages?: unknown } : null;
    if (!rec || rec.hash !== normalHash(plugin.bundleHash) || !Array.isArray(rec.messages)) return 0;
    return rec.messages.length;
  } catch {
    return 0;
  }
}

/** The plugins that draw in the reader, the one that gave notices for the most messages lately first. */
export function byNoticesLately<T extends Pick<InstalledPlugin, 'id' | 'bundleHash'>>(plugins: readonly T[]): T[] {
  const count = new Map(plugins.map((p) => [p.id, noticeMessagesLately(p)]));
  return plugins.map((p, i) => ({ p, i })).sort((a, b) => count.get(b.p.id)! - count.get(a.p.id)! || a.i - b.i).map(({ p }) => p);
}

/**
 * Background frames booting at once while the app starts (half on a phone).
 * Fewer made the whole start slower: much of a frame's start is waiting for
 * its files, which the others fill.
 */
export const STARTS_AT_ONCE = 8;
/** The next start goes after this even when the ones before aren't up yet. */
export const START_STEP_MS = 1500;

/**
 * Start plugins a few at a time, in the order given: the next when one is
 * up, or after START_STEP_MS. Resolves when every start has settled.
 */
export async function startPlugins<T>(plugins: readonly T[], start: (plugin: T) => Promise<unknown>, atOnce = STARTS_AT_ONCE): Promise<void> {
  const all: Promise<unknown>[] = [];
  let next = 0;
  await new Promise<void>((resolve) => {
    let running = 0;
    const pump = () => {
      while (running < atOnce && next < plugins.length) {
        const plugin = plugins[next++];
        const run = Promise.resolve().then(() => start(plugin)).catch(() => {});
        all.push(run);
        running++;
        let freed = false;
        const free = () => {
          if (freed) return;
          freed = true;
          running--;
          pump();
        };
        const timer = setTimeout(free, START_STEP_MS);
        void run.then(() => { clearTimeout(timer); free(); });
      }
      if (next >= plugins.length) resolve();
    };
    pump();
  });
  await Promise.allSettled(all);
}
