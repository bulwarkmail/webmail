import { act, renderHook } from "@testing-library/react";
import type { DragEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ATTACHMENT_DRAG_MIME, parseAttachmentDragPayload } from "@/lib/attachment-drag-payload";
import { HOVER_PREFETCH_MAX_BYTES, useAttachmentDrag, type AttachmentDragSource } from "../use-attachment-drag";

function dragEvent() {
  const data = new Map<string, string>();
  const preventDefault = vi.fn();
  const event = {
    dataTransfer: {
      setData: (type: string, value: string) => data.set(type, value),
      effectAllowed: "none",
    },
    preventDefault,
  } as unknown as DragEvent<HTMLDivElement>;
  return { event, data, preventDefault };
}

const source: AttachmentDragSource = {
  blobId: "Gblob-1",
  name: "Invoice.pdf",
  type: "application/pdf",
  size: 51200,
  sourceAccountId: "login-a",
  sourceJmapAccountId: "account-1",
  getBlobUrl: async () => "blob:attachment",
};

describe("useAttachmentDrag", () => {
  afterEach(() => vi.restoreAllMocks());

  it("writes the attachment token and the desktop download entry", async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36',
    );
    const { result } = renderHook(() => useAttachmentDrag(source, true));
    await act(async () => {
      result.current.onPointerEnter();
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });

    const { event, data } = dragEvent();
    act(() => result.current.onDragStart(event));

    expect(parseAttachmentDragPayload(data.get(ATTACHMENT_DRAG_MIME))).toEqual({
      blobId: "Gblob-1",
      name: "Invoice.pdf",
      type: "application/pdf",
      size: 51200,
      sourceAccountId: "login-a",
      sourceJmapAccountId: "account-1",
    });
    expect(data.get("DownloadURL")).toBe("application/pdf:Invoice.pdf:blob:attachment");
    expect(event.dataTransfer.effectAllowed).toBe("copyMove");
  });

  it("does not warm the blob URL when only the token can travel", () => {
    const getBlobUrl = vi.fn(async () => "blob:never");
    const { result } = renderHook(() => useAttachmentDrag({ ...source, getBlobUrl }, true));

    act(() => result.current.onPointerEnter());

    expect(getBlobUrl).not.toHaveBeenCalled();
  });

  it("leaves a large file for the drag: crossing the tile fetches nothing, a drag starts the fetch", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36",
    );
    const getBlobUrl = vi.fn(() => Promise.withResolvers<string | null>().promise);
    const { result } = renderHook(() => useAttachmentDrag({ ...source, size: HOVER_PREFETCH_MAX_BYTES + 1, getBlobUrl }, true));

    act(() => result.current.onPointerEnter());
    expect(getBlobUrl).not.toHaveBeenCalled();

    const { event } = dragEvent();
    act(() => result.current.onDragStart(event));
    expect(getBlobUrl).toHaveBeenCalledTimes(1);
  });

  it("lets a token-only drag start before the blob URL exists", () => {
    const { result } = renderHook(() => useAttachmentDrag({
      ...source,
      getBlobUrl: () => Promise.withResolvers<string | null>().promise,
    }, true));

    const { event, data, preventDefault } = dragEvent();
    act(() => result.current.onDragStart(event));

    expect(data.has(ATTACHMENT_DRAG_MIME)).toBe(true);
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it("stays draggable for a blob even where DownloadURL is ignored", () => {
    const { result } = renderHook(() => useAttachmentDrag(source, true));
    expect(result.current.draggable).toBe(true);
  });

  it("releases a file that arrives after the tile is gone", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36",
    );
    const revoke = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { revokeObjectURL: revoke }));
    const { promise, resolve } = Promise.withResolvers<string | null>();
    const { result, unmount } = renderHook(() => useAttachmentDrag({ ...source, getBlobUrl: () => promise }, true));

    act(() => result.current.onPointerEnter());
    unmount();
    resolve("blob:late");
    await vi.waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:late"));
    vi.unstubAllGlobals();
  });
});
