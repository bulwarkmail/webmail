import { create } from 'zustand';

/** Settings asks once whether a theme made for tabs should come with them. Kept on this device, as tabs are. */
const KEY = 'bulwark.tabsTheme.v1';

function answered(): boolean {
  try {
    return localStorage.getItem(KEY) !== null;
  } catch {
    // Storage off: the answer could not be kept, so the question would come back each time.
    return true;
  }
}

export const useTabsThemeQuestion = create<{ over: boolean }>(() => ({ over: typeof window === 'undefined' || answered() }));

export function endTabsThemeQuestion(): void {
  if (useTabsThemeQuestion.getState().over) return;
  useTabsThemeQuestion.setState({ over: true });
  try {
    localStorage.setItem(KEY, 'done');
  } catch {
    // Storage off: over until the page is loaded again.
  }
}
