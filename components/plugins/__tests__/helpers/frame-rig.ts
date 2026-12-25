import { vi } from 'vitest';
import type { InstalledPlugin } from '@/lib/plugin-types';

/**
 * Plugins whose slots get a bare iframe instead of a sandbox, for `vi.mock`:
 *
 *   vi.mock('@/lib/plugin-sandbox/registry', async () => (await import('./helpers/frame-rig')).registry());
 *   vi.mock('@/lib/plugin-sandbox/host-bridge', async () => (await import('./helpers/frame-rig')).hostBridge());
 *
 * Import nothing here that loads those modules: the factory would wait for itself.
 */
export type SlotOptions = { plugin: InstalledPlugin; slot: string; hostContainer: HTMLElement; onFloatingDropdown: (msg: Record<string, unknown>) => void; onResize: (h: number) => void };
export type FakeInstance = { sendFloatingDropdownEvent: ReturnType<typeof vi.fn> };

/** The running plugins, by id. Each offers every slot the tests draw. */
export const plugins = new Map<string, InstalledPlugin>();
const slotOffers = ['app-top-banner', 'reader-header', 'email-banner', 'plugin-dialog'].map((name) => ({ name, hasShouldShow: false, order: 100 }));

export function registry(tier = 'untrusted') {
  const none: never[] = [];
  return {
    get: (id: string) => {
      const plugin = plugins.get(id);
      return plugin && { plugin, code: '', tier, background: { evaluateShouldShow: async () => true }, slotOffers };
    },
    // The page's other slots and the phone panel views beside the dialogs offer nothing.
    offersForSlot: () => none,
    subscribe: () => () => {},
  };
}

export const createSlotInstance = vi.fn((opts: SlotOptions) => {
  // The real instance puts its iframe into the container; a dropdown is placed from its rect.
  opts.hostContainer.appendChild(document.createElement('iframe'));
  return { destroy: vi.fn(), updateProps: vi.fn(), setTheme: vi.fn(), sendFloatingDropdownEvent: vi.fn(), initPromise: Promise.resolve() };
});
export const hostBridge = () => ({ createSlotInstance });
