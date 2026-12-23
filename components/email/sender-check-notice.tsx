"use client";

import { useTranslations } from "next-intl";
import { AlertTriangle } from "@/components/icons";
import { cn } from "@/lib/cn";
import type { Email } from "@/lib/jmap/types";
import { senderCheckText } from "./message-details";
import { ReaderNotice } from "./reader-banners";

/**
 * The sender check in words, under a message's header: the receiving
 * server's checks don't back the From address. The open message and every
 * unfolded message of a conversation show the same line. Nothing when they do.
 */
export function SenderCheckNotice({ email, padding = "px-6" }: { email: Email; padding?: string }) {
  const t = useTranslations("email_viewer");
  const { verification, label, message } = senderCheckText(email, t);
  if (!verification) return null;
  return (
    <div className="border-b border-border bg-muted/30 isolate" data-reader-security-warnings="" data-plugin-list-avoid="">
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
