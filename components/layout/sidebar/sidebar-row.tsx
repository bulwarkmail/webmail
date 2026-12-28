"use client";

import { folderIconNamed } from "@/components/icons/folder-icon-choices";
import { mailboxRoleIcon } from "@/components/icons/mailbox-role-icon";
import { createContext, useContext, useRef, useId, ReactNode } from "react";
import { useTranslations } from "next-intl";
import {
  Folder,
  FolderOpen,
  User,
  BellOff,
  MoreVertical,
} from "@/components/icons";
import { cn } from "@/lib/cn";
import { SIDEBAR_COUNT_TOTAL, SIDEBAR_COUNT_UNREAD, SIDEBAR_ROW_BASE, SIDEBAR_ROW_DROP, SIDEBAR_ROW_IDLE, SIDEBAR_ROW_INSET, SIDEBAR_ROW_OPEN, SIDEBAR_ROW_STYLE } from "@/components/layout/sidebar/sidebar-look";
import { renderRowLead } from "@/components/layout/sidebar/sidebar-parts";
import { useShortenedText } from "@/hooks/use-shortened-text";
import { useLongPress } from "@/hooks/use-long-press";
import { useMediaQuery } from "@/hooks/use-media-query";
import { IconButton } from "@/components/ui/icon-button";
import { useSettingsStore } from "@/stores/settings-store";
import { usePolicyStore } from "@/stores/policy-store";
import { resolveFolderCounts, type FolderCountMode } from "@/lib/folder-counts";

/**
 * The folded column with its names shown (default layout): the pointer rests
 * on it, or the keyboard is in it. Every item keeps its place; the name and
 * count appear to the right of its icon. See Sidebar.
 */
export const RailLabelsContext = createContext(false);

// Without an icon chosen in Settings, icons and colours follow the JMAP role only.
export const getIconForMailbox = (role?: string, hasChildren?: boolean, isExpanded?: boolean, id?: string) => {
  if (id?.startsWith('shared-account-')) {
    return User;
  }

  const roleIcon = mailboxRoleIcon(role);
  if (roleIcon) return roleIcon;

  return hasChildren && isExpanded ? FolderOpen : Folder;
};

/**
 * The icon someone chose for this folder in Settings > Folders & tags, or null.
 * `id` is null for a folder of another login: the choices are the open one's.
 */
export function useChosenFolderIcon(id: string | null, role?: string | null) {
  const allowed = usePolicyStore((s) => s.isFeatureEnabled("folderIconsEnabled"));
  const icon = folderIconNamed(useSettingsStore((s) => (id ? s.folderIcons?.[id] : undefined)));
  // The plain folder on a folder without a role is what it has anyway, drawn open while it is expanded.
  return !allowed || (icon === Folder && !role) ? null : icon;
}

/** The icon of a folder of the open login, outside the tree: a favorite. */
export function FolderIcon({ id, role, isSelected, colorful }: { id: string; role?: string; isSelected: boolean; colorful: boolean }) {
  const Icon = useChosenFolderIcon(id, role) ?? getIconForMailbox(role, false, false, id);
  return <Icon className={getIconClass(isSelected, false, colorful, role)} />;
}

// Role tints from the theme's tokens (R11), so a theme recolours them and
// dark mode has its own values: the chart palette for the main roles.
// With colour-blind-safe colours on (<html data-cvd-palette="on">) each
// colour is swapped for one of the palette in lib/cvd-palette.ts. Written
// out in full so Tailwind generates the classes.
export const ROLE_ICON_COLOR: Record<string, string> = {
  inbox: "text-chart-1/80 [[data-cvd-palette=on]_&]:text-[#0072B2]",
  sent: "text-chart-2/80 [[data-cvd-palette=on]_&]:text-[#009E73]",
  drafts: "text-chart-5/80 [[data-cvd-palette=on]_&]:text-[#CC79A7]",
  trash: "text-muted-foreground",
  junk: "text-chart-4/80 [[data-cvd-palette=on]_&]:text-[#D55E00]",
  archive: "text-chart-3/80 [[data-cvd-palette=on]_&]:text-[#56B4E9]",
  shared: "text-info/80 [[data-cvd-palette=on]_&]:text-[#F0E442]",
  important: "text-warning/80 [[data-cvd-palette=on]_&]:text-[#E69F00]",
  memos: "text-warning/80 [[data-cvd-palette=on]_&]:text-[#E69F00]",
  scheduled: "text-info/80 [[data-cvd-palette=on]_&]:text-[#F0E442]",
  snoozed: "text-muted-foreground",
};

