import type { CSSProperties, ReactNode } from "react";
import { Cloud, Menu, Search, X } from "@/components/icons";
import { cn } from "@/lib/cn";
import type { BootSurface } from "@/lib/boot-skeleton/surfaces";
import { Bar, Block, SkeletonRegion, repeat, textWidth } from "./kit";
import { MailSkeletonBody } from "./mail-skeleton";
import { RailSkeleton } from "./shell";

export interface ProSkeletonProps {
  /** common.loading */
  label?: string;
}

const LINE = "1px solid rgba(128, 128, 128, 0.3)";
const STRIP_BORDER: CSSProperties = { borderBottom: LINE };
const DIVIDER: CSSProperties = { borderInlineStart: LINE };
/** Most tabs a strip draws; the boot script caps its count to match. */
const MAX_TABS = 8;
/** Most buttons the strip at the end draws; the boot script caps its count to match. */
const MAX_SIDE_BUTTONS = 8;
const BODIES: BootSurface[] = ["mail", "calendar", "tasks", "contacts", "files", "settings"];

/** ProTabBar: up to eight tabs, shown by CSS from the stored count. Mail, the first one, is its icon alone beside others. */
function TabStripSkeleton() {
  return (
    <div
      aria-hidden="true"
      data-pane-strip=""
      data-window-row-right=""
      className="relative flex items-stretch h-9 bg-secondary px-1 overflow-hidden flex-shrink-0 boot-no-strip:hidden"
      style={STRIP_BORDER}
    >
      {repeat(MAX_TABS, (i) => (
        <span
          data-sk-pro-tab=""
          data-pro-tab=""
          className={cn(
            "relative flex items-center gap-1.5 px-3 h-9 text-sm",
            "min-w-24 flex-1 basis-0 max-w-[200px]",
            "border-e border-border first:border-s",
          )}
        >
          <Block className="w-4 h-4 flex-shrink-0 rounded-sm" />
          <span data-sk-pro-tab-name="" className="flex-1 min-w-0">
            <Bar className="h-3 max-w-full" w={textWidth(i, 50, 30)} />
          </span>
          <span data-sk-pro-tab-close="" className="ms-auto -me-1.5 flex w-6 shrink-0 items-center justify-center text-muted-foreground">
            <X className="w-3 h-3" />
          </span>
          {/* The active tab's bottom edge hides the strip's border; the
              focused pane's active tab gets the accent top edge. */}
          <span className="absolute inset-x-0 -bottom-px h-px" style={{ backgroundColor: "inherit" }} />
          <span
            className="absolute inset-x-0 top-0 h-0.5"
            style={{ backgroundColor: "var(--sk-pro-tab-accent, transparent)" }}
          />
        </span>
      ))}
      <span className="flex-1 min-w-[8px]" />
    </div>
  );
}

/** The bar above the tabs (MvTopBar with `pro`). */
function TopBarSkeleton() {
  return (
    <div aria-hidden="true" data-top-bar="" className="hidden boot-top-bar:flex h-11 shrink-0 items-center gap-2 border-b border-border bg-secondary px-2">
      <span data-top-bar-part="start" className="flex-1 basis-0" />
      <span data-top-bar-search="" className="flex h-8 min-w-24 flex-[0_1_36rem] items-center gap-2 rounded-md bg-background px-3 text-sm text-muted-foreground">
        <Search className="h-4 w-4 shrink-0" />
        <Bar className="h-3" w="8rem" />
      </span>
      <span data-top-bar-part="end" className="flex flex-1 basis-0 items-center justify-end">
        <span data-app-menu-button="" className="flex h-9 w-9 items-center justify-center text-muted-foreground">
          <Menu className="h-5 w-5" />
        </span>
      </span>
    </div>
  );
}

/** The bar at the window's foot (StatusBar). */
function StatusBarSkeleton() {
  return (
    <div aria-hidden="true" data-status-bar="" className="hidden boot-status-bar:flex h-7 shrink-0 items-center border-t border-border bg-secondary px-1 text-muted-foreground">
      <Cloud className="ms-1 h-4 w-4" />
    </div>
  );
}

