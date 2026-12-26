/**
 * The measures every sidebar shares, Mail's folders and the other apps' rows
 * alike (sidebar-row.tsx, sidebar-parts.tsx, the boot skeletons).
 */

/** A row: Mail's text size and density, 44px for a finger. */
export const SIDEBAR_ROW_BASE = "flex items-center tap:min-h-[44px] text-[0.8125rem] transition-colors duration-150";
/** Its place in the pane: inset and rounded. Full width's pill starts at the pane's edge, with the icons where they are elsewhere. */
export const SIDEBAR_ROW_INSET = "mx-2 full-width:ms-0 full-width:ps-2 my-px rounded-lg pe-2 pointer-coarse:min-h-11";
/** The open one, by its tint. */
export const SIDEBAR_ROW_OPEN = "bg-primary/12 text-foreground font-semibold";
export const SIDEBAR_ROW_IDLE = "hover:bg-pane-hover text-foreground/85 hover:text-foreground";
/** What is dragged can be dropped on it. */
export const SIDEBAR_ROW_DROP = "bg-primary/20 ring-2 ring-primary ring-inset";
export const SIDEBAR_ROW_STYLE = { paddingBlock: "var(--density-sidebar-py)" } as const;

/** The chevron's slot, which every row keeps, so that all icons stand in one column. */
export const SIDEBAR_CHEVRON_SLOT = 20;
const ROW_INSET = 8;
const ROW_PAD = 4;
/** One step deeper in a tree: folders, tags, files, and the folders in Settings (px). */
export const SIDEBAR_INDENT_STEP = 12;
/** From a row's edge to its chevron's slot, `depth` deep (px). */
export const sidebarRowPad = (depth: number) => ROW_PAD + depth * SIDEBAR_INDENT_STEP;
/** The same from the edge of the pane, for something that stands between the rows. */
export const sidebarRowIndent = (depth: number) => ROW_INSET + sidebarRowPad(depth);
/** Where the icons start, from the edge of the pane, as a CSS length: InlineNameField's `indent`. */
export const sidebarIconStart = (depth = 0) => `${sidebarRowIndent(depth) + SIDEBAR_CHEVRON_SLOT}px`;

/** A number at a row's end: plain, the unread ones in the text's colour. */
export const SIDEBAR_COUNT = "text-xs tabular-nums";
export const SIDEBAR_COUNT_UNREAD = `${SIDEBAR_COUNT} font-semibold text-foreground`;
export const SIDEBAR_COUNT_TOTAL = `${SIDEBAR_COUNT} font-normal text-muted-foreground`;

/** A section's heading, the first one, one below another section's, or with a straight line above. */
export const SIDEBAR_HEADING = "flex items-center mx-2 pb-1 select-none";
export const SIDEBAR_HEADING_FIRST = "pt-2.5";
export const SIDEBAR_HEADING_SUB = "pt-2";
export const SIDEBAR_HEADING_RULED = "relative mt-2 pt-2.5 before:absolute before:inset-x-0 before:top-0 before:h-px before:bg-border/60";
export const SIDEBAR_HEADING_TEXT = "text-xs font-semibold text-muted-foreground truncate";
export const SIDEBAR_HEADING_TEXT_SUB = "text-xs font-medium text-muted-foreground truncate";

/** The head: as tall as the neighbour's toolbar, with its line below. */
export const SIDEBAR_HEAD = "flex items-center gap-1 h-14 box-content px-2 border-b border-border flex-shrink-0";
export const SIDEBAR_HEAD_BUTTON = "text-muted-foreground hover:bg-pane-hover hover:text-foreground";

/**
 * A heading's buttons: 24px with a muted hover, so they fit its line; on touch
 * as wide as a row's ⋮, so both stand in one column.
 */
export const SECTION_HEADER_BUTTON_CLASS =
  "-my-0.5 h-6 w-6 pointer-coarse:w-8 rounded-md text-muted-foreground/70 hover:bg-pane-hover hover:text-foreground opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 transition-opacity";
