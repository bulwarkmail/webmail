"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { popoverFitHeight, popoverShift } from "@/lib/popover-shift";
import { cn } from "@/lib/cn";

/**
 * Groups of the formatting toolbar that move behind "More formatting" when one
 * row is too narrow for all of them, the least used first. Each with its
 * buttons and the separators that go with it.
 */
export const FOLDABLE_GROUPS = [
  { id: "history", buttons: 4, separators: 2 },
  { id: "align", buttons: 3, separators: 1 },
  { id: "font", buttons: 1, separators: 0 },
  { id: "headings", buttons: 2, separators: 1 },
  { id: "table", buttons: 1, separators: 0 },
  { id: "blocks", buttons: 2, separators: 0 },
  // Last, for a phone: without them the row still had no room for More.
  { id: "marks", buttons: 2, separators: 0 },
] as const;
export type FoldableGroup = (typeof FOLDABLE_GROUPS)[number]["id"];
/**
 * Always in the row: font size, bold, italic, the two colours, the lists,
 * link, an image's description and More (10), with their 3 separators.
 */
const FIXED_TOOLBAR = { buttons: 10, separators: 3 };

/**
 * How many of FOLDABLE_GROUPS go behind "More formatting" for one row of
 * `width` px. 0 for a toolbar that isn't laid out (hidden, or not measured).
 */
export function formattingFoldCount(width: number, sizes: { button: number; gap: number; separator: number; directionButton?: boolean; extraButtons?: number }): number {
  if (!(width > 0)) return 0;
  const span = (buttons: number, separators: number) => buttons * (sizes.button + sizes.gap) + separators * (sizes.separator + sizes.gap);
  const groups = FOLDABLE_GROUPS.map((group) => span(group.buttons + (group.id === "align" && sizes.directionButton ? 1 : 0), group.separators));
  // Extra buttons (plugins') stay in the row, after a separator of their own.
  const extra = sizes.extraButtons ? span(sizes.extraButtons, 1) : 0;
  let needed = span(FIXED_TOOLBAR.buttons, FIXED_TOOLBAR.separators) + extra + groups.reduce((sum, group) => sum + group, 0);
  // All of it fits without the More button.
  if (needed - (sizes.button + sizes.gap) <= width + 1) return 0;
  for (let count = 1; count <= groups.length; count++) {
    needed -= groups[count - 1];
    if (needed <= width + 1) return count;
  }
  return groups.length;
}

/**
 * How the toolbar folds for one row of `width` px: how many extra (plugin)
 * buttons stay in the row and how many of FOLDABLE_GROUPS go behind "More
 * formatting". The extra buttons give way first, the last one first; the
 * toolbar's own groups only once none of them is left in the row.
 */
export function formattingFold(width: number, sizes: { button: number; gap: number; separator: number; directionButton?: boolean; extraButtons?: number }): { groups: number; extras: number } {
  const extraButtons = sizes.extraButtons ?? 0;
  if (!(width > 0)) return { groups: 0, extras: extraButtons };
  const span = (buttons: number, separators: number) => buttons * (sizes.button + sizes.gap) + separators * (sizes.separator + sizes.gap);
  const own = span(FIXED_TOOLBAR.buttons, FIXED_TOOLBAR.separators)
    + FOLDABLE_GROUPS.reduce((sum, group) => sum + span(group.buttons + (group.id === "align" && sizes.directionButton ? 1 : 0), group.separators), 0);
  // All of it fits without the More button.
  if (own + (extraButtons ? span(extraButtons, 1) : 0) - (sizes.button + sizes.gap) <= width + 1) return { groups: 0, extras: extraButtons };
  for (let extras = extraButtons - 1; extras >= 1; extras--) {
    if (own + span(extras, 1) <= width + 1) return { groups: 0, extras };
  }
  return { groups: formattingFoldCount(width, { ...sizes, extraButtons: 0 }), extras: 0 };
}

/** The toolbar's inner width and the sizes of what is in it, in px. */
export function measureFormattingToolbar(toolbar: HTMLElement, directionButton: boolean, extraButtons: number): { groups: number; extras: number } {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const style = getComputedStyle(toolbar);
  const width = toolbar.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
  const button = toolbar.querySelector<HTMLElement>(":scope > [data-toolbar-item], :scope > div > [data-toolbar-item]")?.offsetWidth || 1.75 * rem;
  return formattingFold(width, { button, gap: 0.125 * rem, separator: 1 + 0.25 * rem, directionButton, extraButtons });
}

