"use client";

import type { ComponentPropsWithoutRef, ElementType, ReactNode, Ref } from "react";
import { ArrowLeft, type AppIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { SIDEBAR_HEAD, SIDEBAR_HEAD_BUTTON } from "@/components/layout/sidebar/sidebar-look";
import { SidebarHeading, SidebarItem, SidebarRule } from "@/components/layout/sidebar/sidebar-parts";
import { ResizeHandle } from "@/components/layout/resize-handle";
import { usePaneWidth } from "@/hooks/use-pane-width";
import { cn } from "@/lib/cn";

/**
 * The list of pages beside a page, which Settings and the admin console have:
 * a search field, the pages in their groups and what stands at its foot.
 * On a phone the list is a screen of its own. The rows, headings and lines are those of every sidebar (sidebar/sidebar-parts.tsx).
 */

interface PageListPaneProps {
  /** The list's name for screen readers. */
  label: string;
  /** The row that leads back to the mail, above the list. None in a tab. */
  back?: { label: string; onClick: () => void };
  search: ReactNode;
  footer: ReactNode;
  listRef?: Ref<HTMLElement>;
  tour?: string;
  /** The rows have a state at their end, which needs the width in a compact window too. */
  keepWidth?: boolean;
  children: ReactNode;
}

/** The column at the page's start, with the handle that sets its width. One width for both. */
export function PageListPane({ label, back, search, footer, listRef, tour, keepWidth, children }: PageListPaneProps) {
  const pane = usePaneWidth("settings-sidebar-width", { initial: 256, min: 180, max: 400 });
  return (
    <>
      <div
        data-pane="sidebar"
        data-side-pane=""
        className={cn(
          "border-e border-border bg-secondary flex flex-col shrink-0",
          // A compact desktop keeps more of its width for the page.
          !keepWidth && "max-lg:max-w-52",
          !pane.isResizing && "transition-[width] duration-300",
        )}
        style={{ width: `${pane.width}px` }}
      >
        {back && (
          <div data-app-bar="" className={SIDEBAR_HEAD}>
            <Button variant="ghost" size="sm" onClick={back.onClick} className={cn("w-full justify-start px-2", SIDEBAR_HEAD_BUTTON)}>
              <ArrowLeft className="w-4 h-4 me-2" />
              {back.label}
            </Button>
          </div>
        )}
        {/* Above the list, not in it: it stays when the list scrolls. */}
        <div className="px-2 pt-2 pb-1">{search}</div>
        <nav ref={listRef} aria-label={label} className="flex-1 overflow-y-auto pb-2" data-tour={tour} data-page-list="">
          {children}
        </nav>
        <div className="flex min-h-[calc(3.5rem+1px)] flex-col justify-center border-t border-border px-1 py-1">{footer}</div>
      </div>
      <ResizeHandle pane="sidebar" {...pane.handleProps} />
    </>
  );
}

/** Pages that belong together, with a line before them and a heading where they have one. */
export function PageListGroup({ heading, first, children }: { heading: string | null; first: boolean; children: ReactNode }) {
  return (
    <div>
      {heading ? <SidebarHeading label={heading} first={first} /> : !first && <SidebarRule />}
      {children}
    </div>
  );
}

type PageListRowProps<E extends ElementType> = {
  /** A button, or the link that opens the page. */
  as?: E;
  icon: AppIcon;
  label: string;
  /** The page is open. */
  active?: boolean;
  /** Indented under the page above it. */
  sub?: boolean;
  /** What stands at the row's end. */
  end?: ReactNode;
} & Omit<ComponentPropsWithoutRef<E>, "as" | "children" | "className">;

export function PageListRow<E extends ElementType = "button">({ as, icon: Icon, label, active = false, sub, end, ...buttonProps }: PageListRowProps<E>) {
  return (
    <SidebarItem
      as={as}
      icon={<Icon className="text-muted-foreground" />}
      label={label}
      depth={sub ? 1 : 0}
      isSelected={active}
      end={end || undefined}
      buttonProps={buttonProps}
    />
  );
}

/** A part of a page the search found, under the page's row: its name stands under the page's. */
export function PageListResult({ label, end, onClick }: { label: string; end?: ReactNode; onClick: () => void }) {
  return <SidebarItem icon={null} label={label} end={end || undefined} className="text-muted-foreground" onSelect={onClick} />;
}

/** The search found no page. */
export function PageListEmpty({ children }: { children: ReactNode }) {
  return <div className="px-3 py-6 text-sm text-muted-foreground text-center">{children}</div>;
}