export function getIconClass(isSelected: boolean, isVirtual: boolean, colorful: boolean, roleKey?: string) {
  const base = "w-4 h-4 flex-shrink-0 transition-colors";
  if (isVirtual) return cn(base, "text-muted-foreground");
  if (colorful && roleKey && ROLE_ICON_COLOR[roleKey]) {
    return cn(base, ROLE_ICON_COLOR[roleKey]);
  }
  return cn(base, isSelected ? "text-foreground" : "text-foreground/80");
}

function SidebarRowCounts({
  unread,
  total,
  role,
  countMode,
}: {
  unread?: number;
  total?: number;
  role?: string | null;
  countMode?: FolderCountMode;
}) {
  const tShell = useTranslations('shell');
  const showFolderTotalCount = useSettingsStore(s => s.showFolderTotalCount);
  const mountainView = useSettingsStore(s => s.interfaceLayout === 'mountain-view');
  // Settings > Accessibility: unread counts as numbers, as a dot, or hidden.
  const unreadCountStyle = useSettingsStore(s => s.unreadCountStyle);
  const resolved = resolveFolderCounts({
    unread, total, role, mode: countMode,
    showTotalGlobally: showFolderTotalCount, mountainView,
  });
  const counts = unreadCountStyle === 'hidden' ? { ...resolved, unread: 0 } : resolved;
  const unreadDot = (
    <span aria-hidden="true" data-testid="folder-unread-dot" className="inline-block w-2 h-2 rounded-full bg-primary" />
  );
  // Mountain View counts one thing per row: what is unread, or for Drafts,
  // how many there are, since a draft is never unread.
  if (mountainView) {
    const showsTotal = counts.total > 0;
    const count = showsTotal ? counts.total : counts.unread;
    if (count === 0) return null;
    return (
      <span
        className={cn("ms-2 flex-shrink-0 text-xs tabular-nums", showsTotal ? "text-muted-foreground" : "font-bold text-foreground")}
        data-testid="folder-counts"
        data-unread={unread ?? 0}
        data-total={counts.total}
        // An unread count is said with the folder's name.
        aria-hidden={showsTotal ? undefined : true}
      >
        {!showsTotal && unreadCountStyle === 'dot' ? unreadDot : count.toLocaleString()}
      </span>
    );
  }
  const unreadCount = counts.unread;
  const totalCount = counts.total;

  if (unreadCount === 0 && totalCount === 0) return null;

  // Text, not a button: a click on the count opens the folder like the rest
  // of the row. It used to turn on an Unread filter and an "Inbox" search
  // scope that stayed and broke later searches (usability test 2026-11-04).
  const unreadNode = unreadCount > 0 ? (
    // Said with the folder's name already.
    <span data-folder-unread="" className={unreadCountStyle === 'dot' ? undefined : SIDEBAR_COUNT_UNREAD} aria-hidden="true">{unreadCountStyle === 'dot' ? unreadDot : unreadCount}</span>
  ) : null;

  return (
    <span
      className="ms-2 flex-shrink-0 flex items-baseline gap-1"
      data-folder-counts=""
      title={totalCount > 0 ? tShell("folder_counts", { unread: unreadCount, total: totalCount }) : tShell("folder_unread", { count: unreadCount })}
      data-testid="folder-counts"
      data-unread={unreadCount}
      data-total={totalCount}
    >
      {unreadNode}
      {unreadCount > 0 && totalCount > 0 && (
        <span className="text-xs text-muted-foreground" aria-hidden="true">/</span>
      )}
      {totalCount > 0 && <span className={SIDEBAR_COUNT_TOTAL}>{totalCount}</span>}
    </span>
  );
}

