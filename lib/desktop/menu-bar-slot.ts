import { create } from 'zustand';
import { MENU_BAR_ATTRIBUTE } from './boot';

/**
 * The place in the bar above the tabs that takes the desktop app's menu bar
 * (components/layout/window-menu-bar.tsx). Null: the menu bar has a row of its own.
 */
export const useMenuBarSlot = create<{ element: HTMLElement | null }>(() => ({ element: null }));

export function setMenuBarSlot(element: HTMLElement | null): void {
  // The start script made room for an always-shown menu bar, which now goes in here.
  if (element) document.documentElement.removeAttribute(MENU_BAR_ATTRIBUTE);
  useMenuBarSlot.setState({ element });
}
