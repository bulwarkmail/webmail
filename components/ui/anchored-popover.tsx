"use client";

import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { InDialogContext } from "@/components/ui/dialog-surface";
import { useEscapeKey, useOutsidePress } from "@/hooks/use-dismiss";
import { LAYER } from "@/lib/layers";
import { cn } from "@/lib/cn";

const DEFAULT_WIDTH = 296;
const EDGE_MARGIN = 8;
const ANCHOR_GAP = 10;
const CARET_INSET = 20;
const DEFAULT_START_OFFSET = 14;

export interface PopoverAnchorRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

/** Snapshots a trigger element's viewport rect for an AnchoredPopover. */
export function captureAnchorRect(element: HTMLElement | null | undefined): PopoverAnchorRect | null {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  return {
    top: rect.top,
    bottom: rect.bottom,
    left: rect.left,
    right: rect.right,
    width: rect.width,
    height: rect.height,
  };
}

/**
 * Snapshots a visible trigger's viewport rect, returning `null` if the element
 * is detached or collapsed (0x0) so callers fall back cleanly to a centered Dialog.
 */
export function captureVisibleAnchorRect(element: HTMLElement | null | undefined): PopoverAnchorRect | null {
  const rect = captureAnchorRect(element);
  if (!rect || (rect.width === 0 && rect.height === 0)) return null;
  return rect;
}

/** Builds a small viewport anchor rect around a pointer / context-menu coordinate. */
export function pointAnchorRect(x: number, y: number): PopoverAnchorRect | null {
  if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0)) return null;
  return { top: y, bottom: y + 4, left: x, right: x + 4, width: 4, height: 4 };
}

/** narrowerThan(PHONE_BELOW) of hooks/use-media-query: in rem, so it grows with the browser's text size as the layout does. */
const PHONE_QUERY = "(width < 37.5rem)";
const subscribePhoneViewport = (onChange: () => void) => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const mql = window.matchMedia(PHONE_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
};
const getPhoneViewportSnapshot = () =>
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(PHONE_QUERY).matches
    : false;
const getPhoneViewportServerSnapshot = () => false;

/**
 * True on phone viewports (< 600px, matching PHONE_BELOW) where anchored popovers
 * should fall back to full modal dialogs. Self-contained so tests that partially
 * mock `@/hooks/use-media-query` keep working.
 */
export function useIsPhoneViewport(): boolean {
  return useSyncExternalStore(
    subscribePhoneViewport,
    getPhoneViewportSnapshot,
    getPhoneViewportServerSnapshot,
  );
}

export interface AnchoredPopoverProps {
  /** Frozen viewport rect of the trigger taken when opening so the popover never jumps. */
  anchorRect: PopoverAnchorRect;
  /** Optional trigger element ref: a click on it closes the popover, Escape gives it the focus back, the caret follows it. */
  anchorRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
  /** Accessible dialog label. */
  label: string;
  testId?: string;
  /** Caret test id, if tests assert on caret movement. */
  caretTestId?: string;
  /** Desired popover width in px (clamped to viewport). Default 296. */
  width?: number;
  /** Horizontal alignment relative to anchorRect. Default "start". */
  align?: "start" | "end" | "center";
  /** When this key changes, re-measure only the caret against anchorRef (box stays motionless). */
  caretTrackKey?: string | number;
  /** The field to start in. It gets the focus as soon as the popover has its place. */
  initialFocus?: RefObject<HTMLElement | null>;
  className?: string;
  children: ReactNode;
}

interface Placement {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  side: "below" | "above";
}

function computePlacement(
  anchor: PopoverAnchorRect,
  height: number,
  desiredWidth: number,
  align: "start" | "end" | "center",
): Placement {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
  const vh = typeof window !== "undefined" ? window.innerHeight : 768;
  const width = Math.min(desiredWidth, Math.max(220, vw - EDGE_MARGIN * 2));
  const maxLeft = Math.max(EDGE_MARGIN, vw - width - EDGE_MARGIN);

  let rawLeft: number;
  if (align === "end") {
    rawLeft = anchor.right - width;
  } else if (align === "center") {
    rawLeft = anchor.left + anchor.width / 2 - width / 2;
  } else {
    rawLeft = anchor.left - DEFAULT_START_OFFSET;
  }
  const left = Math.max(EDGE_MARGIN, Math.min(rawLeft, maxLeft));

  const spaceBelow = vh - anchor.bottom - ANCHOR_GAP - EDGE_MARGIN;
  const spaceAbove = anchor.top - ANCHOR_GAP - EDGE_MARGIN;

  const fitsBelow = height <= spaceBelow;
  const placeBelow = fitsBelow || spaceBelow >= spaceAbove;

  if (placeBelow) {
    const top = Math.min(anchor.bottom + ANCHOR_GAP, Math.max(EDGE_MARGIN, vh - height - EDGE_MARGIN));
    return { top, left, width, side: "below" };
  }
  const bottom = Math.max(EDGE_MARGIN, vh - anchor.top + ANCHOR_GAP);
  return { bottom, left, width, side: "above" };
}

