/**
 * Remembered slot frame sizes: per plugin, per bundle hash, bounded, clamped
 * to the slot's limit, and gone with the plugin.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MAX_SLOT_HEIGHT_ENTRIES, forgetSlotHeights, rememberSlotSize, rememberedSlotSize } from '@/lib/plugin-sandbox/slot-heights';
import { MAX_SLOT_HEIGHT, MAX_TOP_BANNER_HEIGHT, clampSlotHeight } from '@/lib/plugin-sandbox/slot-layout';

beforeEach(() => localStorage.clear());

describe('remembered slot sizes', () => {
  it('keeps at most MAX_SLOT_HEIGHT_ENTRIES sizes per plugin, dropping the oldest', () => {
    for (let i = 0; i < MAX_SLOT_HEIGHT_ENTRIES + 5; i++) rememberSlotSize('p', 'h', 'email-banner', `desktop:${i}`, { height: 10 + i });
    expect(rememberedSlotSize('p', 'h', 'email-banner', 'desktop:0')).toBeNull();
    expect(rememberedSlotSize('p', 'h', 'email-banner', 'desktop:4')).toBeNull();
    expect(rememberedSlotSize('p', 'h', 'email-banner', 'desktop:5')).toEqual({ height: 15 });
    const stored = JSON.parse(localStorage.getItem('plugin-slot-heights:p')!) as { sizes: Record<string, unknown> };
    expect(Object.keys(stored.sizes)).toHaveLength(MAX_SLOT_HEIGHT_ENTRIES);
  });

  it('keeps a size used again', () => {
    rememberSlotSize('p', 'h', 'email-banner', 'desktop:first', { height: 1 });
    for (let i = 0; i < MAX_SLOT_HEIGHT_ENTRIES - 1; i++) rememberSlotSize('p', 'h', 'email-banner', `desktop:${i}`, { height: 10 });
    rememberSlotSize('p', 'h', 'email-banner', 'desktop:first', { height: 2 });
    rememberSlotSize('p', 'h', 'email-banner', 'desktop:new', { height: 3 });
    expect(rememberedSlotSize('p', 'h', 'email-banner', 'desktop:first')).toEqual({ height: 2 });
  });

  it('starts over with a new bundle', () => {
    rememberSlotSize('p', 'old', 'email-banner', 'desktop', { height: 40 });
    expect(rememberedSlotSize('p', 'new', 'email-banner', 'desktop')).toBeNull();
    rememberSlotSize('p', 'new', 'email-footer', 'desktop', { height: 50 });
    expect(rememberedSlotSize('p', 'old', 'email-banner', 'desktop')).toBeNull();
  });

  it('never keeps more than the slot may take', () => {
    rememberSlotSize('p', 'h', 'app-top-banner', 'desktop', { height: 5000 });
    expect(rememberedSlotSize('p', 'h', 'app-top-banner', 'desktop')).toEqual({ height: MAX_TOP_BANNER_HEIGHT });
    localStorage.setItem('plugin-slot-heights:p', JSON.stringify({ hash: 'h', sizes: { 'app-top-banner|desktop': [9999] } }));
    expect(rememberedSlotSize('p', 'h', 'app-top-banner', 'desktop')).toEqual({ height: MAX_TOP_BANNER_HEIGHT });
  });

  it('lets a settings or admin page grow past the limit of a part of the app', () => {
    // Long settings used to scroll inside a 2000 px frame, next to the page's scrollbar.
    for (const slot of ['settings-section', 'settings-page', 'admin-plugin-page', 'app-page']) {
      expect(clampSlotHeight(4447, slot)).toBe(4447);
    }
    expect(clampSlotHeight(4447, 'email-footer')).toBe(MAX_SLOT_HEIGHT);
  });

  it('forgets everything of a removed plugin', () => {
    rememberSlotSize('p', 'h', 'email-banner', 'desktop', { height: 40 });
    forgetSlotHeights('p');
    expect(localStorage.getItem('plugin-slot-heights:p')).toBeNull();
  });

  it('works on without storage', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    expect(() => rememberSlotSize('p', 'h', 'email-banner', 'desktop', { height: 40 })).not.toThrow();
    spy.mockRestore();
  });
});