/** The side panel's column and its strip of icons at the window's end (MvSidePanel with `pro`). */
function SideStripSkeleton() {
  return (
    <>
      <div
        aria-hidden="true"
        data-side-panel=""
        className="hidden boot-side-panel:block shrink-0 border-s border-border bg-background"
        style={{ width: "var(--boot-side-panel-w, 300px)" }}
      />
      <div aria-hidden="true" data-side-rail="" className="hidden boot-side-strip:flex w-12 shrink-0 flex-col items-center gap-1 border-s border-border bg-background pt-2">
        {repeat(MAX_SIDE_BUTTONS, () => (
          <span data-sk-side-button="" className="hidden h-9 w-9 place-items-center">
            <Block className="h-5 w-5 rounded" />
          </span>
        ))}
      </div>
    </>
  );
}

/** One pane: its tab strip over the active tab's page. */
function PaneSkeleton({
  pane,
  bodies,
  className,
  renderBody,
}: {
  pane: "main" | "split";
  bodies: BootSurface[];
  className?: string;
  renderBody?: (surface: BootSurface) => ReactNode;
}) {
  return (
    <div data-sk-pro-pane={pane} className={cn("flex flex-1 flex-col overflow-hidden min-w-0 min-h-0", className)}>
      <TabStripSkeleton />
      <div data-tab-bodies="" className="@container relative flex flex-1 flex-col overflow-hidden min-w-0 min-h-0">
        {bodies.map((surface) => (
          <div key={surface} data-sk-pro-body={surface} className="absolute inset-0 overflow-hidden">
            <div className="flex h-full min-h-0 overflow-hidden">
              {renderBody ? renderBody(surface) : <MailSkeletonBody embedded />}
            </div>
          </div>
        ))}
        {/* A message, folder, search or compose tab: no page skeleton of its own. */}
        <div data-sk-pro-body="other" className="absolute inset-0 overflow-hidden bg-background" />
      </div>
    </div>
  );
}

/**
 * The Pro frame alone. AppShellSkeleton draws it in place of a standard
 * page's frame when Pro is about to take that page over; `data-pro-shell`
 * keeps a skeleton inside the real Pro shell from doing that again.
 */
export function ProFrameSkeleton({
  label,
  className,
  surface,
  renderBody,
}: ProSkeletonProps & {
  className?: string;
  /**
   * Set when this frame stands in for a standard page Pro is about to take
   * over. Its panes are then drawn empty (tab strips only): the frame doesn't
   * move on the hop to /pro, and the page's body, which would otherwise be in
   * every standard page's HTML a second and third time for the few who use
   * Pro, fills in once /pro has loaded. /pro's own HTML draws the bodies.
   */
  surface?: BootSurface;
  renderBody?: (surface: BootSurface) => ReactNode;
}) {
  const bodies = surface ? [] : BODIES;
  return (
    <SkeletonRegion
      surface="pro"
      label={label}
      className={cn("flex flex-col h-dvh bg-background overflow-hidden pt-[var(--app-top-inset)]", className)}
    >
      <div data-pro-shell="" className="flex flex-1 overflow-hidden">
        <RailSkeleton pro className="flex boot-no-pro-rail:hidden" />
        <div className="flex flex-1 flex-col min-w-0">
          <TopBarSkeleton />
          <div className="relative flex flex-row flex-1 overflow-hidden min-h-0 min-w-0">
            <PaneSkeleton pane="main" bodies={bodies} renderBody={renderBody} />
            <div
              aria-hidden="true"
              className="hidden boot-pro-split:block boot-pro-split-left:-order-1 flex-shrink-0 w-px"
              style={DIVIDER}
            />
            <PaneSkeleton pane="split" bodies={bodies} renderBody={renderBody} className="hidden boot-pro-split:flex boot-pro-split-left:order-first" />
            <SideStripSkeleton />
          </div>
          <StatusBarSkeleton />
        </div>
      </div>
    </SkeletonRegion>
  );
}
