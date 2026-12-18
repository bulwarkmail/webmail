// How slot iframes are sized. Shared by the host (which sizes the iframe)
// and the sandbox runtime (which measures the plugin's content).

import { SLOT_CATALOG, type SlotSpec } from '../plugin-slot-catalog';
import type { SlotName } from '../plugin-types';

/**
 * Slots that sit in a row next to host controls (toolbars, attachment chips,
 * the event form's action row). Their iframe takes the plugin content's own
 * width; everything else fills the width of its container.
 */
export const INLINE_SLOTS: ReadonlySet<SlotName> = new Set<SlotName>(
  (Object.entries(SLOT_CATALOG) as [SlotName, SlotSpec][])
    .filter(([, spec]) => spec.kind === 'frame' && spec.inline)
    .map(([name]) => name),
);

export function isInlineSlot(slot: SlotName | string | null | undefined): boolean {
  return !!slot && INLINE_SLOTS.has(slot as SlotName);
}

/**
 * Tallest a slot iframe gets; content past this scrolls inside it, except in
 * an inline slot, whose frame never scrolls and cuts it off.
 */
export const MAX_SLOT_HEIGHT = 2000;
/**
 * The top banner sits above every page, in a column as tall as the window:
 * a few lines of text, like the app's own announcement bar, so the page and
 * its navigation always stay on screen.
 */
export const MAX_TOP_BANNER_HEIGHT = 120;
/** Banners in the reader and over the message list, so the message or the list stays in reach. */
export const MAX_BANNER_HEIGHT = 400;

/**
 * Slots that are a page, or a part of one, in a column that scrolls: a
 * plugin's settings and admin page, a plugin page that doesn't fill its
 * area. Their frames grow with long content instead of scrolling inside,
 * next to the page's own scrollbar.
 */
export const MAX_PAGE_SLOT_HEIGHT = 10_000;

/** A plugin's notice in the toasts' stack (api.ui.showNotice), so the page stays in sight. */
export const MAX_NOTICE_HEIGHT = 400;

/** Slots with another limit than MAX_SLOT_HEIGHT. */
const SLOT_HEIGHT_LIMITS: Partial<Record<SlotName, number>> = {
  'app-top-banner': MAX_TOP_BANNER_HEIGHT,
  'reader-header': MAX_BANNER_HEIGHT,
  'reader-below-subject': MAX_BANNER_HEIGHT,
  'email-banner': MAX_BANNER_HEIGHT,
  'reader-above-quote': MAX_BANNER_HEIGHT,
  'message-list-header': MAX_BANNER_HEIGHT,
  'plugin-notice': MAX_NOTICE_HEIGHT,
  'settings-section': MAX_PAGE_SLOT_HEIGHT,
  'settings-page': MAX_PAGE_SLOT_HEIGHT,
  'admin-plugin-page': MAX_PAGE_SLOT_HEIGHT,
  'app-page': MAX_PAGE_SLOT_HEIGHT,
};

/** Tallest the frame of `slot` gets. */
export function maxSlotHeight(slot?: SlotName | string | null): number {
  return slot && Object.prototype.hasOwnProperty.call(SLOT_HEIGHT_LIMITS, slot)
    ? SLOT_HEIGHT_LIMITS[slot as SlotName] ?? MAX_SLOT_HEIGHT
    : MAX_SLOT_HEIGHT;
}

/**
 * Widest an inline slot gets, so one plugin can't push the host's buttons off
 * screen. Content past it is cut off, not scrolled.
 */
export const MAX_INLINE_SLOT_WIDTH = 480;

function clamp(value: unknown, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(max, Math.max(0, Math.ceil(value)));
}

/**
 * A reported height the host can use, at most the limit of `slot`, or null
 * for garbage (NaN, strings).
 */
export function clampSlotHeight(height: unknown, slot?: SlotName | string | null): number | null {
  return clamp(height, maxSlotHeight(slot));
}

export function clampSlotWidth(width: unknown): number | null {
  return clamp(width, MAX_INLINE_SLOT_WIDTH);
}

/**
 * Panel slots whose frame may fill the panel (`slots[name].fill = true`):
 * the plugin's root is then as tall as the panel and scrolls inside, so it
 * can pin controls at the bottom, like a chat input. Elsewhere a frame grows
 * with its content.
 */
export const FILLABLE_SLOTS: readonly string[] = ['composer-sidebar', 'composer-sidebar-right', 'email-detail-sidebar', 'side-panel', 'app-side-panel', 'app-page', 'calendar-task-view', 'plugin-dialog', 'plugin-notice'];

export function isFillableSlot(slot: string): boolean {
  return FILLABLE_SLOTS.includes(slot);
}

/**
 * What a frame slot is, for the frame's name ("Parcels: Message banner"):
 * a key of the plugin_frames strings. Null for a slot with no frame.
 */
const SLOT_PURPOSE: Record<string, string> = {
  'app-top-banner': 'banner',
  'plugin-dialog': 'dialog',
  'plugin-notice': 'notice',
  'app-side-panel': 'panel', 'side-panel': 'panel', 'email-detail-sidebar': 'panel', 'composer-sidebar': 'panel', 'composer-sidebar-right': 'panel',
  'navigation-rail-bottom': 'sidebar', 'sidebar-widget': 'sidebar', 'sidebar-section': 'sidebar', 'sidebar-section-actions': 'sidebar',
  'app-page': 'page',
  'message-list-header': 'list_banner',
  'message-list-empty': 'empty_list',
  'context-menu-email': 'menu',
  'toolbar-actions': 'toolbar', 'composer-toolbar': 'toolbar', 'composer-attachment-source': 'toolbar', 'attachment-actions': 'toolbar', 'calendar-event-actions': 'toolbar',
  'reader-header': 'message_banner', 'reader-below-subject': 'message_banner', 'email-banner': 'message_banner', 'reader-above-quote': 'message_banner', 'thread-summary': 'message_banner',
  'email-footer': 'message_footer',
  'email-details-section': 'message_details',
  'composer-above-body': 'composer', 'composer-below-body': 'composer',
  'calendar-event-detail': 'event', 'calendar-event-form': 'event',
  'contact-cryptokeys': 'contact', 'contact-detail-section': 'contact',
  'task-detail-section': 'tasks', 'calendar-task-view': 'tasks',
  'file-preview-section': 'file_preview',
  'settings-section': 'settings', 'settings-page': 'settings',
  'admin-plugin-page': 'admin',
};

export function slotPurposeKey(slot: string): string | null {
  return Object.prototype.hasOwnProperty.call(SLOT_PURPOSE, slot) ? SLOT_PURPOSE[slot] : null;
}

/**
 * Slots that fill a page or a panel and get the host's layout as props:
 * deviceType ("mobile" | "tablet" | "desktop") and hostShowsTitle (the
 * host's own header shows the page's or panel's title, so the plugin's
 * PageHeader leaves it out).
 */
const HOST_LAYOUT_SLOTS: ReadonlySet<string> = new Set(['app-page', 'side-panel', 'app-side-panel', 'email-detail-sidebar', 'composer-sidebar', 'composer-sidebar-right']);

export function getsHostLayout(slot: string): boolean {
  return HOST_LAYOUT_SLOTS.has(slot);
}
