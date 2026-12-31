"use client";

import { Fragment, useCallback, useEffect, useId, useRef, useState, type ComponentType, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ArrowLeft, ChevronLeft, ChevronRight, Download, MoreVertical, Puzzle, X } from "@/components/icons";
import { ContextMenu, ContextMenuItem } from "@/components/ui/context-menu";
import { ToolbarButton } from "@/components/ui/toolbar";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useFoldLevel } from "@/hooks/use-fold-level";
import { useIsTabInFront, useOwnsKeyboard } from "@/hooks/use-pane-context";
import { useCornerInUse } from "@/hooks/use-corner-in-use";
import { coverWindowRow } from "@/lib/desktop/window-row";
import { useFocusTrap } from "@/hooks/use-focus-trap";
import { useCloseBesideControls } from "@/hooks/use-close-beside-controls";
import { cn } from "@/lib/cn";
import { isAppShortcutBlocked } from "@/lib/keyboard";

export interface PreviewNeighbours {
  /** The previous and next previewable file of the folder, if any. */
  previous?: string | null;
  next?: string | null;
  onGo: (name: string) => void;
}

/** A backdrop click this soon after the preview opened is part of the click that opened it. */
export const BACKDROP_GRACE_MS = 400;

/**
 * `onClose` for a click on the area around the content. The rest of the
 * click that opened the preview (a double-click's second click, a
 * triple-click) is ignored, so it can't close the preview again (pim-3).
 */
export function useBackdropClose(onClose: () => void): () => void {
  const openedAt = useRef(0);
  useEffect(() => {
    openedAt.current = Date.now();
  }, []);
  return useCallback(() => {
    if (Date.now() - openedAt.current < BACKDROP_GRACE_MS) return;
    onClose();
  }, [onClose]);
}

/** A button of the bar, which moves into its ⋮ where there is no room. */
export interface PreviewAction {
  id: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  onClick: () => void;
  disabled?: boolean;
  testId?: string;
  /** A line before it in the bar: it does something else than the button before it. */
  apart?: boolean;
}

interface PreviewShellProps {
  name: string;
  onClose: () => void;
  /** Left out: no download button (a device policy turned downloads off). */
  onDownload?: () => void;
  /** What the bar always shows: a PDF's page number and search, a labelled button. */
  tools?: ReactNode;
  /** What is needed less often, in the ⋮ (Print, Open in new tab). A single one stands in the bar. */
  menuActions?: PreviewAction[];
  /** Buttons for how the file is seen (a PDF's zoom). They go into the ⋮ first. */
  viewActions?: PreviewAction[];
  /** Stands in the place of all of the bar's buttons while it is there. */
  search?: ReactNode;
  /** A key pressed while the preview has the keyboard, before anything else hears it. True: it was used. */
  onKey?: (e: KeyboardEvent) => boolean;
  neighbours?: PreviewNeighbours;
  /**
   * Who opened the file, when it wasn't the user ("Opened by the plugin X"):
   * a line of its own under the name, which stays on one line, so a long name
   * can't push it out of view.
   */
  source?: string;
  /**
   * `over-dialogs`: a file a plugin opened from its own dialog (api.ui.openFile)
   * shows over that dialog, which stays open under it. Left out: the page's
   * previews (attachments, Files), at `z-50`.
   */
  layer?: PreviewLayer;
  /** In a pane: opened from the preview there, which closing it goes back to. */
  nested?: boolean;
  children: ReactNode;
}

/** `pane`: in a tab or window of its own, which has the name and the close. No dialog. */
export type PreviewLayer = "page" | "over-dialogs" | "pane" | "area";

