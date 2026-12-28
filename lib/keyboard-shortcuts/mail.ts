import type { ShortcutSection } from "./types";

// Bulwark's own keys in Mail. The key handler (hooks/use-keyboard-shortcuts.ts), the help,
// the tooltips and the menus all read them here; ./thunderbird.ts has the other set.
export const MAIL_SHORTCUTS = {
  navigation: [
    { key: "j / ↓", description: "shortcuts.navigation.next_email", action: "next-email" },
    { key: "k / ↑", description: "shortcuts.navigation.previous_email", action: "previous-email" },
    { key: "Enter / o", description: "shortcuts.navigation.open_email", action: "open-email" },
    { key: "Esc", description: "shortcuts.navigation.close_email", action: "close" },
    { key: "n", description: "shortcuts.navigation.next_unread", action: "next-unread", exact: true },
    { key: "g → i / s / t / d / a", description: "shortcuts.navigation.go_to_folder", layout: "mountain-view" },
    // #2154, not listed.
    { key: "", description: "key_sets.scroll", action: ["page-down-message", "page-up-message"], quietKey: "Space / Shift + Space" },
  ],
  // The same keys the toolbar tooltips and message menus show
  // (components/email/message-action-shortcuts.ts). `a`, `#` and `d` still work,
  // unlisted (mail-p2-13, #2154).
  actions: [
    { key: "r", description: "shortcuts.actions.reply", action: "reply", desktopKey: "Mod + R" },
    { key: "Shift + R", description: "shortcuts.actions.reply_all", action: "reply-all", quietKey: "a", desktopKey: "Mod + Shift + R" },
    // Ctrl+F forwards with a message selected (Outlook) and searches elsewhere; Ctrl+Shift+F still works.
    { key: "f", description: "shortcuts.actions.forward", action: "forward", desktopKey: "Mod + Shift + F", desktopPcKey: "Ctrl + F / Ctrl + Shift + F" },
    { key: "s", description: "shortcuts.actions.star", action: "toggle-star" },
    { key: "e", description: "shortcuts.actions.archive", action: "archive", feature: "archiveActionEnabled" },
    { key: "Del", description: "shortcuts.actions.delete", action: "delete", quietKey: "# / d / Backspace" },
    { key: "u", description: "shortcuts.actions.mark_unread", action: "mark-as-unread", desktopPcKey: "Ctrl + U" },
    { key: "Shift + I", description: "shortcuts.actions.mark_read", action: "mark-as-read", desktopWindowsKey: "Ctrl + Q" },
    { key: "!", description: "shortcuts.actions.toggle_spam", action: "toggle-spam" },
    // hooks/use-undo-shortcut.ts; `z` only with single-key shortcuts on.
    { key: "Mod + Z / z", description: "shortcuts.actions.undo" },
  ],
  // Shown under "Global" together with GENERAL_SHORTCUTS (./index.ts).
  global: [
    { key: "c", description: "shortcuts.global.compose", action: "compose", desktopKey: "Mod + N", desktopPcKey: "Ctrl + N / Ctrl + Shift + M" },
    { key: "/", description: "shortcuts.global.search", action: "focus-search", desktopPcKey: "Ctrl + E" },
    { key: "Shift + G", description: "shortcuts.global.refresh", action: "refresh", desktopPcKey: "F9 / F5" },
    { key: "F2", description: "key_sets.rename_folder", action: "rename-folder" },
    { key: "", description: "desktopMenus.shortcut_apps", desktopPcKey: "Ctrl + 1 / Ctrl + 2 / Ctrl + 3 / Ctrl + 4" },
    // File > Open… and Save as… in the desktop app. Mod + S is Save draft in the composer.
    { key: "", description: "desktopSaveOpen.shortcut_open", desktopKey: "Mod + O" },
    { key: "", description: "desktopSaveOpen.shortcut_save_as", desktopKey: "Mod + S" },
    { key: "Mod + A", description: "shortcuts.global.select_all", action: "select-all" },
    // Listed with the general keys.
    { key: "", description: "shortcuts.global.help", action: "show-help", quietKey: "?" },
    { key: "Shift + ↓ / Shift + ↑", description: "shortcuts.global.extend_selection", action: ["extend-selection-down", "extend-selection-up"], quietKey: "Shift + J / Shift + K" },
  ],
  threads: [
    { key: "x", description: "shortcuts.threads.expand_collapse", action: "toggle-thread-expansion", layout: "default" },
    { key: "x", description: "shortcuts.threads.select_mountain_view", action: "toggle-selection", layout: "mountain-view" },
  ],
  composer: [
    { key: "Mod + Enter", description: "shortcuts.composer.send" },
    { key: "Mod + Shift + Enter", description: "shortcuts.composer.schedule_send" },
    // "t" opens templates only outside a text field, so it isn't listed: in the composer it types a t.
    { key: "Mod + S", description: "compose_ux.shortcut_save_draft" },
    { key: "Mod + K", description: "compose_ux.shortcut_insert_link" },
    // components/email/paste-plain-shortcut.ts; ⌥ is optional on a Mac (#1890).
    { key: "Mod + Shift + V", description: "compose_ux.shortcut_paste_plain" },
    { key: "Mod + Shift + C", description: "compose_ux.shortcut_show_cc" },
    { key: "Mod + Shift + B", description: "compose_ux.shortcut_show_bcc" },
    // Proofreading (components/email/proofreading); shown even without a checker.
    { key: "Mod + '", description: "proofreading.shortcuts.next_issue" },
    { key: "Mod + ;", description: "proofreading.shortcuts.previous_issue" },
  ],
} as const;

export const MAIL_SECTIONS: readonly ShortcutSection[] = [
  { id: "navigation", title: "shortcuts.sections.navigation", entries: MAIL_SHORTCUTS.navigation },
  { id: "actions", title: "shortcuts.sections.actions", entries: MAIL_SHORTCUTS.actions },
  { id: "global", title: "shortcuts.sections.global", entries: MAIL_SHORTCUTS.global, wide: true },
  { id: "threads", title: "shortcuts.sections.threads", entries: MAIL_SHORTCUTS.threads, wide: true },
  { id: "composer", title: "shortcuts.sections.composer", entries: MAIL_SHORTCUTS.composer, wide: true },
];
