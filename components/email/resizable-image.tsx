"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Node, mergeAttributes } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react";
import type { NodeViewProps } from "@tiptap/react";
import { useRemoteContentHeldBackAnywhere } from "@/hooks/use-third-party-mode";
import { useRemoteContentProxyBase } from "@/hooks/use-remote-content-proxy";
import { TRANSPARENT_BLOCKED_PIXEL } from "@/lib/email-external-resources";
import { proxiedResourceUrl } from "@/lib/remote-content-proxy";
import { SIGNATURE_EMBED_CLASS } from "@/lib/signature-inline-images";

export interface ResizableImageOptions {
  /** Open the alt text dialog for the image at this position. */
  onEditAlt?: (pos: number) => void;
  /** The name of the button that does it ("Image description"). */
  editAltLabel?: string;
  /** The chip on an image that has no description yet ("Add description"). */
  addAltLabel?: string;
}

function ResizableImageView({ node, updateAttributes, selected, extension, getPos }: NodeViewProps) {
  const { onEditAlt, editAltLabel, addAltLabel } = extension.options as ResizableImageOptions;
  // No description and not marked decorative (""): an optional chip asks for one.
  const undescribed = node.attrs.alt === null || node.attrs.alt === undefined;
  const imgRef = useRef<HTMLImageElement>(null);
  const [resizing, setResizing] = useState(false);
  // A remote image (a draft from another client, pasted web content) stays
  // parked while the organisation blocks remote content or its policy isn't
  // known yet; the address stays in the message.
  const heldBack = useRemoteContentHeldBackAnywhere();
  const src = typeof node.attrs.src === "string" ? node.attrs.src : "";
  const remote = /^(https?:)?\/\//i.test(src.trim());
  const parked = heldBack && remote;
  // Otherwise it loads through this server while the admin's gate is on
  // (#1872); the node keeps the address that is sent.
  const proxyBase = useRemoteContentProxyBase();
  const shownSrc = parked
    ? TRANSPARENT_BLOCKED_PIXEL
    : remote && proxyBase ? (proxiedResourceUrl(src, proxyBase) ?? TRANSPARENT_BLOCKED_PIXEL) : node.attrs.src;
  const startState = useRef({ x: 0, width: 0, handle: "" });

  const onMouseDown = useCallback((e: React.MouseEvent, handle: string) => {
    e.preventDefault();
    e.stopPropagation();
    const img = imgRef.current;
    if (!img) return;
    startState.current = {
      x: e.clientX,
      width: img.offsetWidth,
      handle,
    };
    setResizing(true);
  }, []);

  useEffect(() => {
    if (!resizing) return;

    const onMouseMove = (e: MouseEvent) => {
      const { x, width, handle } = startState.current;
      const dx = e.clientX - x;
      let newWidth: number;

      if (handle === "right" || handle === "bottom-right" || handle === "top-right") {
        newWidth = Math.max(50, width + dx);
      } else {
        newWidth = Math.max(50, width - dx);
      }

      updateAttributes({ width: Math.round(newWidth) });
    };

    const onMouseUp = () => {
      setResizing(false);
    };

    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
    return () => {
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);
    };
  }, [resizing, updateAttributes]);

  const width = node.attrs.width;
  const style: React.CSSProperties = {
    ...(width ? { width: `${width}px` } : {}),
    maxWidth: "100%",
  };

  return (
    <NodeViewWrapper as="span" className="inline-block relative" draggable data-drag-handle>
      <span
        className={`relative inline-block group ${selected ? "ring-2 ring-primary rounded" : ""}`}
        style={style}
      >
        <img
          ref={imgRef}
          src={shownSrc}
          data-remote-parked={parked ? "" : undefined}
          alt={node.attrs.alt || ""}
          title={node.attrs.title || undefined}
          style={{ width: "100%", height: "auto", display: "block" }}
          draggable={false}
        />
        {undescribed && onEditAlt && addAltLabel && !selected && (
          // Optional, never in the way: pasting or dropping an image asks nothing.
          <button
            type="button"
            contentEditable={false}
            data-testid="image-alt-add"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              const pos = typeof getPos === "function" ? getPos() : undefined;
              if (typeof pos === "number") onEditAlt(pos);
            }}
            className="absolute bottom-1 start-1 rounded-full bg-background/90 px-2 py-0.5 text-xs font-medium text-foreground shadow border border-border hover:bg-background"
          >
            {addAltLabel}
          </button>
        )}
        {selected && onEditAlt && (
          // Edit what the image says to screen readers. Reachable with Tab
          // while the image is selected, and from the toolbar.
          <button
            type="button"
            contentEditable={false}
            data-testid="image-alt-edit"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              const pos = typeof getPos === "function" ? getPos() : undefined;
              if (typeof pos === "number") onEditAlt(pos);
            }}
            className="absolute top-1 start-1 rounded bg-background/90 px-1.5 py-0.5 text-xs font-medium text-foreground shadow border border-border"
          >
            {node.attrs.alt === "" ? "ALT ∅" : "ALT"}
            <span className="sr-only">{editAltLabel}</span>
          </button>
        )}
        {selected && (
          <>
            {/* Resize handle: right */}
            <span
              onMouseDown={(e) => onMouseDown(e, "right")}
              className="absolute top-1/2 -right-1.5 -translate-y-1/2 w-3 h-8 bg-primary rounded cursor-ew-resize"
            />
            {/* Resize handle: left */}
            <span
              onMouseDown={(e) => onMouseDown(e, "left")}
              className="absolute top-1/2 -left-1.5 -translate-y-1/2 w-3 h-8 bg-primary rounded cursor-ew-resize"
            />
            {/* Resize handle: bottom-right corner */}
            <span
              onMouseDown={(e) => onMouseDown(e, "bottom-right")}
              className="absolute -bottom-1.5 -right-1.5 w-3 h-3 bg-primary rounded cursor-nwse-resize"
            />
          </>
        )}
      </span>
    </NodeViewWrapper>
  );
}

