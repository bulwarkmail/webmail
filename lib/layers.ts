/**
 * The order in which things lie over each other, from the bottom up. A part inside a pane
 * uses z-10 to z-30 among its neighbours there; whatever floats over the panes hangs on
 * <body>, so that no pane's overflow cuts it off, and takes its place from here.
 *
 *   z-40      the scrim of a drawer, the compose windows
 *   z-50      drawers, corner cards, full-page views; menus and popovers over the page
 *   59        a plugin's page over a phone's whole screen
 *   z-[60]    dialogs (components/ui/dialog.tsx), the cards of calendar events
 *   z-[70]    menus and popovers opened from a dialog or a card; the drop zone for files
 *   z-[100]   a document over the whole window
 *   9998      the tour
 *   99990     lists and menus of plugin frames
 *   99999     toasts
 *   100000    plugin dialogs, and what asks for the user before anything else (100001)
 *   100002    the desktop app's menu bar, with its menus
 *   100003    the line that shows a page loading
 *
 * The frames of sidebar apps and documents are `fixed` without a layer: over the pane they are
 * laid on, under everything above.
 *
 * Of two on one layer the later one in the page is on top: a menu hung on <body> as it
 * opens lies over the drawer it was opened from.
 */
export const LAYER = {
  /** A menu or popover over the page. */
  menu: "z-50",
  /** One opened from a dialog. */
  menuOverDialog: "z-[70]",
  /** The menu bar in its own row, and its menus wherever the bar stands. */
  menuBar: "z-[100002]",
} as const;
