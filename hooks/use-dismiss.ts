"use client";

import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

export interface OutsidePressOptions {
  /** The press that counts. Default mousedown; pointerdown sees a touch at once. */
  event?: "mousedown" | "pointerdown";
  /** Listen in the capture phase, before a handler on the way stops the press. */
  capture?: boolean;
  /** Start listening a tick later, so the press that opened it doesn't close it again. */
  defer?: boolean;
}

/**
 * The document to listen on: the one the first mounted element is in. In the
 * desktop app a dialog has a window of its own, whose presses never reach the
 * page's document.
 */
function ownerDocumentOf(refs: ReadonlyArray<RefObject<Element | null> | null | undefined>): Document {
  for (const ref of refs) {
    const doc = ref?.current?.ownerDocument;
    if (doc) return doc;
  }
  return document;
}

/**
 * Calls `onOutside` for a press outside every element in `inside` while
 * `enabled` and at least one of them is drawn. The handler gets the event
 * and may still ignore it (a press on a menu of its own, on another
 * underline). Refs and handler are read when the press comes, so callers
 * can pass new ones on every render.
 */
export function useOutsidePress(
  enabled: boolean,
  inside: ReadonlyArray<RefObject<Element | null> | null | undefined>,
  onOutside: (event: MouseEvent) => void,
  { event = "mousedown", capture = false, defer = false }: OutsidePressOptions = {},
): void {
  const latest = useRef({ inside, onOutside });
  useLayoutEffect(() => {
    latest.current = { inside, onOutside };
  });

  useEffect(() => {
    if (!enabled) return;
    const doc = ownerDocumentOf(latest.current.inside);
    const onPress = (e: MouseEvent) => {
      // Not instanceof Node: a dialog window's nodes come from that window's realm.
      const target = e.target as Node | null;
      const { inside: refs, onOutside: handler } = latest.current;
      const elements = refs.map((ref) => ref?.current).filter((el): el is Element => !!el);
      // Nothing drawn yet (or any more): there is no outside to press.
      if (refs.length > 0 && elements.length === 0) return;
      if (target && elements.some((el) => el.contains(target))) return;
      handler(e);
    };
    let listening = false;
    const listen = () => {
      listening = true;
      doc.addEventListener(event, onPress as EventListener, capture);
    };
    const timer = defer ? setTimeout(listen, 0) : undefined;
    if (!defer) listen();
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      if (listening) doc.removeEventListener(event, onPress as EventListener, capture);
    };
  }, [enabled, event, capture, defer]);
}

/**
 * Calls `onEscape` for Escape pressed anywhere in the document while
 * `enabled`. `doc` is the document to listen on when it isn't the page's.
 */
export function useEscapeKey(
  enabled: boolean,
  onEscape: (event: KeyboardEvent) => void,
  doc?: RefObject<Element | null>,
): void {
  const latest = useRef(onEscape);
  useLayoutEffect(() => {
    latest.current = onEscape;
  });

  useEffect(() => {
    if (!enabled) return;
    const target = doc?.current?.ownerDocument ?? document;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") latest.current(e);
    };
    target.addEventListener("keydown", onKeyDown);
    return () => target.removeEventListener("keydown", onKeyDown);
  }, [enabled, doc]);
}
