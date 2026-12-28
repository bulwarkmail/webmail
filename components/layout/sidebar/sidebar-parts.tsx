"use client";

import { useRef, type ElementType, type HTMLAttributes, type MouseEvent, type ReactNode } from "react";
import { ChevronDown, ChevronRight, MoreVertical, Plus, Settings } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { TOUCH_HIT_AREA } from "@/components/ui/button";
import { isContextMenuKey } from "@/hooks/use-context-menu";
import { useLongPress } from "@/hooks/use-long-press";
import { cn } from "@/lib/cn";
import {
  SECTION_HEADER_BUTTON_CLASS, SIDEBAR_CHEVRON_SLOT, SIDEBAR_COUNT_TOTAL, SIDEBAR_HEADING, SIDEBAR_HEADING_FIRST, SIDEBAR_HEADING_RULED,
  SIDEBAR_HEADING_SUB, SIDEBAR_HEADING_TEXT, SIDEBAR_HEADING_TEXT_SUB, SIDEBAR_ROW_BASE, SIDEBAR_ROW_DROP, SIDEBAR_ROW_IDLE,
  SIDEBAR_ROW_INSET, SIDEBAR_ROW_OPEN, SIDEBAR_ROW_STYLE, sidebarRowPad,
} from "@/components/layout/sidebar/sidebar-look";

/**
 * The parts every app's sidebar is made of, on the phone, the tablet and the
 * desktop. Mail draws its folders with SidebarRow (sidebar-row.tsx), which
 * knows about unread mail and the folded column; its measures are the same
 * (sidebar-look.ts).
 *
 *   <SidebarHead title={…} onClose={inDrawer ? close : undefined} action={…} />   // sidebar-head.tsx
 *   <nav className="flex-1 overflow-y-auto py-1">
 *     <SidebarItem icon={<Users />} label="All" count={20} isSelected onSelect={…} />
 *     <SidebarHeading label="Groups" expanded onToggle={…} onAdd={…} addTitle="New group" />
 *     <SidebarItem icon={<UsersGroup />} label="Team" menu={{ label, isOpen, onOpen }} onSelect={…} />
 *     <SidebarRule />
 *     <SidebarItem icon={<Trash2 />} label="Trash" onSelect={…} />
 *   </nav>
 *
 * A heading draws the line above its section itself (`first` and `sub` have
 * none); SidebarRule is for rows without one. An InlineNameField in the place
 * of a row takes `indent={sidebarIconStart(depth)}`. A list of pages (Settings,
 * the admin console) is made of the parts in components/layout/page-list.tsx,
 * which are made of these.
 */

/**
 * What stands before a row's icon: its indent and the chevron, or the room for
 * one. A function, not a component: a mailbox has hundreds of rows.
 */
export function renderRowLead({ depth, expanded, onToggle, label, title, testId }: {
  depth: number;
  /** Undefined: the row has nothing below it. */
  expanded?: boolean;
  onToggle?: () => void;
  label?: string;
  title?: string;
  testId?: string;
}) {
  return (
    // As tall as the chevron, so that a row is the same height with and without one.
    <div className="flex h-5 items-center flex-shrink-0" style={{ paddingInlineStart: sidebarRowPad(depth) }}>
      {expanded !== undefined && onToggle ? (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onToggle(); }}
          data-testid={testId}
          aria-label={label}
          aria-expanded={expanded}
          className={cn("flex items-center justify-center rounded hover:bg-pane-hover active:bg-accent transition-colors", TOUCH_HIT_AREA)}
          // 24px to hit (WCAG 2.5.8) in the 20px slot: the negative
          // margin gives the extra 2px on each side back.
          style={{ width: 24, height: 24, margin: (SIDEBAR_CHEVRON_SLOT - 24) / 2 }}
          title={title}
        >
          {expanded ? (
            <ChevronDown className="w-3 h-3 text-muted-foreground" />
          ) : (
            <ChevronRight className="w-3 h-3 text-muted-foreground" />
          )}
        </button>
      ) : (
        <div style={{ width: SIDEBAR_CHEVRON_SLOT }} aria-hidden />
      )}
    </div>
  );
}

