"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Eye } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { useDevicePolicy } from "@/hooks/use-device-policy";
import { useNoThirdPartyTraffic } from "@/hooks/use-third-party-mode";
import { canDownload } from "@/lib/device-policy";
import { IBIS_OFFICE_URL, isIbisAttachment, type IbisAttachment } from "@/lib/ibis-attachment";
import { lazyComponent } from "@/lib/lazy-component";
import type { EmailBlobContext } from "@/stores/email/types";

const IbisAttachmentDialog = lazyComponent(() =>
  import("./ibis-attachment-dialog").then((module) => module.IbisAttachmentDialog)
);

interface Props {
  attachment: IbisAttachment;
  source: EmailBlobContext;
  phishingMarked: boolean;
}

export function IbisAttachmentAction({ attachment, source, phishingMarked }: Props) {
  const t = useTranslations("email_viewer");
  const [open, setOpen] = useState(false);
  const devices = useDevicePolicy(source.clientAccountId);
  const outsideTrafficOff = useNoThirdPartyTraffic();

  if (!IBIS_OFFICE_URL || !source.client || outsideTrafficOff || phishingMarked || devices.noDownloads || devices.watermark || !isIbisAttachment(attachment)) return null;

  const label = t("office_open_in_browser", { name: attachment.name });
  const policySubject = source.clientAccountId ?? { client: source.client };

  return (
    <>
      <IconButton
        label={label}
        title={label}
        className="shrink-0 text-muted-foreground hover:text-foreground"
        onClick={(event) => {
          event.stopPropagation();
          if (canDownload(policySubject)) setOpen(true);
        }}
      >
        <Eye className="h-4 w-4" aria-hidden="true" />
      </IconButton>
      {open && (
        <IbisAttachmentDialog
          officeUrl={IBIS_OFFICE_URL}
          blobId={attachment.blobId}
          name={attachment.name}
          type={attachment.type}
          client={source.client}
          accountId={source.accountId}
          clientAccountId={source.clientAccountId}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
