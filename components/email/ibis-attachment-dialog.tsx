"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons";
import { Dialog } from "@/components/ui/dialog";
import { devicesForAccount } from "@/lib/device-policy";
import { IBIS_ATTACHMENT_LIMIT } from "@/lib/ibis-attachment";
import { noThirdPartyTraffic } from "@/lib/third-party-mode";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { attachIframe, type IbisOfficeHandle } from "@/vendor/ibis-office/0.8.13/ibisoffice-host.js";

interface Props {
  officeUrl: string;
  blobId: string;
  name: string;
  type: string;
  client: IJMAPClient;
  accountId?: string;
  clientAccountId?: string;
  onClose: () => void;
}

export function IbisAttachmentDialog({ officeUrl, blobId, name, type, client, accountId, clientAccountId, onClose }: Props) {
  const tViewer = useTranslations("email_viewer");
  const locale = useLocale();
  const readOnlyMessage = tViewer("office_attachment_read_only");
  const containerRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const office = new URL(officeUrl);
    const policySubject = clientAccountId ?? { client };
    const allowsPreview = () => {
      const policy = devicesForAccount(policySubject);
      return !noThirdPartyTraffic() && !policy.noDownloads && !policy.watermark;
    };
    if (office.protocol !== "https:" || office.origin === window.location.origin || !allowsPreview()) {
      setStatus("error");
      return;
    }

    const iframe = document.createElement("iframe");
    const viewerUrl = new URL("index.html", office);
    viewerUrl.searchParams.set("host", "1");
    viewerUrl.searchParams.set("origin", window.location.origin);
    iframe.src = viewerUrl.href;
    iframe.title = name;
    iframe.referrerPolicy = "no-referrer";
    iframe.setAttribute("sandbox", "allow-scripts allow-same-origin");
    iframe.className = "absolute inset-0 h-full w-full border-0";
    container.appendChild(iframe);

    let closed = false;
    let handle: IbisOfficeHandle | undefined;

    async function openDocument() {
      try {
        const connected = await attachIframe(iframe, {
          officeOrigin: office.origin,
          connectTimeoutSeconds: 60,
          options: {
            locale: locale === "it" ? "it" : "auto",
            ui: { menuBar: false, toolBar: false, fontSetupPrompt: false, startWindow: false },
            features: { localFiles: false, print: false, export: false, openLinks: false, fontDownload: false },
            resources: {
              listUrl: new URL("empty-resources.txt", office).href,
              fontListUrl: new URL("empty-resources.txt", office).href,
            },
          },
          onEvent(event) {
            if (closed) return;
            if (event.type === "rendered" && event.name === name) setStatus("ready");
            if (event.type === "error" || event.type === "openFailed") setStatus("error");
          },
        });

        if (closed) {
          connected.destroy();
          return;
        }
        handle = connected;
        if (!allowsPreview()) {
          setStatus("error");
          return;
        }

        // Reuse the message's login and owning JMAP account. Read one byte
        // beyond the preview limit to reject an oversized or stale blob.
        const bytes = await client.fetchBlobArrayBuffer(blobId, name, type, accountId, IBIS_ATTACHMENT_LIMIT + 1);
        if (closed) return;
        const signature = new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength));
        if (!allowsPreview() || bytes.byteLength > IBIS_ATTACHMENT_LIMIT
          || signature[0] !== 0x50 || signature[1] !== 0x4b || signature[2] !== 0x03 || signature[3] !== 0x04) {
          setStatus("error");
          return;
        }

        await handle.load({ name, bytes, version: "read-only-preview", readOnly: true, readOnlyMessage });
      } catch {
        if (!closed) setStatus("error");
      }
    }

    void openDocument();
    return () => {
      closed = true;
      handle?.destroy();
      iframe.remove();
    };
  }, [officeUrl, blobId, name, type, client, accountId, clientAccountId, locale, readOnlyMessage]);

  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={<bdi>{name}</bdi>}
      size="full-on-phone"
      className="sm:h-[calc(100dvh-3rem)] sm:max-w-7xl"
      bodyClassName="relative min-h-0 flex-1 p-0"
      footer={
        <a
          className="text-xs text-muted-foreground underline"
          href="https://github.com/ibisjp/ibis-office"
          target="_blank"
          rel="noopener noreferrer"
        >
          Powered by ibisOffice
        </a>
      }
      testId="ibis-attachment-dialog"
      inPage
    >
      <div
        ref={containerRef}
        className={status === "ready" ? "absolute inset-0" : "pointer-events-none absolute inset-0 opacity-0"}
        data-ibis-status={status}
      />
      {status === "loading" && (
        <div role="status" className="flex items-center justify-center gap-2 p-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          {tViewer("office_attachment_loading")}
        </div>
      )}
      {status === "error" && (
        <p role="alert" className="p-6 text-center text-sm text-muted-foreground">{tViewer("office_attachment_error")}</p>
      )}
    </Dialog>
  );
}