export const ResizableImage = Node.create<ResizableImageOptions>({
  name: "image",

  addOptions() {
    return { onEditAlt: undefined, editAltLabel: undefined, addAltLabel: undefined };
  },
  group: "inline",
  inline: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      src: { default: null },
      // null: nobody said what the image shows; "": decorative (kept as alt="").
      alt: {
        default: null,
        parseHTML: (el) => el.getAttribute("alt"),
        renderHTML: (attrs) => (attrs.alt == null ? {} : { alt: attrs.alt }),
      },
      title: { default: null },
      // In pixels. renderHTML writes it as a style, so both spellings are read.
      width: {
        default: null,
        parseHTML: (el) => {
          const px = /^\s*(\d+(?:\.\d+)?)px\s*$/.exec(el.style.width)?.[1] ?? el.getAttribute("width");
          const width = px && /^\d+(\.\d+)?$/.test(px) ? Math.round(Number(px)) : 0;
          return width > 0 ? width : null;
        },
      },
      inlineName: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-inline-name"),
        renderHTML: (attrs) => (attrs.inlineName ? { "data-inline-name": attrs.inlineName } : {}),
      },
      cid: {
        default: null,
        parseHTML: (el) => {
          const dataCid = el.getAttribute("data-cid");
          if (dataCid) return dataCid;
          // Fall back to deriving the cid from `src="cid:xxx"` so inline
          // image refs survive editor round-trips even when data-cid was
          // never set (defensive — the composer normally pre-rewrites
          // quoted-body cid: refs into data-cid).
          const src = el.getAttribute("src") || "";
          if (/^cid:/i.test(src)) return src.slice(4) || null;
          return null;
        },
        renderHTML: (attrs) => (attrs.cid ? { "data-cid": attrs.cid } : {}),
      },
      // Signature image marked for embedding at send time: an unlocked
      // signature goes through this node, and the class would be lost with it.
      embed: {
        default: false,
        parseHTML: (el) => el.classList.contains(SIGNATURE_EMBED_CLASS),
        renderHTML: (attrs) => (attrs.embed ? { class: SIGNATURE_EMBED_CLASS } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: "img[src]" }];
  },

  renderHTML({ HTMLAttributes }) {
    const attrs: Record<string, string> = { ...HTMLAttributes };
    if (attrs.width) {
      attrs.style = `width: ${attrs.width}px; max-width: 100%;`;
      delete attrs.width;
    }
    return ["img", mergeAttributes(attrs)];
  },

  addNodeView() {
    return ReactNodeViewRenderer(ResizableImageView);
  },
});