function caretForRect(
  rect: Pick<PopoverAnchorRect, "left" | "width" | "top">,
  anchorTop: number,
  placement: Placement,
): { left: number; visible: boolean } {
  if (Math.abs(rect.top - anchorTop) > 8) {
    return { left: CARET_INSET, visible: false };
  }
  const center = rect.left + rect.width / 2;
  const minX = placement.left + 16;
  const maxX = placement.left + placement.width - 16;
  if (center < minX || center > maxX) {
    return { left: CARET_INSET, visible: false };
  }
  const relative = Math.max(CARET_INSET, Math.min(center - placement.left, placement.width - CARET_INSET));
  return { left: relative, visible: true };
}

/**
 * Shared Bulwark anchored popover surface: portalled to document.body,
 * viewport-clamped, automatically flipping above/below its trigger, with a
 * directional caret and frozen open coordinates so content updates above it
 * never jump the popover out from under the pointer.
 */
export function AnchoredPopover({
  anchorRect,
  anchorRef,
  onClose,
  label,
  testId,
  caretTestId,
  width = DEFAULT_WIDTH,
  align = "start",
  caretTrackKey,
  initialFocus,
  className,
  children,
}: AnchoredPopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const inDialog = useContext(InDialogContext);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const [placement, setPlacement] = useState<Placement | null>(null);
  const [caret, setCaret] = useState<{ left: number; visible: boolean }>({ left: 48, visible: true });

  useLayoutEffect(() => {
    const height = popoverRef.current?.offsetHeight || 240;
    const next = computePlacement(anchorRect, height, width, align);
    setPlacement(next);
    setCaret(caretForRect(anchorRect, anchorRect.top, next));
  }, [anchorRect, width, align]);

  useLayoutEffect(() => {
    if (!placement || !anchorRef?.current || caretTrackKey === undefined) return;
    const rect = anchorRef.current.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    setCaret(caretForRect(rect, anchorRect.top, placement));
  }, [caretTrackKey, placement, anchorRef, anchorRect.top]);

  const placed = placement !== null;
  const initialFocusRef = useRef(initialFocus);
  useLayoutEffect(() => {
    if (placed) initialFocusRef.current?.current?.focus({ preventScroll: true });
  }, [placed]);

  useOutsidePress(true, anchorRef ? [popoverRef, anchorRef] : [popoverRef], () => onCloseRef.current());
  // A second click (or Enter, Space) on the button it opened from closes it. The
  // button doesn't hear of that click: most only know how to open.
  useEffect(() => {
    const doc = popoverRef.current?.ownerDocument ?? document;
    const onClick = (event: MouseEvent) => {
      const anchor = anchorRef?.current;
      if (!anchor?.matches("button, [role='button']") || !anchor.contains(event.target as Node)) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };
    doc.addEventListener("click", onClick, true);
    return () => doc.removeEventListener("click", onClick, true);
  }, [anchorRef]);
  useEscapeKey(true, (event) => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    onCloseRef.current();
    anchorRef?.current?.focus();
  });

  useEffect(() => {
    const onResizeOrBlur = () => onCloseRef.current();
    const onScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && popoverRef.current?.contains(target)) return;
      onCloseRef.current();
    };
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResizeOrBlur);
    window.addEventListener("blur", onResizeOrBlur);
    return () => {
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResizeOrBlur);
      window.removeEventListener("blur", onResizeOrBlur);
    };
  }, []);

  const side = placement?.side ?? "below";

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={label}
      data-testid={testId}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onCloseRef.current();
          anchorRef?.current?.focus();
        }
      }}
      className={cn(
        "fixed flex flex-col rounded-xl border border-border bg-popover text-popover-foreground shadow-xl",
        inDialog ? LAYER.menuOverDialog : LAYER.menu,
        className,
      )}
      style={{
        top: placement ? placement.top : 0,
        bottom: placement ? placement.bottom : undefined,
        left: placement?.left ?? 0,
        width: placement?.width ?? width,
        // Not `visibility`: a field inherits it, and one with `transition-all` would go on
        // being hidden, and refuse the focus, until its transition is over.
        opacity: placement ? undefined : 0,
      }}
    >
      {caret.visible && (
        <span
          aria-hidden="true"
          data-testid={caretTestId}
          className={cn(
            "pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 rotate-45 bg-popover transition-[left] duration-150",
            side === "below"
              ? "-top-[5.5px] border-t border-l border-border"
              : "-bottom-[5.5px] border-b border-r border-border",
          )}
          style={{ left: caret.left }}
        />
      )}
      {children}
    </div>,
    document.body,
  );
}
