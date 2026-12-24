"use client";

import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type ReactNode, type WheelEvent } from "react";
import { useTranslations } from "next-intl";
import { X, AppWindow, ChevronDown, Columns2, CopyX, ExternalLink, History } from "@/components/icons";
import { ContextMenu, ContextMenuCheckItem, ContextMenuItem, ContextMenuSeparator, ContextMenuSubMenu } from "@/components/ui/context-menu";
import { IconButton } from "@/components/ui/icon-button";
import { proPanelElementId, proTabElementId } from "@/components/pro/pro-tab-bodies";
import { ProTabIcon, useTabName } from "@/components/pro/pro-tab-looks";
import { tabUrl } from "@/components/pro/pro-tab-address";
import { moveTabToWindow, useTabWindows } from "@/components/pro/pro-tab-windows";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useCvdColor } from "@/hooks/use-cvd-color";
import { useAccountStore } from "@/stores/account-store";
import { useSettingsStore } from "@/stores/settings-store";
import { cn } from "@/lib/cn";
import { isDesktopApp } from "@/lib/desktop/bridge";
import { isStandaloneDisplayMode } from "@/lib/standalone-display";
import { useRestoredTabTitles } from "@/hooks/use-restored-tab-titles";
import { canCloseTab, loginOfTab, useProTabStore, type ProTab, type ProPaneId } from "@/stores/pro-tab-store";
import { EMAIL_SOURCES_DRAG_MIME, parseEmailSourcesPayload, type EmailDragSource } from "@/lib/email-drag-payload";
import {
  PRO_TAB_DRAG_MIME,
  MAILBOX_DRAG_MIME,
  dragKindFromTypes,
  parseMailboxDragPayload,
  type MailboxDragPayload,
} from "@/components/pro/pro-shell-drop";

export { PRO_TAB_DRAG_MIME };

interface ProTabBarProps {
  /** The pane this strip belongs to - it renders only that pane's tabs. */
  paneId: ProPaneId;
  tabs: ProTab[];
  activeTabId: string | null;
  /** Whether this strip's pane holds keyboard/interaction focus. */
  isFocused: boolean;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  /** Fires on tab drag start/end so the shell can show body drop zones. */
  onDragStateChange?: (dragging: boolean, tabId: string | null) => void;
  /** Emails dragged from a message list and dropped on this strip. */
  onEmailDrop?: (sources: EmailDragSource[]) => void;
  /** A sidebar folder dragged onto this strip - opens it as a folder tab. */
  onFolderDrop?: (payload: MailboxDragPayload) => void;
  /** Which side of the window it is on while there are two strips. */
  side?: "left" | "right";
  /** Buttons of the shell before the first tab and after the last. */
  start?: ReactNode;
  end?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

type DropIndicator = { targetId: string; edge: "before" | "after" } | null;

/** Scrolls the strip by the least that shows the whole tab. Rects are physical, so this holds in RTL too. */
export function revealInStrip(strip: HTMLElement, tab: HTMLElement): void {
  const s = strip.getBoundingClientRect();
  const r = tab.getBoundingClientRect();
  if (r.left < s.left) strip.scrollLeft -= s.left - r.left;
  else if (r.right > s.right) strip.scrollLeft += r.right - s.right;
}

export function ProTabBar({
  paneId,
  tabs,
  activeTabId,
  isFocused,
  onActivate,
  onClose,
  onDragStateChange,
  onEmailDrop,
  onFolderDrop,
  side,
  start,
  end,
  className,
  style,
}: ProTabBarProps) {
  const t = useTranslations("pro_tabs");
  const labelOf = useTabName();
  const loadedTabIds = useProTabStore((s) => s.loadedTabIds);
  const closedTabs = useProTabStore((s) => s.closedTabs);
  const allTabs = useProTabStore((s) => s.tabs);
  const severalTabs = allTabs.length > 1;
  const { contextMenu, openContextMenu, closeContextMenu, menuRef } = useContextMenu<ProTab>();
  const allTabsMenu = useContextMenu<true>();
  const tabWindows = useTabWindows();
  // Whose message, folder or draft it is, with the dot the lists use for accounts.
  const accounts = useAccountStore((s) => s.accounts);
  const showAccountDot = useSettingsStore((s) => s.showAccountDot);
  const cvd = useCvdColor();
  const accountOf = (tab: ProTab) => {
    if (accounts.length < 2) return undefined;
    const login = loginOfTab(tab);
    return login ? accounts.find((account) => account.id === login) : undefined;
  };
  const accountName = (account: { label?: string; email: string }) => account.label || account.email;
  const reorderTab = useProTabStore((s) => s.reorderTab);
  useRestoredTabTitles(tabs);

  const [dropIndicator, setDropIndicator] = useState<DropIndicator>(null);
  // True while an email or folder payload hovers the strip (both drop "anywhere").
  const [isPayloadDragOver, setIsPayloadDragOver] = useState(false);
  const dragLeaveTimer = useRef<number | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);
  // Whether some tabs are out of sight: then a menu at the end lists them all.
  const [overflows, setOverflows] = useState(false);

