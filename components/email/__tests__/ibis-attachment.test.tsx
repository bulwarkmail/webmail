import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IBIS_ATTACHMENT_LIMIT } from "@/lib/ibis-attachment";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { IbisAttachmentAction } from "../ibis-attachment-action";

const { policy, canDownload, attachIframe, load } = vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_IBIS_OFFICE_URL", "https://office.example/ibisoffice/0.8.13/");
  return {
    policy: { noDownloads: false, watermark: false, outsideTrafficOff: false },
    canDownload: vi.fn(),
    attachIframe: vi.fn(),
    load: vi.fn(),
  };
});

vi.mock("@/lib/lite", () => ({ IS_LITE_STALWART: true }));
vi.mock("@/hooks/use-device-policy", () => ({ useDevicePolicy: () => policy }));
vi.mock("@/hooks/use-third-party-mode", () => ({ useNoThirdPartyTraffic: () => policy.outsideTrafficOff }));
vi.mock("@/lib/third-party-mode", () => ({ noThirdPartyTraffic: () => policy.outsideTrafficOff }));
vi.mock("@/lib/device-policy", () => ({ canDownload, devicesForAccount: () => policy }));
vi.mock("@/vendor/ibis-office/0.8.13/ibisoffice-host.js", () => ({ attachIframe }));

const attachment = {
  blobId: "test-blob",
  name: "rapport.docx",
  size: 100,
  type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

function showAction(part = attachment, phishingMarked = false) {
  const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04]).buffer;
  const fetchBlobArrayBuffer = vi.fn().mockResolvedValue(bytes);
  const source = {
    client: { fetchBlobArrayBuffer } as unknown as IJMAPClient,
    accountId: "shared-mailbox-owner",
    clientAccountId: "signed-in-account",
  };
  render(<IbisAttachmentAction attachment={part} source={source} phishingMarked={phishingMarked} />);
  return { bytes, fetchBlobArrayBuffer };
}

beforeEach(() => {
  policy.noDownloads = false;
  policy.watermark = false;
  policy.outsideTrafficOff = false;
  canDownload.mockReturnValue(true);
  attachIframe.mockResolvedValue({ load, destroy: vi.fn() });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Ibis Office message attachments", () => {
  it("loads a shared attachment through its owner's account and sends read-only bytes to Ibis", async () => {
    const { bytes, fetchBlobArrayBuffer } = showAction();
    expect(fetchBlobArrayBuffer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "office_open_in_browser" }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    expect(canDownload).toHaveBeenCalledWith("signed-in-account");
    expect(fetchBlobArrayBuffer).toHaveBeenCalledWith(
      attachment.blobId, attachment.name, attachment.type, "shared-mailbox-owner", IBIS_ATTACHMENT_LIMIT + 1,
    );
    expect(attachIframe).toHaveBeenCalledWith(expect.any(HTMLIFrameElement), expect.objectContaining({
      officeOrigin: "https://office.example",
      options: expect.objectContaining({ features: { localFiles: false, print: false, export: false, openLinks: false, fontDownload: false } }),
    }));
    expect(load).toHaveBeenCalledWith({
      bytes, name: attachment.name, version: "read-only-preview", readOnly: true, readOnlyMessage: "office_attachment_read_only",
    });
  });

  it.each(["downloads off", "watermark", "outside traffic off", "phishing", "oversize", "unsupported MIME"])("hides preview for %s", (condition) => {
    policy.noDownloads = condition === "downloads off";
    policy.watermark = condition === "watermark";
    policy.outsideTrafficOff = condition === "outside traffic off";
    const { fetchBlobArrayBuffer } = showAction({
      ...attachment,
      size: condition === "oversize" ? IBIS_ATTACHMENT_LIMIT + 1 : attachment.size,
      type: condition === "unsupported MIME" ? "application/pdf" : attachment.type,
    }, condition === "phishing");
    expect(screen.queryByRole("button", { name: "office_open_in_browser" })).toBeNull();
    expect(fetchBlobArrayBuffer).not.toHaveBeenCalled();
  });

  it("checks download permissions again on click", () => {
    canDownload.mockReturnValue(false);
    const { fetchBlobArrayBuffer } = showAction();
    fireEvent.click(screen.getByRole("button", { name: "office_open_in_browser" }));
    expect(attachIframe).not.toHaveBeenCalled();
    expect(fetchBlobArrayBuffer).not.toHaveBeenCalled();
  });
});
