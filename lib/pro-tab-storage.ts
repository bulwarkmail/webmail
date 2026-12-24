import type { StateStorage } from 'zustand/middleware';

/** Under which browser storage keeps the Pro shell's open tabs. The boot script reads it too. */
export const PRO_TABS_KEY = 'pro-tabs';

function attempt<T>(run: () => T): T | null {
  try {
    return run();
  } catch {
    // Storage blocked or full: the tabs just don't come back.
    return null;
  }
}

/**
 * Where the tab list is kept. Twice: for this window, so that two windows of the
 * app don't write over each other's tabs and each comes back as it was after a
 * reload, and for the next start, which takes the list written last.
 */
export const proTabStorage: StateStorage = {
  getItem: (name) => attempt(() => sessionStorage.getItem(name)) ?? attempt(() => localStorage.getItem(name)),
  setItem: (name, value) => {
    attempt(() => sessionStorage.setItem(name, value));
    attempt(() => localStorage.setItem(name, value));
  },
  removeItem: (name) => {
    attempt(() => sessionStorage.removeItem(name));
    attempt(() => localStorage.removeItem(name));
  },
};