/**
 * What a row's menu handler needs from an event, for a menu opened by a
 * long-press (at the finger) or from the row's ⋮ (under the button).
 */
/**
 * R11: a name cut with an ellipsis gets a title with the full text. Measured
 * when the pointer arrives, since only then is the title shown: a shortened
 * form, or one the row's width still cuts.
 */
function titleIfCut(element: HTMLElement, full: string, shortened: boolean) {
  element.title = shortened || element.scrollWidth > element.clientWidth ? full : "";
}

function menuEventAt(element: HTMLElement, point?: { clientX: number; clientY: number }): React.MouseEvent {
  return {
    type: point ? "contextmenu" : "click",
    detail: 0,
    clientX: point?.clientX ?? 0,
    clientY: point?.clientY ?? 0,
    currentTarget: element,
    target: element,
    preventDefault: () => {},
    stopPropagation: () => {},
  } as unknown as React.MouseEvent;
}

interface SidebarRowProps {
  icon: ReactNode;
  label: string;
  originalName?: string;
  /** Progressively shorter renderings of `label`, longest first. The widest one
   *  that fits the row is shown; without this the full label is used. */
  labelCandidates?: string[];
  depth?: number;
  isSelected?: boolean;
  isVirtual?: boolean;
  /** No menu of its own, among rows that have one: on touch, keep the ⋮'s
   *  room so the count lines up with theirs. */
  reserveMenuSpace?: boolean;
  unread?: number;
  total?: number;
  onClick?: () => void;
  hasChildren?: boolean;
  isExpanded?: boolean;
  onExpandToggle?: () => void;
  isCollapsed: boolean;
  dropHandlers?: Record<string, unknown>;
  isValidDropTarget?: boolean;
  onContextMenu?: (e: React.MouseEvent) => void;
  /** New mail here does not notify (#1169). */
  muted?: boolean;
  /** Stable identifiers for integration tests (not user-visible). */
  testRole?: string | null;
  testName?: string;
  testMailboxId?: string;
  testLoginId?: string;
  testShared?: boolean;
  /** Names the row the same folded and unfolded, so the drawer opened by a
   *  hover can put the hovered item back under the pointer. */
  railKey?: string;
  /** Unread mail in subfolders that aren't shown under this row (folded to
   *  icons, or the folder closed), so it shows somewhere (mail-p3 p2-9). */
  subfolderUnread?: number;
  /** The counter setting, for a row that is not one folder (the unified
   *  "All …" rows); a folder's row reads its own from the settings. */
  countMode?: FolderCountMode;
  /** Drawn where a folder's counts go, for a row that is not a folder (a plugin's row). */
  trailing?: ReactNode;
  /** The row's test id; "folder-row" unless it is something else. */
  rowTestId?: string;
  /** A tooltip for the whole row. */
  title?: string;
}

