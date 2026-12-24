import type { InterfaceLayout } from "@/stores/settings-state";
import type { FeatureGates } from "@/lib/admin/types";

/** What a key does in Mail. Plugins see these names (onBeforeShortcut). */
export type MailAction =
  | "next-email" | "previous-email" | "extend-selection-down" | "extend-selection-up"
  | "open-email" | "close" | "next-unread" | "previous-unread" | "next-unread-conversation"
  | "page-down-message" | "page-up-message" | "page-or-next-unread" | "page-or-previous-unread"
  | "reply" | "reply-all" | "forward" | "edit-as-new" | "save-as" | "view-source"
  | "toggle-star" | "archive" | "delete" | "delete-forever" | "tag" | "remove-tags"
  | "mark-as-read" | "mark-as-unread" | "toggle-read" | "mark-conversation-read" | "mark-folder-read"
  | "toggle-spam" | "mark-spam" | "mark-not-spam"
  | "compose" | "focus-search" | "search-filters" | "show-help" | "refresh" | "rename-folder"
  | "select-all" | "select-conversation" | "toggle-selection"
  | "toggle-thread-expansion" | "expand-all" | "collapse-all"
  | "quick-filter" | "reading-pane" | "side-panel";

/**
 * One row of the help modal. `key` is written in the shortcut notation of
 * lib/shortcut-keys ("Mod + K", alternatives "j / ↓"); `description` is a
 * translation key. `layout` limits a row to one interface layout: Mountain
 * View adds the `g` sequences and gives `x` to selection.
 */
export interface ShortcutEntry {
  readonly key: string;
  readonly description: string;
  readonly layout?: InterfaceLayout;
  /** Listed only in the Pro shell, or only outside it. */
  readonly shell?: "pro" | "standard";
  /** Listed only while this admin policy feature gate is on. */
  readonly feature?: keyof FeatureGates;
  /**
   * Keys the desktop app adds (its menus run them, src/main/menu.ts in the desktop
   * repo): on every system, on Windows and Linux, or on Windows only. A row whose
   * `key` is empty is listed only where one of these applies.
   */
  readonly desktopKey?: string;
  readonly desktopPcKey?: string;
  readonly desktopWindowsKey?: string;
  readonly desktopMacKey?: string;
  /** Only in a browser, where it keeps the usual key for itself. */
  readonly browserKey?: string;
  /** Instead of `key` on a Mac or on Linux. Empty: no key there. */
  readonly macKey?: string;
  readonly linuxKey?: string;
  /**
   * What Mail does on these keys (./key-table.ts). A row without one is only listed:
   * another part of the app has the key. Several go with the alternatives in turn.
   */
  readonly action?: MailAction | readonly MailAction[];
  /** More keys for the same, which work but aren't listed. */
  readonly quietKey?: string;
  /** Not with Shift held as well, which Bulwark's own keys otherwise ignore. */
  readonly exact?: boolean;
}

/** Where the help is shown: a browser, or the desktop app on one system. */
export type ShortcutHost = "browser" | "windows" | "linux" | "mac";

/** The system the keyboard belongs to. */
export type ShortcutPlatform = Exclude<ShortcutHost, "browser">;

/** A titled group of rows. A section with no rows (after filtering) is not drawn. */
export interface ShortcutSection {
  readonly id: string;
  /** Translation key of the heading. */
  readonly title: string;
  readonly entries: readonly ShortcutEntry[];
  /** Spans both columns of the modal. */
  readonly wide?: boolean;
}

export type ShortcutAppId = "mail" | "calendar" | "contacts" | "files" | "settings";
