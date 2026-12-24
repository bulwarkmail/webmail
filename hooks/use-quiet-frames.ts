"use client";

import { useEffect } from "react";
import { isEditableElement, isEditableEventTarget } from "@/lib/keyboard";

/**
 * Keeps the frames that match `selector` from taking the focus while somebody types in the
 * page: an editor or an app beside a message takes it while it loads, more than once, and
 * would get what is being typed. It is given back at once. Meanwhile the frame is inert:
 * that doesn't stop it, but the page sees the pointer come over it, which means the user
 * wants to go there. That, Tab, or a call to wakeFrame() ends it.
 */
export function useQuietFrames(selector: string): void {
  useEffect(() => {
    const frames = () => document.querySelectorAll<HTMLIFrameElement>(selector);
    let field: HTMLElement | null = null;
    const onFocusIn = (event: FocusEvent) => {
      field = isEditableEventTarget(event) ? event.target as HTMLElement : null;
      onTyping(event);
    };
    // Right after the event: during it, Chromium shows the field as focused and gives the
    // frame the keys all the same.
    const onBlur = () => queueMicrotask(() => {
      const { activeElement } = document;
      if (field?.isConnected && activeElement instanceof HTMLIFrameElement && activeElement.inert && activeElement.matches(selector)) field.focus({ preventScroll: true });
    });
    const onTyping = (event: FocusEvent | KeyboardEvent) => {
      // Tab may be on its way into one.
      if ("key" in event && event.key === "Tab") for (const frame of frames()) wakeFrame(frame);
      else if (isEditableEventTarget(event)) for (const frame of frames()) frame.inert = true;
    };
    const onPointer = (event: PointerEvent) => {
      for (const frame of frames()) {
        if (!frame.inert) continue;
        const { left, right, top, bottom } = frame.getBoundingClientRect();
        if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) continue;
        wakeFrame(frame);
        // A finger that comes down without having moved there: that tap doesn't reach the frame.
        if (event.type === "pointerdown") frame.focus();
      }
    };
    document.addEventListener("focusin", onFocusIn);
    window.addEventListener("blur", onBlur);
    document.addEventListener("keydown", onTyping, true);
    document.addEventListener("pointermove", onPointer, { passive: true });
    document.addEventListener("pointerdown", onPointer, { passive: true });
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("keydown", onTyping, true);
      document.removeEventListener("pointermove", onPointer);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [selector]);
}

/** For a frame that has just loaded: somebody may have been in a field since before it came. */
export function quietWhileTyping(frame: HTMLIFrameElement): void {
  const { activeElement } = document;
  if (activeElement instanceof HTMLElement && isEditableElement(activeElement)) frame.inert = true;
}

/** Before the page itself hands a frame the focus. */
export function wakeFrame(frame: HTMLIFrameElement): void {
  frame.inert = false;
}