interface SidebarHeadingProps {
  label: string;
  /** With `onToggle` the section folds. */
  expanded?: boolean;
  onToggle?: () => void;
  /** The first thing in the list: no line above. */
  first?: boolean;
  /** A part of the section above it: no line, lighter. */
  sub?: boolean;
  icon?: ReactNode;
  /** A short note after the label. */
  status?: ReactNode;
  onAdd?: () => void;
  addTitle?: string;
  onSettings?: () => void;
  settingsTitle?: string;
  /** Buttons of the section's own after Add and Settings, drawn with SECTION_HEADER_BUTTON_CLASS. */
  actions?: ReactNode;
  /** The label's tooltip; the label itself unless given. */
  title?: string;
  /** On the button that folds it, else on the label. */
  testId?: string;
  /** Names the section by its label (aria-labelledby). */
  labelId?: string;
  /** The id of what it folds. */
  controls?: string;
  className?: string;
  /** More for the heading's own element: drag handlers, its menu. */
  rowProps?: HTMLAttributes<HTMLDivElement> & { [data: `data-${string}`]: string | undefined };
}

/**
 * A section's heading: its name, which folds it where that is possible, and
 * its buttons beside it (a button in a button is one control to the keyboard).
 */
export function SidebarHeading(props: SidebarHeadingProps) {
  return renderSidebarHeading(props);
}

/** The same without a component of its own, for Mail's SidebarSectionHeader. */
export function renderSidebarHeading({
  label, expanded = true, onToggle, first, sub, icon, status, onAdd, addTitle, onSettings, settingsTitle, actions,
  title = label, testId, labelId, controls, className, rowProps,
}: SidebarHeadingProps) {
  const text = (
    <span
      id={labelId}
      className={cn(sub ? SIDEBAR_HEADING_TEXT_SUB : SIDEBAR_HEADING_TEXT, onToggle && "ms-1.5")}
      title={title}
      data-testid={onToggle ? undefined : testId}
    >
      {label}
    </span>
  );
  return (
    <div
      data-sidebar-heading={sub ? "sub" : ""}
      {...rowProps}
      className={cn(
        "group",
        SIDEBAR_HEADING,
        sub ? SIDEBAR_HEADING_SUB : first ? SIDEBAR_HEADING_FIRST : SIDEBAR_HEADING_RULED,
        // Without a chevron the name starts where the icons do.
        onToggle ? "px-2 rounded-md hover:bg-pane-hover transition-colors" : "ps-6 pe-2",
        className,
      )}
    >
      {onToggle ? (
        <button
          type="button"
          onClick={onToggle}
          data-testid={testId}
          data-section-name={label}
          data-expanded={expanded ? "true" : "false"}
          aria-expanded={expanded}
          aria-controls={controls}
          className="flex flex-1 min-w-0 min-h-5 items-center text-start rounded-sm focus-visible:outline-hidden"
        >
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
          )}
          {icon && <span className="ms-1.5 flex-shrink-0">{icon}</span>}
          {text}
          {status}
        </button>
      ) : (
        <div className="flex flex-1 min-w-0 min-h-5 items-center">
          {icon && <span className="me-1.5 flex-shrink-0">{icon}</span>}
          {text}
          {status}
        </div>
      )}
      {onAdd && addTitle && (
        <IconButton label={addTitle} onClick={onAdd} className={SECTION_HEADER_BUTTON_CLASS}>
          <Plus className="w-3.5 h-3.5" />
        </IconButton>
      )}
      {onSettings && settingsTitle && (
        <IconButton label={settingsTitle} onClick={onSettings} className={SECTION_HEADER_BUTTON_CLASS}>
          <Settings className="w-3.5 h-3.5" />
        </IconButton>
      )}
      {actions}
    </div>
  );
}

/** The straight line between two groups of rows where no heading draws it. */
export function SidebarRule() {
  return <div aria-hidden="true" data-sidebar-rule="" className="mx-2 my-2 h-px bg-border/60" />;
}

export interface SidebarItemMenu {
  /** Names the ⋮. */
  label: string;
  /** Whether this row's menu is open, however it was opened. */
  isOpen?: boolean;
  /** The ⋮, a long press and the menu key: the menu under the element. */
  onOpen: (anchor: HTMLElement) => void;
  /** A right-click: the menu at the pointer. */
  onContextMenu?: (e: MouseEvent) => void;
}

interface SidebarItemProps {
  icon: ReactNode;
  label: string;
  /** The label's tooltip; the label itself unless given. */
  title?: string;
  /** Marks beside the name, 12px. */
  marks?: ReactNode;
  count?: number;
  /** Asks for attention: overdue tasks. */
  countUrgent?: boolean;
  /** What stands at the end in the place of a count. */
  end?: ReactNode;
  depth?: number;
  /** With `onExpandToggle`: the row has rows below it. */
  expanded?: boolean;
  onExpandToggle?: () => void;
  /** Names the chevron's button. */
  expandLabel?: string;
  isSelected?: boolean;
  /** What aria-current says of the open row. */
  current?: "page" | "true";
  onSelect?: () => void;
  isDropTarget?: boolean;
  menu?: SidebarItemMenu;
  /** Among rows with a menu: on touch, keep the ⋮'s room so the counts line up. */
  reserveMenuSpace?: boolean;
  /** The row's own look, such as a hidden calendar's or Sign out's colour. */
  className?: string;
  /** For the row's element: ids, drop handlers. */
  rowProps?: HTMLAttributes<HTMLDivElement> & { [data: `data-${string}`]: string | undefined };
  /** The main button's element: a link for a page with an address. */
  as?: ElementType;
  /** For the main button: a role of its own, ids, href. */
  buttonProps?: Record<string, unknown>;
}

