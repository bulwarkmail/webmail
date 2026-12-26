/**
 * The parts of an app's sidebar as shapes, at the measures of the real ones
 * (components/layout/sidebar/sidebar-parts.tsx, sidebar-head.tsx).
 */
import type { ReactNode } from "react";
import { ChevronDown, Plus, type AppIcon } from "@/components/icons";
import { SIDEBAR_CHEVRON_SLOT, SIDEBAR_HEAD, SIDEBAR_HEADING, SIDEBAR_HEADING_FIRST, SIDEBAR_HEADING_RULED, SIDEBAR_ROW_BASE, SIDEBAR_ROW_INSET, SIDEBAR_ROW_OPEN, SIDEBAR_ROW_STYLE, sidebarRowPad } from "@/components/layout/sidebar/sidebar-look";
import { cn } from "@/lib/cn";
import { Bar } from "./kit";

export function SidebarHeadSkeleton({ title, action }: { title: ReactNode; action?: boolean }) {
  return (
    <div data-app-bar="" className={SIDEBAR_HEAD}>
      <span className="flex min-w-0 flex-1 ps-2">{title}</span>
      {action && (
        <span className="me-1 grid h-8 w-8 shrink-0 place-items-center pointer-coarse:me-2">
          <Plus className="w-4 h-4" />
        </span>
      )}
    </div>
  );
}

export function SidebarHeadingSkeleton({ first, w }: { first?: boolean; w: string }) {
  return (
    <div className={cn(SIDEBAR_HEADING, first ? SIDEBAR_HEADING_FIRST : SIDEBAR_HEADING_RULED, "px-2 text-muted-foreground")}>
      <span className="flex min-h-5 items-center gap-1.5">
        <ChevronDown className="w-3.5 h-3.5 flex-shrink-0" />
        <Bar className="h-2.5" w={w} />
      </span>
    </div>
  );
}

/** `children` is the name: its text, or a bar as wide as one. */
export function SidebarRowSkeleton({ icon: Icon, mark, selected, tab, className, children }: {
  icon?: AppIcon;
  /** Drawn in the icon's place: a calendar's box. */
  mark?: ReactNode;
  selected?: boolean;
  /** The page of Settings it stands for. */
  tab?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      data-nav-row=""
      data-folder-row=""
      data-mv-nav-row=""
      data-depth={0}
      data-selected={selected ? "true" : undefined}
      data-sk-settings-tab={tab}
      className={cn(SIDEBAR_ROW_BASE, SIDEBAR_ROW_INSET, selected ? SIDEBAR_ROW_OPEN : "text-foreground/85", className)}
      style={SIDEBAR_ROW_STYLE}
    >
      <span className="flex-shrink-0" style={{ width: sidebarRowPad(0) + SIDEBAR_CHEVRON_SLOT }} />
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <span className="flex h-4 w-4 flex-shrink-0 items-center justify-center">{Icon ? <Icon className="w-4 h-4" /> : mark}</span>
        <span className="flex h-lh min-w-0 flex-1 items-center">{children}</span>
      </span>
    </div>
  );
}