  // A strip fuller than its pane scrolls, so the active tab has to be brought
  // into view: a tab that just opened lands past the end. Also when the strip
  // itself gets narrower (a split opens, the window shrinks).
  const tabCount = tabs.length;
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip || !activeTabId) return;
    const reveal = () => {
      const active = strip.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activeTabId)}"]`);
      if (active) revealInStrip(strip, active);
      setOverflows(strip.scrollWidth > strip.clientWidth + 1);
    };
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(reveal);
    ro.observe(strip);
    return () => ro.disconnect();
  }, [activeTabId, tabCount]);
  useEffect(() => () => {
    if (dragLeaveTimer.current !== null) window.clearTimeout(dragLeaveTimer.current);
  }, []);

  // The strip draws no scrollbar: an ordinary mouse wheel moves along it.
  const handleStripWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (e.deltaX !== 0 || e.deltaY === 0) return;
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    e.currentTarget.scrollLeft += rtl ? -e.deltaY : e.deltaY;
  };

  const linkOf = (tab: ProTab) => tabUrl(tab, tab.id === activeTabId && isFocused);
  const dragKind = (e: DragEvent) => dragKindFromTypes(e.dataTransfer.types);

  const handleDragStart = (e: DragEvent<HTMLDivElement>, tab: ProTab) => {
    e.dataTransfer.setData(PRO_TAB_DRAG_MIME, tab.id);
    // Its address, for the browser's own tab bar: that opens a copy, and this tab stays.
    const url = isDesktopApp() ? null : linkOf(tab);
    if (url) {
      e.dataTransfer.setData("text/uri-list", url);
      e.dataTransfer.setData("text/plain", url);
    }
    e.dataTransfer.effectAllowed = url ? "copyMove" : "move";
    onDragStateChange?.(true, tab.id);
  };

  const handleDragEnd = () => {
    setDropIndicator(null);
    setIsPayloadDragOver(false);
    onDragStateChange?.(false, null);
  };

  const handleTabDragOver = (e: DragEvent<HTMLDivElement>, tab: ProTab) => {
    const kind = dragKind(e);
    if (!kind) return;
    e.preventDefault();
    if (kind === "email" || kind === "folder") {
      // Emails/folders can land anywhere on the strip - no per-tab insertion caret.
      e.dataTransfer.dropEffect = "copy";
      setIsPayloadDragOver(true);
      return;
    }
    e.dataTransfer.dropEffect = "move";
    const rect = e.currentTarget.getBoundingClientRect();
    const inFirstHalf = e.clientX < rect.left + rect.width / 2;
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    // Nothing goes before Mail.
    const edge: "before" | "after" = inFirstHalf !== rtl && tab.kind !== "mail" ? "before" : "after";
    setDropIndicator((prev) =>
      prev && prev.targetId === tab.id && prev.edge === edge
        ? prev
        : { targetId: tab.id, edge },
    );
    if (dragLeaveTimer.current !== null) {
      window.clearTimeout(dragLeaveTimer.current);
      dragLeaveTimer.current = null;
    }
  };

  const handleStripDragLeave = (e: DragEvent<HTMLDivElement>) => {
    const next = e.relatedTarget as Node | null;
    if (next && e.currentTarget.contains(next)) return;
    if (dragLeaveTimer.current !== null) window.clearTimeout(dragLeaveTimer.current);
    dragLeaveTimer.current = window.setTimeout(() => {
      setDropIndicator(null);
      setIsPayloadDragOver(false);
      dragLeaveTimer.current = null;
    }, 40);
  };

  /** Dropped email/folder payloads - anything that isn't a tab reorder. */
  const handlePayloadDrop = (e: DragEvent<HTMLDivElement>): boolean => {
    if (e.dataTransfer.types.includes(MAILBOX_DRAG_MIME)) {
      const payload = parseMailboxDragPayload(e.dataTransfer.getData(MAILBOX_DRAG_MIME));
      if (payload) onFolderDrop?.(payload);
      return true;
    }
    if (!e.dataTransfer.types.includes(EMAIL_SOURCES_DRAG_MIME)) return false;
    const sources = parseEmailSourcesPayload(e.dataTransfer.getData(EMAIL_SOURCES_DRAG_MIME));
    if (sources.length > 0) onEmailDrop?.(sources);
    return true;
  };

  const handleTabDrop = (e: DragEvent<HTMLDivElement>, tab: ProTab) => {
    const kind = dragKind(e);
    if (!kind) return;
    e.preventDefault();
    if (kind === "email" || kind === "folder") {
      handlePayloadDrop(e);
      handleDragEnd();
      return;
    }
    const draggedId = e.dataTransfer.getData(PRO_TAB_DRAG_MIME);
    if (!draggedId || draggedId === tab.id) {
      handleDragEnd();
      return;
    }
    const edge = dropIndicator?.targetId === tab.id ? dropIndicator.edge : "after";
    reorderTab(draggedId, tab.id, edge);
    handleDragEnd();
  };

  const handleStripEndDrop = (e: DragEvent<HTMLDivElement>) => {
    const kind = dragKind(e);
    if (!kind) return;
    e.preventDefault();
    if (kind === "email" || kind === "folder") {
      handlePayloadDrop(e);
      handleDragEnd();
      return;
    }
    const draggedId = e.dataTransfer.getData(PRO_TAB_DRAG_MIME);
    if (!draggedId) {
      handleDragEnd();
      return;
    }
    const last = tabs[tabs.length - 1];
    if (last && last.id !== draggedId) {
      reorderTab(draggedId, last.id, "after");
    }
    handleDragEnd();
  };

  const focusTab = (id: string) => {
    onActivate(id);
    requestAnimationFrame(() => document.getElementById(proTabElementId(id))?.focus());
  };

  // The keyboard: Home and End go to the first and last tab, Delete closes one, ← and → go to the previous or next tab, Alt+Shift+← / →
  // move the tab itself (the order is otherwise drag-only, WCAG 2.1.1).
  const handleTabKeyDown = (e: KeyboardEvent<HTMLDivElement>, tab: ProTab, index: number) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onActivate(tab.id);
      return;
    }
    if (e.ctrlKey || e.metaKey) return;
    if (e.key === "Delete" && canCloseTab(tab, allTabs) && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      // The tab in front afterwards takes the focus, as this one goes.
      onClose(tab.id);
      requestAnimationFrame(() => {
        const strips = document.querySelectorAll<HTMLElement>('[data-pane-strip] [role="tab"][aria-selected="true"]');
        if (document.activeElement === document.body) strips[0]?.focus();
      });
      return;
    }
    const toEnd = e.key === "Home" ? tabs[0] : e.key === "End" ? tabs[tabs.length - 1] : undefined;
    if (toEnd && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      focusTab(toEnd.id);
      return;
    }
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const step = (e.key === "ArrowRight") !== rtl ? 1 : -1;
    const other = tabs[index + step];
    if (!other) return;
    e.preventDefault();
    if (e.altKey && e.shiftKey) {
      reorderTab(tab.id, other.id, step > 0 ? "after" : "before");
      return;
    }
    if (e.altKey || e.shiftKey) return;
    focusTab(other.id);
  };

  const handleStripEndDragOver = (e: DragEvent<HTMLDivElement>) => {
    const kind = dragKind(e);
    if (!kind) return;
    e.preventDefault();
    if (kind === "email" || kind === "folder") {
      e.dataTransfer.dropEffect = "copy";
      setIsPayloadDragOver(true);
      return;
    }
    e.dataTransfer.dropEffect = "move";
    const last = tabs[tabs.length - 1];
    if (last) {
      setDropIndicator({ targetId: last.id, edge: "after" });
    }
  };

  const menuTab = contextMenu.data;
  const canMoveToWindow = menuTab ? tabWindows(menuTab) : false;
  // An app in a window of its own has no browser tabs beside it.
  const menuLink = menuTab && !isDesktopApp() && !isStandaloneDisplayMode() ? linkOf(menuTab) : null;

  return (
    <div
      className={cn(
        "relative flex items-stretch h-9 bg-secondary flex-shrink-0",
        isPayloadDragOver && "bg-primary/10",
        className,
      )}
      style={{ borderBottom: '1px solid rgba(128, 128, 128, 0.3)', ...style }}
      data-pane-strip={paneId}
      data-window-top-row
      onDragLeave={handleStripDragLeave}
    >
      {/* Owns the tabs without holding them: a list of tabs may hold nothing else, and each
          tab has its close button beside it. */}
      <div
        role="tablist"
        aria-label={side ? t(side === "left" ? "strip_left" : "strip_right") : t("strip")}
        aria-owns={tabs.map((tab) => proTabElementId(tab.id)).join(" ")}
      />
      {start}
      <div ref={stripRef} onWheel={handleStripWheel} data-tab-scroller="" className="flex flex-1 min-w-0 items-stretch px-1 overflow-x-auto scroll-hidden">
        {tabs.map((tab, index) => {
          const isActive = tab.id === activeTabId;
          const isFocusedActive = isActive && isFocused;
          const label = labelOf(tab);
          const account = accountOf(tab);
          const closeable = canCloseTab(tab, allTabs);
          // Mail beside others is a pinned tab: always there, always first, so its icon says it.
          const pinned = tab.kind === "mail" && severalTabs;
          const tip = account ? `${label}\n${accountName(account)}` : label;
          const showBefore = dropIndicator?.targetId === tab.id && dropIndicator.edge === "before";
          const showAfter = dropIndicator?.targetId === tab.id && dropIndicator.edge === "after";
          return (
            <div
              key={tab.id}
              data-pro-tab=""
              data-active={isActive ? "" : undefined}
              className={cn(
                "relative h-9 min-w-24 flex-1 basis-0 max-w-[200px] text-sm select-none transition-colors",
                "border-e border-border first:border-s",
                isActive
                  ? "bg-background text-foreground"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
                isFocusedActive && "font-medium",
              )}
              style={{
                ...(isActive ? { borderRightColor: 'rgba(128, 128, 128, 0.3)', borderLeftColor: 'rgba(128, 128, 128, 0.3)' } : {}),
                // Here and not in a class: a theme gives its tabs a least width. As in the skeleton (app/boot-skeleton.css).
                ...(pinned ? { flex: 'none', minWidth: 0, width: closeable ? 68 : 44 } : {}),
              }}
            >
              <div
                role="tab"
                id={proTabElementId(tab.id)}
                aria-selected={isActive}
                aria-controls={loadedTabIds.includes(tab.id) ? proPanelElementId(tab.id) : undefined}
                tabIndex={isActive ? 0 : -1}
                aria-keyshortcuts={closeable ? "Alt+Shift+ArrowLeft Alt+Shift+ArrowRight Delete" : "Alt+Shift+ArrowLeft Alt+Shift+ArrowRight"}
                onKeyDown={(e) => handleTabKeyDown(e, tab, index)}
                data-tab-id={tab.id}
                data-pane-id={tab.paneId}
                draggable
                title={tip}
                // A press has answered what the tooltip is for: it goes, until the pointer comes back.
                onPointerDown={(e) => e.currentTarget.removeAttribute("title")}
                onPointerLeave={(e) => e.currentTarget.setAttribute("title", tip)}
                onClick={() => onActivate(tab.id)}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    if (closeable) onClose(tab.id);
                  }
                }}
                onContextMenu={(e) => openContextMenu(e, tab)}
                onDragStart={(e) => handleDragStart(e, tab)}
                onDragOver={(e) => handleTabDragOver(e, tab)}
                onDrop={(e) => handleTabDrop(e, tab)}
                onDragEnd={handleDragEnd}
                className={cn(
                  "flex h-full w-full items-center gap-1.5 ps-3 cursor-pointer",
                  closeable ? "pe-8" : "pe-3",
                )}
              >
                <ProTabIcon tab={tab} className={cn("w-4 h-4 flex-shrink-0", isFocusedActive && "text-primary")} />
                {account && showAccountDot && (
                  <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: cvd(account.avatarColor) }} data-account-dot="" aria-hidden="true" />
                )}
                <span className={pinned ? "sr-only" : "truncate flex-1 min-w-0"}>{label}</span>
                {account && <span className="sr-only">{`, ${accountName(account)}`}</span>}
              </div>

              {closeable && (
                <button
                  type="button"
                  data-tab-close=""
                  onClick={() => onClose(tab.id)}
                  className={cn(
                    "absolute end-1.5 top-1/2 -translate-y-1/2 flex items-center justify-center w-6 h-6 rounded-sm transition-colors",
                    "text-muted-foreground hover:bg-muted-foreground/20 hover:text-foreground",
                  )}
                  aria-label={t("close_tab", { title: label })}
                  tabIndex={isActive ? 0 : -1}
                >
                  <X className="w-3 h-3" />
                </button>
              )}

              {isActive && (
                <span
                  className="pointer-events-none absolute left-0 right-0 -bottom-px h-px bg-background"
                  aria-hidden="true"
                />
              )}
              {/* Focused pane affordance: the active tab of the focused pane
                  carries an accent top edge, so it's always visible which side
                  of a split the next click/open will affect. */}
              {isFocusedActive && (
                <span
                  className="pointer-events-none absolute left-0 right-0 top-0 h-0.5 bg-primary"
                  data-tab-line=""
                  aria-hidden="true"
                />
              )}

              {showBefore && (
                <span
                  className="pointer-events-none absolute top-1 bottom-1 start-0 w-0.5 -translate-x-1/2 rtl:translate-x-1/2 bg-primary rounded-full"
                  aria-hidden="true"
                />
              )}
              {showAfter && (
                <span
                  className="pointer-events-none absolute top-1 bottom-1 end-0 w-0.5 translate-x-1/2 rtl:-translate-x-1/2 bg-primary rounded-full"
                  aria-hidden="true"
                />
              )}
            </div>
          );
        })}

        {/* Trailing area soaks up drops past the last tab. */}
        <div
          className="flex-1 min-w-[8px]"
          onDragOver={handleStripEndDragOver}
          onDrop={handleStripEndDrop}
          aria-hidden="true"
        />
      </div>

      {overflows && (
        <IconButton
          label={t("all_tabs")}
          aria-haspopup="menu"
          aria-expanded={allTabsMenu.contextMenu.isOpen}
          onClick={(e) => allTabsMenu.openContextMenuFrom(e.currentTarget, true, "end")}
          className="h-full w-9 shrink-0 rounded-none text-muted-foreground"
          data-testid="pro-all-tabs"
        >
          <ChevronDown />
        </IconButton>
      )}
      {end}
      <ContextMenu
        ref={allTabsMenu.menuRef}
        isOpen={allTabsMenu.contextMenu.isOpen}
        position={allTabsMenu.contextMenu.position}
        onClose={allTabsMenu.closeContextMenu}
        label={t("all_tabs")}
      >
        {tabs.map((tab) => {
          const account = accountOf(tab);
          return (
            <ContextMenuCheckItem
              key={tab.id}
              icon={({ className: size }) => <ProTabIcon tab={tab} className={size} />}
              kind="radio"
              label={labelOf(tab)}
              hint={account ? accountName(account) : undefined}
              checked={tab.id === activeTabId}
              onClick={() => { allTabsMenu.closeContextMenu(); focusTab(tab.id); }}
            />
          );
        })}
      </ContextMenu>

      <ContextMenu ref={menuRef} isOpen={contextMenu.isOpen} position={contextMenu.position} onClose={closeContextMenu} label={menuTab ? labelOf(menuTab) : undefined}>
        {menuTab && (
          <>
            <ContextMenuItem icon={X} label={t("close")} disabled={!canCloseTab(menuTab, allTabs)} onClick={() => { closeContextMenu(); onClose(menuTab.id); }} testId="pro-tab-close" />
            <ContextMenuItem
              icon={CopyX}
              label={t("close_others")}
              disabled={!tabs.some((tab) => tab.closeable && tab.id !== menuTab.id)}
              onClick={() => { closeContextMenu(); useProTabStore.getState().requestCloseOthers(menuTab.id); }}
              testId="pro-tab-close-others"
            />
            <ContextMenuSubMenu icon={History} label={t("recently_closed")} disabled={closedTabs.length === 0} testId="pro-tab-closed">
              {closedTabs.map((tab) => (
                <ContextMenuItem key={tab.id} icon={({ className: size }) => <ProTabIcon tab={tab} className={size} />} label={labelOf(tab)} onClick={() => { closeContextMenu(); useProTabStore.getState().reopenClosedTab(tab.id); }} />
              ))}
            </ContextMenuSubMenu>
            <ContextMenuSeparator />
            <ContextMenuItem
              icon={Columns2}
              label={t("move_to_side")}
              disabled={!severalTabs}
              onClick={() => { closeContextMenu(); useProTabStore.getState().moveTabToPane(menuTab.id, menuTab.paneId === "main" ? "split" : "main"); }}
              testId="pro-tab-move-side"
            />
            {menuLink && (
              // Without an opener, or the browser hands the new one this window's session storage.
              <ContextMenuItem icon={AppWindow} label={t("open_in_browser_tab")} onClick={() => { closeContextMenu(); window.open(menuLink, "_blank", "noopener"); }} testId="pro-tab-browser-tab" />
            )}
            {canMoveToWindow && (
              <ContextMenuItem icon={ExternalLink} label={t("move_to_window")} onClick={() => { closeContextMenu(); moveTabToWindow(menuTab); }} testId="pro-tab-move-window" />
            )}
          </>
        )}
      </ContextMenu>
    </div>
  );
}
