"use client";

import { useCallback, useEffect, useRef, DragEvent } from "react";
import { canDragNativeFiles, copyFilesToClipboard, startNativeFileDrag } from "@/lib/desktop/file-drag";
import { ATTACHMENT_DRAG_MIME } from "@/lib/attachment-drag-payload";
import { activeLogin, markDrag } from "@/lib/drag-origin";

// Chromium ships the `DownloadURL` DataTransfer entry, which the OS reads on
// drop to materialize a real file. Firefox and Safari ignore it. A blob-backed
// attachment also carries a token for another Bulwark window; Chromium does
// not give the receiving page a `File` made in dragstart (crbug 40853586),
// but it does carry custom drag data.
//
// Every attachment tile asks, on every render; the answer is kept per user agent.
let dragOutSupport: { ua: string; supported: boolean } | null = null;

export function isDragOutSupported(): boolean {
  if (typeof navigator === "undefined") return false;
  const agent = navigator.userAgent || "";
  if (dragOutSupport?.ua === agent) return dragOutSupport.supported;
  const supported = detectDragOutSupport();
  dragOutSupport = { ua: agent, supported };
  return supported;
}

function detectDragOutSupport(): boolean {
  const uaData = (navigator as { userAgentData?: { brands?: { brand: string }[] } }).userAgentData;
  if (uaData?.brands?.length) {
    return uaData.brands.some((b) => /Chromium|Google Chrome|Microsoft Edge|Brave|Opera/i.test(b.brand));
  }
  const ua = navigator.userAgent || "";
  if (/Firefox|FxiOS/.test(ua)) return false;
  if (/^((?!chrome|android).)*safari/i.test(ua)) return false;
  return /Chrome|Chromium|Edg\//.test(ua);
}

/**
 * The most the pointer merely passing over a row or tile downloads ahead of a
 * drag. Prefetching on hover is what lets a drag hand the OS a ready file, but
 * it runs for everything the pointer crosses: a 50 MB message was fetched whole
 * each time the mouse went over its row on the way to another one. Past this
 * size the bytes wait for the drag itself, which starts them for the next try.
 */
export const HOVER_PREFETCH_MAX_BYTES = 5 * 1024 * 1024;

export interface AttachmentDragSource {
  name: string;
  type: string;
  size?: number;
  /** The server-side blob, for a drop in another Bulwark window. */
  blobId?: string;
  sourceAccountId?: string;
  sourceJmapAccountId?: string;
  getBlobUrl: () => Promise<string | null>;
  /** The bytes themselves, for the desktop app's native drag. */
  getBlob?: () => Promise<Blob | null>;
}

export interface UseAttachmentDragResult {
  draggable: boolean;
  onPointerEnter: () => void;
  onDragStart: (e: DragEvent<HTMLDivElement>) => void;
  onDragEnd: (e: DragEvent<HTMLDivElement>) => void;
  /** The desktop app: put the file on the clipboard, for pasting into Explorer or Finder. */
  onCopyAsFile?: () => Promise<boolean>;
}

const NOOP_HANDLERS: UseAttachmentDragResult = {
  draggable: false,
  onPointerEnter: () => {},
  onDragStart: () => {},
  onDragEnd: () => {},
};