export function SidebarRow({
  icon,
  label,
  originalName,
  labelCandidates,
  depth = 0,
  isSelected = false,
  isVirtual = false,
  reserveMenuSpace = false,
  unread,
  total,
  onClick,
  hasChildren = false,
  isExpanded = false,
  onExpandToggle,
  isCollapsed,
  dropHandlers,
  isValidDropTarget,
  onContextMenu,
  muted = false,
  testRole,
  testName,
  testMailboxId,
  testLoginId,
  testShared,
  railKey,
  subfolderUnread = 0,
  countMode: countModeProp,
  trailing,
  rowTestId = "folder-row",
  title: rowTitle,
}: SidebarRowProps) {
  const t = useTranslations('sidebar');
  const tShell = useTranslations('shell');
  const tP3 = useTranslations('mail_p3_list');
  const mutedId = useId();
  // The unread count is part of the folder's name ("Inbox, 3 unread"), also
  // with the sidebar collapsed, where no count is drawn. Hidden counts are
  // not said either; a dot still says the number.
  const unreadCountStyle = useSettingsStore(s => s.unreadCountStyle);
  const showFolderTotalCount = useSettingsStore(s => s.showFolderTotalCount);
  const mountainView = useSettingsStore(s => s.interfaceLayout === 'mountain-view');
  // Per-folder override from the folder settings (#982).
  const storedCountMode = useSettingsStore(s => (testMailboxId ? s.folderCountModes?.[testMailboxId] : undefined));
  const countMode = countModeProp ?? storedCountMode;
  const unreadForName = unreadCountStyle === 'hidden' ? 0 : resolveFolderCounts({
    unread, total, role: testRole, mode: countMode, showTotalGlobally: showFolderTotalCount, mountainView,
  }).unread;
  const subUnread = unreadCountStyle === 'hidden' ? 0 : subfolderUnread;
  const accessibleName = subUnread > 0
    ? (unreadForName > 0
        ? tP3('name_unread_sub', { name: label, count: unreadForName, sub: subUnread })
        : tP3('name_unread_only_sub', { name: label, sub: subUnread }))
    : unreadForName > 0 ? tShell('name_unread', { name: label, count: unreadForName }) : undefined;
  // Folded, the counter adds what the hidden subfolders hold: "Inbox 9" over
  // 442 unread below it read as if everything was read.
  const foldedUnread = unreadForName + subUnread;
  // The default layout's folded column: one grid of square items.
  const railItem = isCollapsed && !mountainView;
  // Its names shown: the item widens to the right, the icon stays where it
  // was (12px in, the centre of the 40px square) and the name and count
  // follow it, so nothing under the pointer moves.
  const railLabels = useContext(RailLabelsContext) && railItem;
  const hint = originalName ? `${label} (${originalName})` : undefined;
  const [labelRef, shortenedLabel] = useShortenedText(labelCandidates ?? [label]);
  // Touch has no right-click: a long-press opens the same menu (R7), and a
  // ⋮ shows it too.
  const rowRef = useRef<HTMLDivElement>(null);
  const hasMenu = !!onContextMenu && !isVirtual;
  // The ⋮ is for touch, where there is no right-click; rendered only there.
  const coarsePointer = useMediaQuery('(pointer: coarse)');
  const longPress = useLongPress((point) => {
    if (rowRef.current && onContextMenu) onContextMenu(menuEventAt(rowRef.current, point));
  }, hasMenu);
  // The whole row opens the folder, not just its button: the row's padding,
  // the chevron slot and the space around the count were dead (#1501). The
  // button stays the keyboard target; controls of their own keep their click.
  const openFromRow = !isVirtual && onClick
    ? (e: React.MouseEvent) => {
        if (!(e.target as Element).closest('button, a, input, [role="button"]')) onClick();
      }
    : undefined;

  return (
    <div
      ref={rowRef}
      {...(dropHandlers || {})}
      onClick={openFromRow}
      onContextMenu={onContextMenu}
      onTouchStart={hasMenu ? longPress.onTouchStart : undefined}
      onTouchMove={hasMenu ? longPress.onTouchMove : undefined}
      onTouchEnd={hasMenu ? longPress.onTouchEnd : undefined}
      onTouchCancel={hasMenu ? longPress.onTouchCancel : undefined}
      data-testid={rowTestId}
      title={rowTitle}
      data-mv-nav-row=""
      data-folder-row=""
      data-folder-account={rowTestId === "account-row" ? "" : undefined}
      // How deep the row sits in its tree (0 at the top), for themes: the indent
      // itself is an inline padding, which a stylesheet cannot read.
      data-depth={depth}
      data-folder-role={testRole ?? undefined}
      data-folder-name={testName ?? undefined}
      data-mailbox-id={testMailboxId ?? undefined}
      data-folder-login={testLoginId ?? undefined}
      data-shared={testShared ? 'true' : undefined}
      data-selected={isSelected ? 'true' : undefined}
      data-has-unread={(unread ?? 0) > 0 && testRole !== 'drafts' ? '' : undefined}
      data-rail-key={railKey ?? testMailboxId ?? undefined}
      style={railItem ? undefined : SIDEBAR_ROW_STYLE}
      className={cn(
        "group",
        SIDEBAR_ROW_BASE,
        // Folded, every item is the same square on one grid, as in Outlook's
        // folded pane: the button carries the hover and the selection, and a
        // bar at the column's edge marks the open one.
        // Mountain View's 72px rail keeps its own pill rows (globals.css).
        railItem
          ? "relative w-full justify-center py-px"
          : isCollapsed
            ? "w-full justify-center px-1"
            : SIDEBAR_ROW_INSET,
        openFromRow && "cursor-pointer select-none",
        railItem
          ? (isVirtual ? "text-muted-foreground" : isSelected ? "text-foreground font-semibold" : "text-foreground")
          : isVirtual
            ? "text-muted-foreground"
            : isSelected
              ? SIDEBAR_ROW_OPEN
              : SIDEBAR_ROW_IDLE,
        // Only a folder that takes the drop lights up. Elsewhere the pointer
        // says no (dropEffect none), as in a native mail client.
        isValidDropTarget && SIDEBAR_ROW_DROP
      )}
    >
      {railItem && isSelected && (
        <span aria-hidden="true" data-testid="folded-selected" data-folder-mark="" className="absolute z-10 start-0 top-1/2 -translate-y-1/2 h-5 w-[0.1875rem] rounded-e-full bg-primary" />
      )}
      {!isCollapsed && renderRowLead(hasChildren ? {
        depth,
        expanded: isExpanded,
        onToggle: onExpandToggle,
        testId: "folder-expand-toggle",
        label: isExpanded ? tShell('collapse_folder', { name: label }) : tShell('expand_folder', { name: label }),
        title: isExpanded ? t('collapse_tooltip') : t('expand_tooltip'),
      } : { depth })}

      <button
        onClick={() => !isVirtual && onClick?.()}
        disabled={isVirtual}
        aria-current={isSelected ? 'page' : undefined}
        aria-label={accessibleName ?? (isCollapsed ? label : undefined)}
        aria-describedby={muted && !isCollapsed ? mutedId : undefined}
        className={cn(
          "flex items-center gap-2 min-w-0 transition-colors",
          railItem
            ? cn(
                // 36px high: the icon sits 10px down, under the counter's
                // 12px, so the counter never covers the glyph.
                "relative w-full h-9 rounded-md focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2",
                // Padding that puts the icon where centring put it in the folded
                // square: min(folded width, 40px) less the icon, halved.
                railLabels ? "justify-start gap-3 ps-[calc((min(100%-13rem,2.5rem)-1rem)/2)] pe-2 text-start" : "justify-center max-w-10",
                !isVirtual && (isSelected ? "bg-primary/12" : "hover:bg-pane-hover"),
              )
            : isCollapsed ? "relative justify-center w-10 h-8" : "flex-1 text-start",
          isVirtual && "cursor-default select-none"
        )}
        // Folded, the name and count are only in the tooltip.
        title={isCollapsed && !railLabels ? (hint ?? accessibleName ?? label) : undefined}
        data-rail-labels={railLabels ? "" : undefined}
      >
        <span className="relative flex items-center justify-center flex-shrink-0 w-4 h-4" data-rail-icon={railItem ? "" : undefined}>
          {icon}
        </span>
        {railLabels && (
          <>
            <span
              ref={labelRef}
              data-testid="rail-label"
              className="flex-1 min-w-0 truncate"
              onPointerEnter={(e) => titleIfCut(e.currentTarget, hint ?? label, !!hint || shortenedLabel !== label)}
            >
              {shortenedLabel}
            </span>
            <SidebarRowCounts unread={unread} total={total} role={testRole} countMode={countMode} />
            {subUnread > 0 && (
              <span
                aria-hidden="true"
                data-testid="subfolder-unread"
                title={tP3('sub_unread', { sub: subUnread })}
                className="inline-block w-1.5 h-1.5 flex-shrink-0 rounded-full bg-primary/70"
              />
            )}
          </>
        )}
        {/* Folded to icons, a small counter at the icon's top corner (p2-9); the name says it already.
            With the names shown the count is beside the name instead. */}
        {isCollapsed && !railLabels && foldedUnread > 0 && (
          unreadCountStyle === 'dot' ? (
            <span aria-hidden="true" data-testid="folded-unread" className="absolute top-1.5 end-1.5 w-1.5 h-1.5 rounded-full bg-primary" />
          ) : (
            <span
              aria-hidden="true"
              data-testid="folded-unread"
              data-folder-unread=""
              className="absolute top-0 end-0 min-w-3 h-3 px-[0.1875rem] rounded-full bg-primary text-primary-foreground text-[0.5625rem] leading-3 font-semibold tabular-nums text-center"
            >
              {foldedUnread > 99 ? '99+' : foldedUnread}
            </span>
          )
        )}
        {!isCollapsed && (
          <>
            <span
              ref={labelRef}
              className="flex-1 truncate"
              title={hint ?? (shortenedLabel !== label ? label : undefined)}
              onPointerEnter={(e) => titleIfCut(e.currentTarget, hint ?? label, !!hint || shortenedLabel !== label)}
            >
              {shortenedLabel}
            </span>
            {muted && (
              <BellOff
                id={mutedId}
                className="w-3.5 h-3.5 flex-shrink-0 text-muted-foreground"
                aria-label={t('notifications_muted')}
                data-testid="folder-muted"
              />
            )}
          </>
        )}
      </button>
      {!isCollapsed && trailing}
      {/* Beside the row's button, not in it; a click on it opens the folder through the row. */}
      {!isCollapsed && (
        <SidebarRowCounts
          unread={unread}
          total={total}
          role={testRole}
          countMode={countMode}
        />
      )}
      {/* A closed folder whose subfolders hold unread mail: a dot after its count, said in its name. */}
      {!isCollapsed && subUnread > 0 && (
        <span
          aria-hidden="true"
          data-testid="subfolder-unread"
          title={tP3('sub_unread', { sub: subUnread })}
          className="ms-1.5 inline-block w-1.5 h-1.5 flex-shrink-0 rounded-full bg-primary/70"
        />
      )}
      {hasMenu && !isCollapsed && coarsePointer && (
        <IconButton
          label={t('folder_options', { name: label })}
          data-testid="folder-row-menu"
          className="ms-1 flex-shrink-0 text-muted-foreground"
          onClick={(e) => {
            e.stopPropagation();
            onContextMenu(menuEventAt(e.currentTarget));
          }}
        >
          <MoreVertical />
        </IconButton>
      )}
      {!hasMenu && reserveMenuSpace && !isCollapsed && coarsePointer && (
        <span aria-hidden="true" data-testid="folder-row-menu-space" className="ms-1 w-8 flex-shrink-0" />
      )}
    </div>
  );
}

/**
 * A folder of one's own on the folded strip, when there are several: the
 * folder glyph the other rows use, same size and stroke, with the folder's
 * first letter inside it. A letter in a box of its own looked like no other
 * icon in the column.
 */
export function FolderInitial({ name, className }: { name: string; className?: string }) {
  const initial = Array.from(name.trim())[0]?.toLocaleUpperCase() ?? '?';
  // The pack's folder glyph, with the initial drawn into its body.
  return (
    <Folder aria-hidden="true" data-testid="folder-initial-icon" className={className}>
      <text
        data-testid="folder-initial"
        x="12"
        y="13"
        textAnchor="middle"
        dominantBaseline="central"
        fill="currentColor"
        stroke="none"
        // 13.5 of 24 units: 9 px at the 16 px icon size, the smallest that
        // reads at 100 % (mail-p3, p2-9); 10 units was about 6 px.
        fontSize="13.5"
        fontWeight="700"
      >
        {initial}
      </text>
    </Folder>
  );
}