/**
 * One button of the formatting toolbar. `item` names it for the toolbar's
 * roving focus (one Tab stop, arrows inside). A toggle passes `pressed`, a
 * button that opens a popover passes `popup` and `expanded`.
 */
export const ToolbarButton = React.forwardRef<HTMLButtonElement, {
  item: string;
  active?: boolean;
  pressed?: boolean;
  popup?: "menu" | "dialog";
  expanded?: boolean;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /** Keep the editor's focus (and its selection) through the click (format painter). */
  onMouseDown?: React.MouseEventHandler<HTMLButtonElement>;
  children: React.ReactNode;
  title: string;
  disabled?: boolean;
}>(function ToolbarButton({ item, active, pressed, popup, expanded, onClick, onMouseDown, children, title, disabled }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      data-toolbar-item={item}
      onClick={onClick}
      onMouseDown={onMouseDown}
      disabled={disabled}
      title={title}
      aria-label={title}
      aria-pressed={pressed === undefined ? undefined : pressed}
      data-active={active || undefined}
      aria-haspopup={popup}
      aria-expanded={popup ? !!expanded : undefined}
      className={cn(
        // Bigger on a phone, where 28px was hard to hit with a finger.
        "p-1.5 max-md:p-2 rounded hover:bg-accent transition-colors",
        (active || pressed) && "bg-accent text-accent-foreground",
        disabled && "opacity-40 cursor-not-allowed"
      )}
    >
      {children}
    </button>
  );
});

/**
 * A toolbar popover (font size, colours, table) that works from the
 * keyboard: it takes the focus when it opens (the checked entry, else the
 * first), the arrows move inside it (in a grid with `columns`), and Escape
 * or Tab close it and put the focus back on its button.
 */