export function useAttachmentDrag(
  source: AttachmentDragSource,
  enabled: boolean,
): UseAttachmentDragResult {
  const urlRef = useRef<string | null>(null);
  const ownedRef = useRef<boolean>(false);
  const inFlightRef = useRef<Promise<string | null> | null>(null);
  const blobRef = useRef<Blob | null>(null);
  const goneRef = useRef(false);
  const nativeDrag = canDragNativeFiles() && !!source.getBlob;
  // A token works in every browser; `DownloadURL` only where the OS reads it.
  const downloadUrlSupported = nativeDrag || isDragOutSupported();
  const canStartDrag = enabled && (downloadUrlSupported || !!source.blobId);

  useEffect(() => {
    goneRef.current = false;
    return () => {
      goneRef.current = true;
      if (urlRef.current && ownedRef.current) {
        URL.revokeObjectURL(urlRef.current);
      }
      urlRef.current = null;
      ownedRef.current = false;
      inFlightRef.current = null;
    };
  }, []);

  const prefetch = useCallback(() => {
    // A token-only drag needs no blob in this window.
    if (!enabled || !downloadUrlSupported) return;
    if (nativeDrag) {
      if (blobRef.current || inFlightRef.current) return;
      inFlightRef.current = source.getBlob!()
        .then((blob) => {
          blobRef.current = blob;
          return null;
        })
        .catch(() => null)
        .finally(() => {
          inFlightRef.current = null;
        });
      return;
    }
    if (urlRef.current || inFlightRef.current) return;
    inFlightRef.current = source
      .getBlobUrl()
      .then((url) => {
        if (url && goneRef.current) {
          URL.revokeObjectURL(url);
          return null;
        }
        if (url && !urlRef.current) {
          urlRef.current = url;
          // Mark as owned so we revoke on unmount. Callers that hand back a
          // shared URL (e.g. a cached thumbnail blob URL) can return the same
          // string each time - we still revoke once on unmount.
          ownedRef.current = true;
        }
        return url;
      })
      .catch(() => null)
      .finally(() => {
        inFlightRef.current = null;
      });
  }, [enabled, downloadUrlSupported, source, nativeDrag]);

  // The pointer crossing a tile is no sign of a drag: a large file waits for one.
  const prefetchOnHover = useCallback(() => {
    if ((source.size ?? 0) > HOVER_PREFETCH_MAX_BYTES) return;
    prefetch();
  }, [source.size, prefetch]);

  const handleDragStart = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      const url = urlRef.current;
      const name = source.name || "download";
      const type = source.type || "application/octet-stream";

      // A drop in another Bulwark window reads this token and attaches the
      // blob there. The bytes never enter the drag; Chromium does not pass a
      // `File` from dragstart to the receiving page.
      const token = source.blobId
        ? JSON.stringify({
            blobId: source.blobId,
            name,
            type,
            size: source.size ?? 0,
            ...(source.sourceAccountId ? { sourceAccountId: source.sourceAccountId } : {}),
            ...(source.sourceJmapAccountId ? { sourceJmapAccountId: source.sourceJmapAccountId } : {}),
          })
        : null;
      if (token) {
        e.dataTransfer.setData(ATTACHMENT_DRAG_MIME, token);
        markDrag(e.dataTransfer, source.sourceAccountId ?? activeLogin());
        e.dataTransfer.effectAllowed = "copyMove";
      }

      // In the desktop app the OS's own drag, with the real file on disk first. The bytes
      // aren't here yet: fetch them for the next try, as below.
      if (nativeDrag) {
        e.preventDefault();
        if (blobRef.current) void startNativeFileDrag([{ name, blob: blobRef.current }]);
        else prefetch();
        return;
      }

      if (!url) {
        // Blob isn't materialized yet. Kick off the fetch so the next attempt
        // works. A token-only drag already has what the other window needs;
        // cancel only when the OS would receive no file.
        prefetch();
        if (!token) e.preventDefault();
        return;
      }

      // `DownloadURL` format: <mime>:<filename>:<url>. The filename must be
      // raw - URL-encoding it lands literally on disk (`%20` instead of a
      // space). Callers are expected to sanitise reserved chars (`:` etc.)
      // beforehand.
      e.dataTransfer.setData("DownloadURL", `${type}:${name}:${url}`);
      e.dataTransfer.effectAllowed = "copyMove";
    },
    [source.name, source.type, source.size, source.blobId, source.sourceAccountId, source.sourceJmapAccountId, prefetch, nativeDrag],
  );

  const handleDragEnd = useCallback(() => {
    // Keep the blob URL around briefly - Chromium asynchronously fetches the
    // blob: URL after dragend fires, so revoking immediately races the OS.
    if (urlRef.current && ownedRef.current) {
      const url = urlRef.current;
      urlRef.current = null;
      ownedRef.current = false;
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
  }, []);

  const copyAsFile = useCallback(async () => {
    const blob = blobRef.current ?? await source.getBlob?.();
    return blob ? copyFilesToClipboard([{ name: source.name || "download", blob }]) : false;
  }, [source]);

  if (!canStartDrag) return NOOP_HANDLERS;

  return {
    draggable: true,
    onPointerEnter: prefetchOnHover,
    onDragStart: handleDragStart,
    onDragEnd: handleDragEnd,
    ...(nativeDrag ? { onCopyAsFile: copyAsFile } : {}),
  };
}
