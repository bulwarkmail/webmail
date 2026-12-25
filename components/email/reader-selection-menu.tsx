"use client";

// Selected text in a message body, for plugins: the right-click menu on it
// (the reader-selection-menu surface, api.ui.setActions), the selection the
// reader's side panel gets as a prop, and the onTextSelectionChange hook.
// An HTML body lives in a sandboxed iframe whose selection the page never
// sees, so the body's own document is watched; a plain-text body sits in the
// page and is watched through the document's selection.
//
// The menu replaces the browser's own for a gated link or plugin entries.
// Copy is kept, since the menu replaces the one that had it.
//
// On a touch screen a long press selects text and brings up the system's own
// selection bar, and iOS sends no contextmenu at all. There, once a selection
// has settled and plugins have entries for it, a button at the bottom of the
// screen (clear of the system bar, which stands at the selection) opens the
// same menu.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { noteReaderSelection } from "@/lib/plugin-sandbox/app-context";
import { useTranslations } from "next-intl";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { PluginActions, usePluginActions } from "@/components/plugins/plugin-actions";
import { useContextMenu } from "@/hooks/use-context-menu";
import { Copy, ExternalLink, Puzzle } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { uiHooks } from "@/lib/plugin-hooks";
import { copyWithToast } from "@/lib/clipboard";
import { HELD_LINKS, frameWebAddress } from "@/lib/email-frame-links";

export const READER_SELECTION_SURFACE = "reader-selection-menu";
/** How long after the last change the selection goes to plugins. */
export const BODY_SELECTION_DELAY_MS = 150;

export interface ReaderSelectionTarget {
  emailId: string | undefined;
  text: string;
  link?: { address: string; gated: string };
}

export interface Point { x: number; y: number }

/**
 * Where a contextmenu event inside a body iframe is on the page: the frame's
 * offset plus the event's position, scaled when the body was shrunk to fit a
 * narrow screen. The keyboard (Shift+F10, the Menu key) fires the event at
 * 0,0: then the point is under the selection or the focused link.
 */
export function bodyMenuPoint(
  e: { clientX: number; clientY: number },
  doc: Document,
  frame: HTMLIFrameElement | null,
  link?: Element,
): Point {
  let x = e.clientX;
  let y = e.clientY;
  if (!x && !y) {
    const sel = doc.getSelection();
    const range = sel && !sel.isCollapsed && sel.rangeCount ? sel.getRangeAt(0) : null;
    const selection = range?.getBoundingClientRect?.();
    const rect = selection && (selection.width || selection.height) ? selection : link?.getBoundingClientRect();
    if (rect && (rect.width || rect.height)) {
      x = rect.left;
      y = rect.bottom;
    }
  }
  if (!frame) return { x, y };
  const frameRect = frame.getBoundingClientRect();
  const laidOut = doc.documentElement.clientWidth;
  const scale = laidOut > 0 && frameRect.width > 0 ? frameRect.width / laidOut : 1;
  return { x: frameRect.left + x * scale, y: frameRect.top + y * scale };
}

export interface BodySelectionWatch {
  emailId: string | undefined;
  /** The selected text as it changes; '' when the selection is gone. */
  onSelection?: (text: string) => void;
  /** A right-click on selected text. Return true when a menu was opened (the browser's is then suppressed). */
  onContextMenu?: (point: Point, text: string, link?: ReaderSelectionTarget["link"]) => boolean;
  delayMs?: number;
}

function announce(text: string, emailId: string | undefined): void {
  noteReaderSelection(text, emailId);
  if (!text || uiHooks.onTextSelectionChange.size === 0) return;
  void uiHooks.onTextSelectionChange.emit({ text, source: "email-body", emailId });
}

/**
 * Watch the document of a body iframe. Returns a function that stops
 * watching; the listeners also die with the document.
 */
