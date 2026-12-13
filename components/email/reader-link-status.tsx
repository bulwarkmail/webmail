"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { frameWebAddress, HELD_LINKS, splitFrameWebAddress } from "@/lib/email-frame-links";
import { copyWithToast } from "@/lib/clipboard";

export interface WiredFrame {
  iframe: HTMLIFrameElement;
  doc: Document;
  mode: "listener" | "routed";
  srcDoc: string;
}

function destination(target: EventTarget | null) {
  return frameWebAddress((target as Element | null)?.closest?.(`a[href],area[href],${HELD_LINKS}`));
}

// WebKit skips listeners on the sandboxed document. Only poll from the
// parent while someone can interact with this pane.
function watchRoutedLinks(
  iframe: HTMLIFrameElement,
  doc: Document,
  copy: React.RefObject<HTMLButtonElement | null>,
  setAddress: (address: string | null) => void,
) {
  const links = doc.querySelectorAll("a[href],area[href]");
  if (!Array.from(links).some(link => frameWebAddress(link))) return;
  const page = iframe.ownerDocument;
  const pane = iframe.closest<HTMLElement>("[data-reader-pane]") ?? iframe;
  let inside = pane.matches(":hover");
  let timer: number | undefined;
  let until = 0;
  const stop = () => {
    window.clearInterval(timer);
    timer = undefined;
    until = 0;
  };
  const active = () => iframe.contentDocument === doc && !page.hidden &&
    (inside || pane.contains(page.activeElement) || copy.current?.matches(":hover,:focus"));
  const poll = () => {
    if (!active()) {
      stop();
      setAddress(null);
      return;
    }
    const hovered = iframe.matches(":hover") && doc.querySelector("a:hover,area:hover");
    const focused = page.activeElement === iframe && doc.activeElement;
    const next = frameWebAddress(hovered || focused || null);
    // Give the pointer time to travel from the link to the Copy button.
    if (next) until = Date.now() + 1500;
    if (next || (Date.now() > until && !copy.current?.matches(":hover,:focus"))) setAddress(next);
  };
  const sync = () => {
    if (active() && timer === undefined) timer = window.setInterval(poll, 120);
    if (timer !== undefined) poll();
  };
  const enter = () => { inside = true; sync(); };
  const leave = () => { inside = false; sync(); };
  // When focus crosses a frame boundary the parent window can blur
  // before activeElement has moved to the iframe.
  const controller = new AbortController();
  const { signal } = controller;
  const crossing = () => queueMicrotask(() => { if (!signal.aborted) sync(); });
  pane.addEventListener("pointerenter", enter, { signal });
  pane.addEventListener("pointerleave", leave, { signal });
  page.addEventListener("visibilitychange", sync, { signal });
  page.addEventListener("focusin", sync, { signal });
  page.addEventListener("focusout", crossing, { signal });
  window.addEventListener("blur", crossing, { signal });
  window.addEventListener("focus", crossing, { signal });
  sync();
  return () => {
    controller.abort();
    stop();
  };
}

/** The address belongs to the reader, outside the sender's styles and scroll area. */
export function ReaderLinkStatus({ frame }: { frame: WiredFrame }) {
  const { iframe, doc, mode } = frame;
  const [address, setAddress] = useState<string | null>(null);
  const copy = useRef<HTMLButtonElement>(null);
  const t = useTranslations("email_viewer");
  const tLink = useTranslations("deep_link");
  useLayoutEffect(() => {
    if (mode === "routed") {
      return watchRoutedLinks(iframe, doc, copy, setAddress);
    }
    let hover: string | null = null;
    let focus: string | null = null;
    const mouse = (event: MouseEvent) => {
      hover = destination(event.type === "mouseover" ? event.target : event.relatedTarget);
      setAddress(hover ?? focus);
    };
    const keyboard = (event: FocusEvent) => {
      focus = event.type === "focusin" ? destination(event.target) : null;
      setAddress(focus ?? hover);
    };
    doc.addEventListener("mouseover", mouse);
    doc.addEventListener("mouseout", mouse);
    doc.addEventListener("focusin", keyboard);
    doc.addEventListener("focusout", keyboard);
    return () => {
      doc.removeEventListener("mouseover", mouse);
      doc.removeEventListener("mouseout", mouse);
      doc.removeEventListener("focusin", keyboard);
      doc.removeEventListener("focusout", keyboard);
    };
  }, [doc, iframe, mode]);

  const parts = address && splitFrameWebAddress(address);
  const pane = iframe.closest("[data-reader-pane]");
  // Mount an empty live region before the first link receives focus.
  return createPortal(
    <div className={address ? `pointer-events-none inset-x-0 bottom-0 z-30 flex items-center bg-background text-foreground border-t border-border px-2 py-1 text-xs print:hidden ${pane ? "absolute" : "fixed"}` : "sr-only"}>
      <span role="status" dir="ltr" className="flex flex-1 min-w-0 font-mono">
        {parts && <>
          {/* Clip the host from the left so its domain stays visible. Only
              the clipping box is RTL. The address itself reads left to right. */}
          <span dir="rtl" className="truncate shrink-0 max-w-full"><bdi dir="ltr">{parts.authority}</bdi></span>
          <span className="flex min-w-0 flex-1 overflow-hidden">
            <span className="truncate">{parts.path}</span>
            <span className="flex justify-end shrink-0 max-w-[30%] overflow-hidden"><span className="shrink-0">{parts.tail}</span></span>
          </span>
        </>}
      </span>
      {address && mode === "routed" && <button type="button" ref={copy} className="pointer-events-auto ms-2 max-w-[40%] break-words text-primary" onClick={() =>
        void copyWithToast(address, { copied: tLink("copied"), failed: tLink("copy_failed") })
      }>{t("copy_link_address")}</button>}
    </div>,
    pane ?? iframe.ownerDocument.body,
  );
}