/**
 * A row of an app's sidebar. The whole row selects, not only its button, which
 * is the keyboard's target; a ⋮ at its end (on hover and focus, always on
 * touch) opens its menu, as do a right-click, a long press and the menu key.
 */
export function SidebarItem({
  icon, label, title = label, marks, count, countUrgent, end, depth = 0, expanded, onExpandToggle, expandLabel, isSelected = false,
  current = "page", onSelect, isDropTarget, menu, reserveMenuSpace, className, rowProps, as: Tag = "button", buttonProps,
}: SidebarItemProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const longPress = useLongPress(() => {
    if (rowRef.current && menu) menu.onOpen(rowRef.current);
  }, !!menu);
  return (
    <div
      {...rowProps}
      {...(menu ? longPress.handlers : {})}
      ref={rowRef}
      onClick={(e) => {
        const target = e.target as Element;
        if (!e.currentTarget.contains(target) || target.closest('button, a, input, [role="button"]')) return;
        // The chevron sits in a box of its own, so the first one in the row itself is the main button.
        e.currentTarget.querySelector<HTMLElement>(":scope > :is(button, a)")?.click();
      }}
      onContextMenu={menu?.onContextMenu ?? rowProps?.onContextMenu}
      data-nav-row=""
      data-folder-row=""
      data-mv-nav-row=""
      data-depth={depth}
      data-selected={isSelected ? "true" : undefined}
      style={SIDEBAR_ROW_STYLE}
      className={cn(
        "group relative cursor-pointer select-none",
        SIDEBAR_ROW_BASE,
        SIDEBAR_ROW_INSET,
        isSelected ? SIDEBAR_ROW_OPEN : SIDEBAR_ROW_IDLE,
        className,
        isDropTarget && SIDEBAR_ROW_DROP,
      )}
    >
      {renderRowLead({ depth, expanded, onToggle: onExpandToggle, label: expandLabel, title: expandLabel })}
      <Tag
        {...(Tag === "button" ? { type: "button" } : {})}
        aria-current={isSelected ? current : undefined}
        onClick={onSelect}
        onKeyDown={menu ? (e: React.KeyboardEvent<HTMLElement>) => {
          if (!isContextMenuKey(e)) return;
          e.preventDefault();
          menu.onOpen(e.currentTarget);
        } : undefined}
        {...buttonProps}
        className="flex flex-1 items-center gap-2 min-w-0 text-start"
      >
        <span className="relative flex items-center justify-center flex-shrink-0 w-4 h-4 [&>svg]:size-4 [&>svg]:shrink-0">{icon}</span>
        <span className="truncate" dir="auto" title={title}>{label}</span>
        {marks}
        {end !== undefined ? <span className="ms-auto flex shrink-0 items-center ps-2">{end}</span> : count !== undefined && (
          <span
            data-folder-counts=""
            className={cn(
              "ms-auto ps-2 flex-shrink-0",
              SIDEBAR_COUNT_TOTAL,
              countUrgent && "font-medium text-destructive",
              // With a mouse the ⋮ takes the count's place.
              menu && "pointer-fine:group-hover:invisible pointer-fine:group-has-[:focus-visible]:invisible",
              menu?.isOpen && "pointer-fine:invisible",
            )}
          >
            {count}
          </span>
        )}
      </Tag>
      {menu && (
        <IconButton
          label={menu.label}
          aria-haspopup="menu"
          aria-expanded={menu.isOpen ?? false}
          onClick={(e) => { e.stopPropagation(); menu.onOpen(e.currentTarget); }}
          className={cn(
            "ms-1 flex-shrink-0 text-muted-foreground transition-opacity hover:bg-pane-hover hover:text-foreground",
            "opacity-0 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
            "pointer-fine:absolute pointer-fine:end-2 pointer-fine:top-1/2 pointer-fine:-translate-y-1/2 pointer-fine:size-6",
            menu.isOpen && "opacity-100",
          )}
        >
          <MoreVertical />
        </IconButton>
      )}
      {!menu && reserveMenuSpace && <span aria-hidden="true" className="ms-1 hidden w-8 flex-shrink-0 pointer-coarse:block" />}
    </div>
  );
}
