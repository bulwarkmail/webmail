import { MAIL_SHORTCUTS } from "./mail";
import type { ShortcutEntry, ShortcutSection } from "./types";

// Thunderbird's keys in Mail, for a theme that brings them (keySet). A browser keeps some
// for itself (Mod + N, L, M): `browserKey` is what works there instead.

const NAVIGATION: readonly ShortcutEntry[] = [
  { key: "f / ↓", description: "shortcuts.navigation.next_email", action: "next-email" },
  { key: "b / ↑", description: "shortcuts.navigation.previous_email", action: "previous-email" },
  { key: "n", description: "shortcuts.navigation.next_unread", action: "next-unread" },
  { key: "p", description: "key_sets.previous_unread", action: "previous-unread" },
  { key: "t", description: "key_sets.next_unread_conversation", action: "next-unread-conversation" },
  { key: "Space / Shift + Space", description: "key_sets.scroll", action: ["page-or-next-unread", "page-or-previous-unread"] },
  { key: "Enter / Mod + O", description: "shortcuts.navigation.open_email", action: "open-email" },
  { key: "Esc", description: "shortcuts.navigation.close_email", action: "close" },
  // components/layout/pane-cycle.tsx
  { key: "F6 / Shift + F6", description: "key_sets.panes" },
  { key: "F8", description: "key_sets.reading_pane", action: "reading-pane" },
  { key: "F11", description: "key_sets.side_panel", action: "side-panel" },
];

const ACTIONS: readonly ShortcutEntry[] = [
  { key: "Mod + R", description: "shortcuts.actions.reply", action: "reply" },
  { key: "Mod + Shift + R", description: "shortcuts.actions.reply_all", action: "reply-all" },
  { key: "Mod + L", browserKey: "Alt + L", description: "shortcuts.actions.forward", action: "forward" },
  { key: "Mod + E", description: "context_menu.edit_as_new", action: "edit-as-new" },
  { key: "a", description: "shortcuts.actions.archive", action: "archive", feature: "archiveActionEnabled" },
  // Backspace deletes on a Mac only.
  { key: "Del", macKey: "Del / Backspace", description: "shortcuts.actions.delete", action: "delete" },
  { key: "Shift + Del", description: "reader_actions.delete_forever", action: "delete-forever" },
  { key: "j", description: "context_menu.mark_as_spam", action: "mark-spam" },
  { key: "Shift + J", description: "context_menu.not_spam", action: "mark-not-spam" },
  { key: "m", description: "key_sets.toggle_read", action: "toggle-read" },
  { key: "r", description: "key_sets.conversation_read", action: "mark-conversation-read" },
  { key: "s", description: "shortcuts.actions.star", action: "toggle-star" },
  { key: "1 … 9", description: "key_sets.tag", action: "tag" },
  { key: "0", description: "key_sets.remove_tags", action: "remove-tags" },
  // hooks/use-undo-shortcut.ts
  { key: "Mod + Z", description: "shortcuts.actions.undo" },
];

const GLOBAL: readonly ShortcutEntry[] = [
  { key: "Mod + N / Ctrl + M", macKey: "Mod + N / Mod + Shift + M", browserKey: "Alt + N", description: "shortcuts.global.compose", action: "compose" },
  // hooks/use-refresh-gesture.tsx
  { key: "F5 / Shift + F5", linuxKey: "F5 / F9", description: "shortcuts.global.refresh" },
  { key: "Mod + Shift + K", description: "key_sets.quick_filter", action: "quick-filter" },
  { key: "Mod + Shift + F", description: "key_sets.search_filters", action: "search-filters" },
  { key: "Mod + A", description: "shortcuts.global.select_all", action: "select-all" },
  { key: "Mod + Shift + A", description: "key_sets.select_conversation", action: "select-conversation" },
  { key: "Shift + ↓ / Shift + ↑", description: "shortcuts.global.extend_selection", action: ["extend-selection-down", "extend-selection-up"] },
  // components/email/find-in-message.tsx in the desktop app, the browser's own elsewhere.
  { key: "Mod + F", description: "key_sets.find" },
  // app/print.css prints the open message alone.
  { key: "Mod + P", description: "email_viewer.print" },
  { key: "Mod + S", description: "desktopSaveOpen.shortcut_save_as", action: "save-as" },
  { key: "Mod + U", description: "email_viewer.view_source", action: "view-source" },
  { key: "Shift + C", description: "mailbox_context_menu.mark_folder_read", action: "mark-folder-read" },
  { key: "F2", macKey: "", description: "key_sets.rename_folder", action: "rename-folder" },
  // Listed with the general keys.
  { key: "", description: "shortcuts.global.help", action: "show-help", quietKey: "?" },
];

const THREADS: readonly ShortcutEntry[] = [
  { key: "*", description: "key_sets.expand_all", action: "expand-all" },
  { key: "\\", description: "key_sets.collapse_all", action: "collapse-all" },
];

export const THUNDERBIRD_MAIL_SECTIONS: readonly ShortcutSection[] = [
  { id: "navigation", title: "shortcuts.sections.navigation", entries: NAVIGATION },
  { id: "actions", title: "shortcuts.sections.actions", entries: ACTIONS },
  { id: "global", title: "shortcuts.sections.global", entries: GLOBAL, wide: true },
  { id: "threads", title: "shortcuts.sections.threads", entries: THREADS, wide: true },
  { id: "composer", title: "shortcuts.sections.composer", entries: MAIL_SHORTCUTS.composer, wide: true },
];
