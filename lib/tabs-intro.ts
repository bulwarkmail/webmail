/** The tour's step about tabs shows once, after they were first turned on. Kept on this device, as tabs are. */
const KEY = "bulwark.tabsIntro.v1";

export function askForTabsIntro(): void {
  try {
    if (localStorage.getItem(KEY) === null) localStorage.setItem(KEY, "due");
  } catch {
    // Storage off: no step.
  }
}

/** Whether the step is still to be shown. Says yes once. */
export function takeTabsIntro(): boolean {
  try {
    if (localStorage.getItem(KEY) !== "due") return false;
    localStorage.setItem(KEY, "done");
    return true;
  } catch {
    return false;
  }
}
