import { describe, expect, it } from "vitest";
import {
  ATTACHMENT_DRAG_MIME,
  attachmentDragPayloadFromDataTransfer,
  hasAttachmentDrag,
  parseAttachmentDragPayload,
} from "../attachment-drag-payload";

const payload = {
  blobId: "Gblob-1",
  name: "Invoice.pdf",
  type: "application/pdf",
  size: 51200,
  sourceAccountId: "login-a",
  sourceJmapAccountId: "account-1",
};

function transfer(raw: string, types = [ATTACHMENT_DRAG_MIME]): DataTransfer {
  return {
    types,
    getData: (type: string) => (type === ATTACHMENT_DRAG_MIME ? raw : ""),
  } as unknown as DataTransfer;
}

describe("attachment drag payload", () => {
  it("keeps the blob and the account that owns it", () => {
    expect(parseAttachmentDragPayload(JSON.stringify(payload))).toEqual(payload);
  });

  it("floors a fractional size", () => {
    expect(parseAttachmentDragPayload(JSON.stringify({ ...payload, size: 12.9 }))?.size).toBe(12);
  });

  it("leaves out optional account fields when they are absent", () => {
    expect(parseAttachmentDragPayload(JSON.stringify({ blobId: "b", name: "n", type: "t", size: 0 })))
      .toEqual({ blobId: "b", name: "n", type: "t", size: 0 });
  });

  it.each([
    ["not JSON", "{"],
    ["an array", "[]"],
    ["no blob id", JSON.stringify({ ...payload, blobId: "" })],
    ["a malformed blob id", JSON.stringify({ ...payload, blobId: "not a blob id" })],
    ["no name", JSON.stringify({ ...payload, name: "" })],
    ["no type", JSON.stringify({ ...payload, type: "" })],
    ["a negative size", JSON.stringify({ ...payload, size: -1 })],
    ["a string size", JSON.stringify({ ...payload, size: "12" })],
    ["a malformed login", JSON.stringify({ ...payload, sourceAccountId: 7 })],
    ["a malformed JMAP account", JSON.stringify({ ...payload, sourceJmapAccountId: "" })],
  ])("refuses %s", (_label, raw) => {
    expect(parseAttachmentDragPayload(raw)).toBeNull();
  });

  it("reads only its own MIME type at drop time", () => {
    const raw = JSON.stringify(payload);
    expect(attachmentDragPayloadFromDataTransfer(transfer(raw))).toEqual(payload);
    expect(attachmentDragPayloadFromDataTransfer(transfer(raw, ["text/plain"]))).toBeNull();
    expect(hasAttachmentDrag([ATTACHMENT_DRAG_MIME])).toBe(true);
    expect(hasAttachmentDrag(["Files"])).toBe(false);
  });
});