export function watchBodySelection(doc: Document, frame: HTMLIFrameElement | null, opts: BodySelectionWatch): () => void {
  const delay = opts.delayMs ?? BODY_SELECTION_DELAY_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let last = "";
  const read = () => doc.getSelection()?.toString() ?? "";
  const publish = () => {
    timer = null;
    const text = read();
    if (text === last) return;
    last = text;
    opts.onSelection?.(text);
    announce(text, opts.emailId);
    if (opts.onContextMenu && isTouchScreen()) {
      noteTouchSelection(text.trim() ? { text, emailId: opts.emailId, point: bodyMenuPoint({ clientX: 0, clientY: 0 }, doc, frame) } : null);
    }
  };
  const onSelectionChange = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(publish, delay);
  };
  const onContextMenu = (e: MouseEvent) => {
    if (!opts.onContextMenu) return;
    const text = read();
    const link = (e.target as Element | null)?.closest?.(HELD_LINKS);
    const gated = link?.getAttribute("href");
    const address = frameWebAddress(link);
    if (link && address && gated) {
      if (opts.onContextMenu(bodyMenuPoint(e, doc, frame, link), text, { address, gated })) e.preventDefault();
    } else if (text.trim() && opts.onContextMenu(bodyMenuPoint(e, doc, frame), text)) e.preventDefault();
  };
  doc.addEventListener("selectionchange", onSelectionChange);
  doc.addEventListener("contextmenu", onContextMenu);
  return () => {
    if (timer) clearTimeout(timer);
    doc.removeEventListener("selectionchange", onSelectionChange);
    doc.removeEventListener("contextmenu", onContextMenu);
  };
}

/** The text selected inside `el`, from the page's selection; '' when the selection is elsewhere. */
export function selectedTextIn(el: Element): string {
  const sel = el.ownerDocument.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return "";
  const anchor = sel.anchorNode;
  const focus = sel.focusNode;
  if (!anchor || !focus || !el.contains(anchor) || !el.contains(focus)) return "";
  return sel.toString();
}

/** Watch a plain-text body that sits in the page itself (no iframe). */
export function watchElementSelection(el: HTMLElement, opts: Pick<BodySelectionWatch, "emailId" | "onSelection" | "delayMs">): () => void {
  const delay = opts.delayMs ?? BODY_SELECTION_DELAY_MS;
  const doc = el.ownerDocument;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let last = "";
  const publish = () => {
    timer = null;
    const text = selectedTextIn(el);
    if (text === last) return;
    last = text;
    opts.onSelection?.(text);
    // The page-wide listener (PluginAppEvents) tells plugins about this one.
    if (isTouchScreen()) {
      noteTouchSelection(text.trim() ? { text, emailId: opts.emailId, point: bodyMenuPoint({ clientX: 0, clientY: 0 }, doc, null) } : null);
    }
  };
  const onSelectionChange = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(publish, delay);
  };
  doc.addEventListener("selectionchange", onSelectionChange);
  return () => {
    if (timer) clearTimeout(timer);
    doc.removeEventListener("selectionchange", onSelectionChange);
  };
}

/** The menu's state, and `open` for a right-click on selected text. */
export function useReaderSelectionMenu() {
  const actions = usePluginActions(READER_SELECTION_SURFACE);
  const menu = useContextMenu<ReaderSelectionTarget>();
  const { openContextMenu } = menu;
  const enabled = actions.length > 0;
  // Body documents are wired once, when they load; they read the latest
  // state through this ref.
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const open = useCallback((point: Point, target: ReaderSelectionTarget, e?: React.MouseEvent): boolean => {
    if (!target.link && (!enabledRef.current || !target.text.trim())) return false;
    openContextMenu({
      preventDefault: () => e?.preventDefault(),
      stopPropagation: () => e?.stopPropagation(),
      clientX: point.x,
      clientY: point.y,
    } as React.MouseEvent, target);
    return true;
  }, [openContextMenu]);
  const openRef = useRef(open);
  openRef.current = open;
  /** For a plain-text body in the page: the React contextmenu handler. */
  const onElementContextMenu = useCallback((e: React.MouseEvent, emailId: string | undefined) => {
    const el = e.currentTarget as HTMLElement;
    const text = selectedTextIn(el);
    if (!text.trim()) return;
    const point = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : bodyMenuPoint(e, el.ownerDocument, null);
    openRef.current(point, { emailId, text }, e);
  }, []);
  return { ...menu, open, openRef, onElementContextMenu, enabled };
}