// Over plugin dialogs: the z-index of a plugin dialog and its popover
// (plugin-dialog-host.tsx). PluginFileViewerHost comes after PluginDialogHost
// in the layout, so at the same z-index the preview is painted over them. Not
// higher: what sits at z-[100001] stays over the preview, the lock screen, the
// session timeout dialog and a confirm or prompt the plugin opens on top.
const OVER_DIALOGS_Z = 100000;
const LAYER_CLASS: Record<Exclude<PreviewLayer, "pane" | "area">, string> = { page: "z-50", "over-dialogs": "z-[100000]" };

const NO_ACTIONS: PreviewAction[] = [];

// What moves into the ⋮ as the bar gets narrower.
const FOLD_VIEW = 1;
const FOLD_ACTIONS = 2;
const FOLD_NEIGHBOURS = 3;

/**
 * The one frame every file preview uses: a bar with the name, the file's
 * buttons and Close, ←/→ to the previous and next file of the folder, Escape
 * to close. In a pane the tab or window has the name and the close.
 */
export function PreviewShell({ name, onClose, onDownload, menuActions = NO_ACTIONS, tools, viewActions = NO_ACTIONS, search, onKey, neighbours, source, layer = "page", nested = false, children }: PreviewShellProps) {
  useCornerInUse();
  const inPane = layer === "pane";
  const inArea = layer === "area";
  const modal = !inPane && !inArea;
  useEffect(() => (modal ? coverWindowRow() : undefined), [modal]);
  const t = useTranslations("files");
  const tViewer = useTranslations("email_viewer");
  const sourceId = useId();
  const closeFromBackdrop = useBackdropClose(onClose);
  // Tab stays in the preview and the focus goes back to the file that was
  // opened when it closes. Escape is the listener below.
  const shellRef = useFocusTrap({ isActive: modal, restoreFocus: true });
  // Its own close goes to the bar's start when the window's close is at its end.
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const closeFirst = useCloseBesideControls(bar);
  const barRef = useRef<HTMLDivElement | null>(null);
  const toolsRef = useRef<HTMLDivElement>(null);
  const more = useContextMenu<null>();
  const ownsKeyboard = useOwnsKeyboard();
  const inFront = useIsTabInFront();
  const keysHere = modal || (ownsKeyboard && inFront);
  useEffect(() => {
    if (inArea) shellRef.current?.focus({ preventScroll: true });
  }, [inArea, shellRef]);

  // A single entry in a menu of its own saves nothing.
  const inMenu = menuActions.length > 1 ? menuActions : NO_ACTIONS;
  const fileActions: PreviewAction[] = [
    ...(inMenu.length > 0 ? NO_ACTIONS : menuActions),
    ...(onDownload ? [{ id: "download", label: t("download"), icon: Download, onClick: onDownload }] : []),
  ];
  const neighbourActions: PreviewAction[] = neighbours
    ? [
      { id: "previous", label: t("previous_file"), icon: ChevronLeft, disabled: !neighbours.previous, onClick: () => { if (neighbours.previous) neighbours.onGo(neighbours.previous); } },
      { id: "next", label: t("next_file"), icon: ChevronRight, disabled: !neighbours.next, onClick: () => { if (neighbours.next) neighbours.onGo(neighbours.next); } },
    ]
    : NO_ACTIONS;
  const fold = useFoldLevel(barRef, toolsRef, FOLD_NEIGHBOURS, [
    ...[...viewActions, ...fileActions, ...inMenu, ...neighbourActions].map((action) => action.id), !!tools, !!search, closeFirst, nested,
  ].join("|"));
  const foldActions = fold >= FOLD_ACTIONS && viewActions.length + fileActions.length + inMenu.length > 1;
  const foldNeighbours = fold >= FOLD_NEIGHBOURS;
  const folded = [
    ...(fold >= FOLD_VIEW ? viewActions : NO_ACTIONS),
    ...(foldActions ? fileActions : NO_ACTIONS),
    ...(foldNeighbours ? neighbourActions : NO_ACTIONS),
    ...inMenu,
  ];

  const close = (
    <ToolbarButton label={t("close_preview")} onClick={onClose}>
      <X />
    </ToolbarButton>
  );
  const button = ({ id, label, icon: Icon, onClick, disabled, testId }: PreviewAction) => (
    <ToolbarButton key={id} label={label} onClick={onClick} disabled={disabled} data-testid={testId}>
      <Icon />
    </ToolbarButton>
  );

  useEffect(() => {
    if (!onKey || !keysHere) return;
    const listener = (e: KeyboardEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (target && target !== document.body && !shellRef.current?.contains(target)) return;
      if (!onKey(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", listener, { capture: true });
    return () => window.removeEventListener("keydown", listener, { capture: true });
  }, [onKey, keysHere, shellRef]);

  useEffect(() => {
    if (inPane || !keysHere) return;
    // A dialog opened from the preview (Import to a mail folder…) sits on top:
    // the keys are its own.
    const inDialogAbove = (e: KeyboardEvent) => {
      const above = e.target instanceof Element ? e.target.closest('[role="dialog"], [role="alertdialog"]') : null;
      return !!above && !!shellRef.current && !shellRef.current.contains(above);
    };
    const keyInMenu = (e: KeyboardEvent) => e.target instanceof Element && !!e.target.closest('[role="menu"]');
    const elsewhere = (e: KeyboardEvent) => inArea && e.target instanceof Element && e.target !== document.body && !shellRef.current?.contains(e.target);
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // From a tab or a folder too, but not from the search or an open menu beside the file.
        if (elsewhere(e) && isAppShortcutBlocked(e)) return;
        // The dialog or menu closes first; the preview stays.
        if (inDialogAbove(e) || keyInMenu(e)) return;
        e.stopPropagation();
        onClose();
        return;
      }
    };
    // The arrows after the content's own keys: a zoomed image pans with them
    // and takes the key (preventDefault), the frame goes to the next file.
    const onArrow = (e: KeyboardEvent) => {
      if (e.defaultPrevented || elsewhere(e) || !neighbours || e.ctrlKey || e.metaKey || e.altKey || inDialogAbove(e) || keyInMenu(e)) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target?.closest("input, textarea, [contenteditable=true]")) return;
      const rtl = document.dir === "rtl";
      const forward = rtl ? "ArrowLeft" : "ArrowRight";
      const back = rtl ? "ArrowRight" : "ArrowLeft";
      if (e.key === forward && neighbours.next) {
        e.preventDefault();
        neighbours.onGo(neighbours.next);
      } else if (e.key === back && neighbours.previous) {
        e.preventDefault();
        neighbours.onGo(neighbours.previous);
      }
    };
    window.addEventListener("keydown", onEscape, { capture: true });
    window.addEventListener("keydown", onArrow);
    return () => {
      window.removeEventListener("keydown", onEscape, { capture: true });
      window.removeEventListener("keydown", onArrow);
    };
  }, [inPane, inArea, keysHere, onClose, neighbours, shellRef]);

  const line = <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-border" />;
  const buttons = search ?? (
    // Shrinks below its buttons, which is how the bar knows to fold (useFoldLevel).
    <div ref={toolsRef} className={cn("flex min-w-0 items-center gap-1", inPane ? "flex-1" : "ms-auto shrink justify-end")}>
      {tools}
      {fold < FOLD_VIEW && viewActions.map((action) => <Fragment key={action.id}>{action.apart && line}{button(action)}</Fragment>)}
      {inPane && <span className="flex-1" />}
      {!inPane && fold < FOLD_VIEW && viewActions.length > 0 && line}
      {!foldActions && fileActions.map(button)}
      {folded.length > 0 && (
        <ToolbarButton
          label={tViewer("more_actions")}
          active={more.contextMenu.isOpen}
          aria-haspopup="menu"
          aria-expanded={more.contextMenu.isOpen}
          onClick={(e) => {
            if (more.contextMenu.isOpen) more.closeContextMenu();
            else more.openContextMenuFrom(e.currentTarget, null, "end");
          }}
        >
          <MoreVertical />
        </ToolbarButton>
      )}
    </div>
  );
  // Beside the name, which is what they change. Beside a PDF's page number they would read as its pages.
  const neighbourButtons = !search && !foldNeighbours && neighbourActions.length > 0 && <div className="flex shrink-0 items-center gap-1">{neighbourActions.map(button)}</div>;
  const moreMenu = (
    <ContextMenu
      ref={more.menuRef}
      isOpen={more.contextMenu.isOpen}
      position={more.contextMenu.position}
      onClose={more.closeContextMenu}
      zIndex={layer === "over-dialogs" ? OVER_DIALOGS_Z : undefined}
    >
      {folded.map(({ id, label, icon, onClick, disabled, testId }) => (
        <ContextMenuItem key={id} icon={icon} label={label} disabled={disabled} testId={testId} onClick={() => { more.closeContextMenu(); onClick(); }} />
      ))}
    </ContextMenu>
  );

  if (inPane) {
    return (
      <div ref={shellRef} className="relative flex h-full min-h-0 flex-col bg-muted">
        <div ref={barRef} data-app-bar="" className="box-content flex h-14 shrink-0 items-center gap-1 border-b border-border bg-background px-3">
          {nested && close}
          {neighbourButtons}
          {nested && <span className="min-w-24 flex-1 truncate text-sm font-medium" title={name}>{name}</span>}
          {buttons}
        </div>
        {children}
        {moreMenu}
      </div>
    );
  }

  if (inArea) {
    return (
      <div
        ref={shellRef}
        role="region"
        aria-label={name}
        tabIndex={-1}
        data-pane="preview"
        className="relative flex h-full min-h-0 flex-col bg-muted outline-none"
      >
        <div ref={barRef} data-app-bar="" className="box-content flex h-14 shrink-0 items-center gap-1 border-b border-border bg-background px-3">
          <ToolbarButton label={t("close_preview")} onClick={onClose}>
            <ArrowLeft />
          </ToolbarButton>
          {neighbourButtons}
          <h3 className={cn("flex-1 truncate ps-1 text-sm font-medium", search ? "min-w-0" : "min-w-24")} title={name}>{name}</h3>
          {buttons}
        </div>
        {children}
        {moreMenu}
      </div>
    );
  }

  return (
    <div
      ref={shellRef}
      role="dialog"
      aria-modal="true"
      aria-label={name}
      aria-describedby={source ? sourceId : undefined}
      className={`fixed inset-0 ${LAYER_CLASS[layer === "over-dialogs" ? layer : "page"]} flex flex-col bg-black/80`}
      onClick={closeFromBackdrop}
    >
      {/* Full-screen under `viewport-fit=cover`: the bar pads itself out of
          the iOS status bar (#936). The insets are physical, so pl/pr. */}
      <div
        ref={(el) => { barRef.current = el; setBar(el); }}
        data-window-top-row=""
        className="box-content flex h-14 shrink-0 items-center gap-1 border-b border-border bg-background pl-[calc(0.75rem+env(safe-area-inset-left))] pr-[calc(0.75rem+env(safe-area-inset-right))] pt-[var(--app-top-inset)]"
        onClick={(e) => e.stopPropagation()}
      >
        {closeFirst && close}
        {neighbourButtons}
        <div className={cn("flex-1 ps-1", search ? "min-w-0 max-desk:hidden" : "min-w-24")}>
          <h3 className="truncate text-sm font-medium" title={name}>{name}</h3>
          {source && (
            <p id={sourceId} className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground" data-preview-source="">
              <Puzzle className="h-3 w-3 flex-shrink-0" aria-hidden="true" />
              <span className="truncate">{source}</span>
            </p>
          )}
        </div>
        {buttons}
        {!closeFirst && close}
      </div>
      {children}
      {moreMenu}
    </div>
  );
}