export function ToolbarPopover({
  label,
  role,
  columns,
  onClose,
  triggerRef,
  className,
  children,
}: {
  label: string;
  role: "menu" | "dialog";
  /** Arrange the leading `[data-grid-item]` entries in rows of this many. */
  columns?: number;
  onClose: () => void;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  className?: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const items = () =>
    Array.from(ref.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? []);

  useEffect(() => {
    const list = items();
    const checked = list.find((el) => el.getAttribute("aria-checked") === "true");
    (checked ?? list[0])?.focus();
  }, []);

  // Anchored to its button, it would run off a narrow composer's edge.
  useLayoutEffect(() => {
    const el = ref.current;
    const toolbar = el?.closest('[role="toolbar"]');
    if (!el || !toolbar) return;
    const box = toolbar.getBoundingClientRect();
    const shift = popoverShift(el.getBoundingClientRect(), {
      left: Math.max(box.left, 0),
      right: Math.min(box.right, window.innerWidth),
    });
    if (shift !== 0) el.style.transform = `translateX(${shift}px)`;
    // Too tall for the room under its button (a short window, 150 % zoom): above
    // it when there's more room there, and scrolling inside either way.
    const trigger = triggerRef.current?.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    const fit = trigger ? popoverFitHeight({ top: rect.top, height: rect.height }, trigger, window.innerHeight) : null;
    if (fit) {
      if (fit.above) {
        el.style.top = "auto";
        el.style.bottom = "100%";
        el.style.marginTop = "0";
        el.style.marginBottom = "0.25rem";
      }
      el.style.maxHeight = `${fit.maxHeight}px`;
      el.style.overflowY = "auto";
    }
    // triggerRef is a ref: it doesn't change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const close = (returnFocus: boolean) => {
    onClose();
    if (returnFocus) triggerRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const list = items();
    const i = list.indexOf(document.activeElement as HTMLElement);
    const rtl = ref.current ? getComputedStyle(ref.current).direction === "rtl" : false;
    const gridCount = columns ? list.filter((el) => el.hasAttribute("data-grid-item")).length : 0;
    const inGrid = columns && i >= 0 && i < gridCount;
    let next = -1;
    switch (e.key) {
      case "Escape":
      case "Tab":
        e.preventDefault();
        e.stopPropagation();
        close(true);
        return;
      case "ArrowDown":
        next = inGrid ? (i + columns! < gridCount ? i + columns! : gridCount < list.length ? gridCount : i) : Math.min(i + 1, list.length - 1);
        break;
      case "ArrowUp":
        next = inGrid ? (i - columns! >= 0 ? i - columns! : i) : i === gridCount && gridCount > 0 ? gridCount - 1 : Math.max(i - 1, 0);
        break;
      case "ArrowRight":
      case "ArrowLeft": {
        if (!columns) return;
        const forward = (e.key === "ArrowRight") !== rtl;
        next = forward ? Math.min(i + 1, list.length - 1) : Math.max(i - 1, 0);
        break;
      }
      case "Home":
        next = 0;
        break;
      case "End":
        next = list.length - 1;
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
    list[next]?.focus();
  };

  return (
    <div
      ref={ref}
      role={role}
      aria-label={label}
      onKeyDown={onKeyDown}
      // Focus moving out (a click elsewhere, a screen reader jump) closes it.
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null;
        if (to && !ref.current?.contains(to) && !triggerRef.current?.contains(to)) close(false);
      }}
      className={cn("absolute z-50 top-full start-0 mt-1 bg-popover border border-border rounded-md shadow-md", className)}
    >
      {children}
    </div>
  );
}

export function ToolbarSeparator() {
  return <div className="w-px h-5 bg-border mx-0.5" />;
}

const TABLE_PICKER_ROWS = 6;
export const TABLE_PICKER_COLS = 8;

// Preset text colours (2 x 8). Inline `style="color: …"` survives email
// round-trips; the TextStyle/Color extensions are already registered to
// preserve pasted colours - this palette just adds a UI to set them.
export const TEXT_COLORS = [
  "#000000", "#5f6368", "#9aa0a6", "#c5221f", "#e8710a", "#f9ab00", "#188038", "#1967d2",
  "#7627bb", "#c2185b", "#795548", "#fa5252", "#fd7e14", "#40c057", "#4dabf7", "#e64980",
];
// What each swatch is called, for screen readers and the tooltip
// (email_composer.toolbar.colors.*).
export const TEXT_COLOR_NAMES: Record<string, string> = {
  "#000000": "black", "#5f6368": "dark_gray", "#9aa0a6": "gray", "#c5221f": "dark_red",
  "#e8710a": "orange", "#f9ab00": "yellow", "#188038": "green", "#1967d2": "blue",
  "#7627bb": "purple", "#c2185b": "dark_pink", "#795548": "brown", "#fa5252": "red",
  "#fd7e14": "light_orange", "#40c057": "light_green", "#4dabf7": "light_blue", "#e64980": "pink",
};

export function TableSizePicker({ onPick }: { onPick: (rows: number, cols: number) => void }) {
  const t = useTranslations("email_composer.toolbar");
  const [hover, setHover] = useState<{ r: number; c: number } | null>(null);
  return (
    <div>
      <div
        className="grid gap-0.5"
        style={{ gridTemplateColumns: `repeat(${TABLE_PICKER_COLS}, 1fr)` }}
        onMouseLeave={() => setHover(null)}
      >
        {Array.from({ length: TABLE_PICKER_ROWS * TABLE_PICKER_COLS }).map((_, i) => {
          const r = Math.floor(i / TABLE_PICKER_COLS);
          const c = i % TABLE_PICKER_COLS;
          const active = hover && r <= hover.r && c <= hover.c;
          return (
            <button
              key={i}
              type="button"
              data-grid-item=""
              aria-label={t("table_size", { rows: r + 1, cols: c + 1 })}
              onMouseEnter={() => setHover({ r, c })}
              onFocus={() => setHover({ r, c })}
              onClick={() => onPick(r + 1, c + 1)}
              className={cn(
                "w-4 h-4 border border-border/60 rounded-[2px] transition-colors",
                active ? "bg-primary border-primary" : "bg-background hover:bg-accent"
              )}
            />
          );
        })}
      </div>
      <div className="text-xs text-muted-foreground mt-1.5 text-center" aria-hidden>
        {hover ? `${hover.r + 1} × ${hover.c + 1}` : t("pick_size")}
      </div>
    </div>
  );
}