export function ReaderSelectionMenu({ menu }: { menu: ReturnType<typeof useReaderSelectionMenu> }) {
  const t = useTranslations("email_viewer");
  const tLink = useTranslations("deep_link");
  const tFiles = useTranslations("files");
  const tCopy = useTranslations("contacts.detail");
  const { contextMenu, closeContextMenu, menuRef } = menu;
  const touch = useTouchSelection();
  const latest = useIsLatestSelectionMenu(!!touch && menu.enabled);
  if (!contextMenu.isOpen) {
    if (!touch || !menu.enabled || !latest) return null;
    return <TouchSelectionButton onOpen={(point) => {
      noteTouchSelection(null);
      menu.open(point, { emailId: touch.emailId, text: touch.text });
    }} />;
  }
  const target = contextMenu.data;
  const link = target?.link;
  const copy = () => {
    closeContextMenu();
    void copyWithToast(target?.text ?? "", { copied: tCopy("copied"), failed: tCopy("copy_failed") });
  };
  return (
    <ContextMenu ref={menuRef} isOpen={contextMenu.isOpen} position={contextMenu.position} onClose={closeContextMenu}>
      {link && <>
        <ContextMenuItem icon={ExternalLink} label={tFiles("open_in_new_tab")} onClick={() => {
          closeContextMenu();
          window.open(link.gated, "_blank", "noopener,noreferrer");
        }} />
        <ContextMenuItem icon={Copy} label={t("copy_link_address")} testId="reader-copy-link" onClick={() => {
          closeContextMenu();
          void copyWithToast(link.address, { copied: tLink("copied"), failed: tLink("copy_failed") });
        }} />
      </>}
      {target?.text.trim() && <ContextMenuItem icon={Copy} label={t("copy")} testId="reader-selection-copy" onClick={copy} />}
      {menu.enabled && target?.text.trim() && <>
        <ContextMenuSeparator />
        <PluginActions
          surface="reader-selection-menu"
          variant="menu"
          context={{ emailId: target.emailId, selection: { text: target.text } }}
          onRan={closeContextMenu}
        />
      </>}
    </ContextMenu>
  );
}

// ─── Touch screens: a button for the menu ─────────────────────────

/** A touch screen, where a long press selects text instead of opening a menu. */
export function isTouchScreen(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
}

interface TouchSelection { text: string; emailId: string | undefined; point: Point }

let touchSelection: TouchSelection | null = null;
const touchListeners = new Set<() => void>();

/** The selection a touch screen's button opens the menu for; null when it is gone. */
export function noteTouchSelection(next: TouchSelection | null): void {
  if (touchSelection === next || (!touchSelection && !next)) return;
  touchSelection = next;
  for (const listener of touchListeners) listener();
}

function useTouchSelection(): TouchSelection | null {
  return useSyncExternalStore(
    (listener) => { touchListeners.add(listener); return () => { touchListeners.delete(listener); }; },
    () => touchSelection,
    () => null,
  );
}

// Only the reader mounted last draws the button (one is on screen at a time).
let menuSeq = 0;
const mountedMenus: number[] = [];
const mountListeners = new Set<() => void>();

const subscribeMountedMenus = (listener: () => void) => {
  mountListeners.add(listener);
  return () => { mountListeners.delete(listener); };
};

/**
 * Whether this reader is the one mounted last. Read only while there is a
 * touch selection (`active`): otherwise the answer is always false and the
 * reader's mount costs no second commit.
 */
function useIsLatestSelectionMenu(active: boolean): boolean {
  const [id] = useState(() => ++menuSeq);
  useEffect(() => {
    mountedMenus.push(id);
    for (const l of mountListeners) l();
    return () => {
      mountedMenus.splice(mountedMenus.indexOf(id), 1);
      // A reader that goes takes its selection along.
      noteTouchSelection(null);
      for (const l of mountListeners) l();
    };
  }, [id]);
  const latestId = useSyncExternalStore(
    subscribeMountedMenus,
    () => (active ? mountedMenus[mountedMenus.length - 1] ?? 0 : 0),
    () => 0,
  );
  return active && latestId === id;
}

function TouchSelectionButton({ onOpen }: { onOpen: (point: Point) => void }) {
  const t = useTranslations("plugin_views");
  return (
    <div
      className="pointer-events-none fixed inset-x-0 z-50 flex justify-center bottom-[calc(var(--bottom-controls-height,3.75rem)+0.75rem+env(safe-area-inset-bottom))]"
      data-reader-selection-touch=""
    >
      <Button
        type="button"
        variant="outline"
        size="lg"
        className="pointer-events-auto gap-2 bg-background px-4"
        // The selection stays: a press on a button doesn't take it away.
        onPointerDown={(e) => e.preventDefault()}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          onOpen({ x: r.left, y: r.top });
        }}
      >
        <Puzzle className="h-4 w-4" aria-hidden="true" />
        {t("selection_actions")}
      </Button>
    </div>
  );
}
