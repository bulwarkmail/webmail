import { CALENDAR_SECTIONS } from "./calendar";
import { CONTACTS_SECTIONS } from "./contacts";
import { FILES_SECTIONS } from "./files";
import { MAIL_SECTIONS } from "./mail";
import { SETTINGS_SECTIONS } from "./settings";
import { THUNDERBIRD_MAIL_SECTIONS } from "./thunderbird";
import { isApplePlatform } from "@/lib/shortcut-keys";
import type { KeySet } from "@/stores/settings-state";
import type { ShortcutAppId, ShortcutEntry, ShortcutHost, ShortcutPlatform, ShortcutSection } from "./types";

export type { MailAction, ShortcutAppId, ShortcutEntry, ShortcutHost, ShortcutPlatform, ShortcutSection } from "./types";
export { MAIL_SHORTCUTS } from "./mail";

export interface ShortcutApp {
  readonly id: ShortcutAppId;
  /** Translation key of the tab. */
  readonly title: string;
  readonly sections: readonly ShortcutSection[];
}

/** Each app's keys, in rail order. Each app fills its own file next to this one. */
export const SHORTCUT_APPS: readonly ShortcutApp[] = [
  { id: "mail", title: "sidebar.mail", sections: MAIL_SECTIONS },
  { id: "calendar", title: "sidebar.calendar", sections: CALENDAR_SECTIONS },
  { id: "contacts", title: "sidebar.contacts", sections: CONTACTS_SECTIONS },
  { id: "files", title: "sidebar.files", sections: FILES_SECTIONS },
  { id: "settings", title: "sidebar.settings", sections: SETTINGS_SECTIONS },
];

/** An app's sections under a set of keys. Only Mail's differ. */
export function sectionsOf(app: ShortcutApp, keySet: KeySet): readonly ShortcutSection[] {
  return app.id === "mail" && keySet === "thunderbird" ? THUNDERBIRD_MAIL_SECTIONS : app.sections;
}

/**
 * Keys that work in every app (the shell handles them). Listed under each
 * app's "global" section, or in a "Global" section of their own when the
 * app has none.
 */
export const GENERAL_SHORTCUTS: readonly ShortcutEntry[] = [
  { key: "Mod + K", description: "shortcuts.global.global_search", shell: "pro" },
  { key: "Mod + K", description: "command_palette.open", shell: "standard" },
  { key: "?", description: "shortcuts.global.help" },
  // components/layout/account-shortcuts.tsx (#2021)
  { key: "Alt + 1 … 9", description: "shortcuts.global.switch_account" },
  { key: "Alt + Shift + A", description: "shortcuts.global.accessibility_panel" },
  // components/ui/toast.tsx (isFocusToastShortcut)
  { key: "Alt + Shift + N", description: "shortcuts.global.focus_notification" },
];

/**
 * The tabs' own keys (hooks/use-pro-tab-keys.ts), in every app of the Pro shell. The desktop
 * app has the usual ones too, as lines of its menu.
 */
export const TAB_SHORTCUTS: ShortcutSection = {
  id: "tabs",
  title: "shortcuts.sections.tabs",
  wide: true,
  entries: [
    { key: "Alt + Page Down", description: "shortcuts.tabs.next", shell: "pro", desktopKey: "Ctrl + Tab" },
    { key: "Alt + Page Up", description: "shortcuts.tabs.previous", shell: "pro", desktopKey: "Ctrl + Shift + Tab" },
    { key: "Alt + Shift + W", description: "shortcuts.tabs.close", shell: "pro", desktopKey: "Mod + W" },
    { key: "Alt + Shift + Z", description: "shortcuts.tabs.reopen", shell: "pro", desktopKey: "Mod + Shift + T" },
    { key: "Alt + Shift + Page Down / Page Up", description: "shortcuts.tabs.move", shell: "pro" },
    { key: "Alt + Shift + M", description: "shortcuts.tabs.move_side", shell: "pro" },
    { key: "Alt + Shift + O", description: "shortcuts.tabs.other_side", shell: "pro" },
  ],
};

/** Thunderbird's keys for the tabs by number, in the desktop app: a browser keeps them. On Linux Alt+1 to 9 switches accounts. */
const SELECT_TAB: ShortcutEntry = { key: "", description: "key_sets.select_tab", shell: "pro", desktopWindowsKey: "Ctrl + 1 … 9", desktopMacKey: "Mod + 1 … 9" };

/** The system of the keyboard, by what the browser says. */
export function currentPlatform(): ShortcutPlatform {
  if (isApplePlatform()) return "mac";
  return typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent) ? "windows" : "linux";
}

/**
 * What a row lists where the help is shown: the desktop app's key first, then the
 * page's own. Null when there's nothing to press here.
 */
export function shortcutKeyFor(entry: ShortcutEntry, host: ShortcutHost, platform: ShortcutPlatform = host === "browser" ? currentPlatform() : host): string | null {
  const desktop = host === "browser"
    ? undefined
    : (host === "windows" ? entry.desktopWindowsKey : host === "mac" ? entry.desktopMacKey : undefined)
      ?? (host === "mac" ? undefined : entry.desktopPcKey)
      ?? entry.desktopKey;
  const page = (host === "browser" ? entry.browserKey : undefined)
    ?? (platform === "mac" ? entry.macKey : platform === "linux" ? entry.linuxKey : undefined)
    ?? entry.key;
  const keys = [desktop, page].filter((key): key is string => !!key);
  return keys.length ? keys.join(" / ") : null;
}

/** An app's sections with the general keys added (see GENERAL_SHORTCUTS). */
export function sectionsWithGeneral(sections: readonly ShortcutSection[], keySet: KeySet = "bulwark"): ShortcutSection[] {
  const tabs = keySet === "thunderbird" ? { ...TAB_SHORTCUTS, entries: [...TAB_SHORTCUTS.entries, SELECT_TAB] } : TAB_SHORTCUTS;
  if (sections.some((s) => s.id === "global")) {
    return [...sections.map((s) => (s.id === "global" ? { ...s, entries: [...s.entries, ...GENERAL_SHORTCUTS] } : s)), tabs];
  }
  return [...sections, { id: "global", title: "shortcuts.sections.global", entries: GENERAL_SHORTCUTS, wide: true }, tabs];
}

/** The app a path belongs to; everything that isn't another app is Mail. */
export function shortcutAppForPath(pathname: string): ShortcutAppId {
  const path = pathname.replace(/^\/[a-z]{2}(-[A-Z]{2})?(?=\/|$)/, "");
  for (const id of ["calendar", "contacts", "files", "settings"] as const) {
    if (path === `/${id}` || path.startsWith(`/${id}/`)) return id;
  }
  return "mail";
}
