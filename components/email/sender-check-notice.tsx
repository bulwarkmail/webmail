"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangle } from "@/components/icons";
import { cn } from "@/lib/cn";
import type { Email } from "@/lib/jmap/types";
import { senderCheckText } from "./message-details";
import { ReaderNotice } from "./reader-banners";

/**
 * The sender check in words, under a message's header: the receiving
 * server's checks don't back the From address. Nothing when they do. A
 * function for the reader, which has the check at hand and draws often;
 * SenderCheckNotice is the same for a message of a conversation.
 */
export function renderSenderCheckNotice(
  t: ReturnType<typeof useTranslations>,
  { verification, label, message }: ReturnType<typeof senderCheckText>,
  padding = "px-6",
): ReactNode {
  if (!verification) return null;
  return (
    <div className="border-b border-border bg-muted/30 isolate" data-notice-bar="" data-reader-security-warnings="" data-plugin-list-avoid="">
      <div className={cn(padding, "py-1.5")}>
        <ReaderNotice
          icon={AlertTriangle}
          tone={verification.status === "failed" ? "destructive" : "warning"}
          label={label}
          testId="sender-check-warning"
        >
          <span className="block font-medium">{message}</span>
          <span className="block">{t("sender_check.caution")}</span>
        </ReaderNotice>
      </div>
    </div>
  );
}

/** The sender check of an unfolded message of a conversation, as the open message has it. */
export function SenderCheckNotice({ email, padding }: { email: Email; padding: string }) {
  const t = useTranslations("email_viewer");
  return renderSenderCheckNotice(t, senderCheckText(email, t), padding);
}
