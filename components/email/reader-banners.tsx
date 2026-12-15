"use client";

import type { ComponentType, ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { Email } from "@/lib/jmap/types";
import { Button } from "@/components/ui/button";
import { CalendarClock, CalendarX, FilePen, Image, Pencil } from "@/components/icons";
import { formatScheduledSendAt } from "@/lib/scheduled-send-label";
import { cn } from "@/lib/cn";

const NOTICE_TONES = {
  muted: "text-muted-foreground",
  success: "text-success",
  destructive: "text-destructive",
} as const;

/**
 * One notice in the reader (blocked content, a read receipt, an invitation
 * being read or unreadable): the icon plain, in the notice's text colour, on
 * its first line, then the text, and the actions after it, or under it where
 * they don't fit. `label` names the notice for screen readers.
 */
export function ReaderNotice({ icon: Icon, tone = "muted", label, children, actions, testId }: {
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  tone?: keyof typeof NOTICE_TONES;
  label?: string;
  children: ReactNode;
  actions?: ReactNode;
  testId?: string;
}) {
  return (
    <div
      role={label ? "group" : undefined}
      aria-label={label}
      data-reader-notice=""
      data-testid={testId}
      className="flex items-start gap-2 py-1 text-sm"
    >
      <Icon aria-hidden className={cn("w-4 h-4 mt-0.5 flex-shrink-0", NOTICE_TONES[tone])} />
      <div className="flex-1 min-w-0 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className={cn("min-w-0 flex-1 basis-48 break-words", NOTICE_TONES[tone])}>{children}</div>
        {actions && <div className="flex flex-wrap items-center gap-x-2 gap-y-1">{actions}</div>}
      </div>
    </div>
  );
}

/** An action of a reader notice: as the conversation view's notices have them. */
export function ReaderNoticeAction({ onClick, disabled, children }: { onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <Button variant="ghost" size="sm" className="h-auto min-h-9 py-1.5 text-start gap-1.5" onClick={onClick} disabled={disabled}>
      {children}
    </Button>
  );
}

/** A scheduled message: when it goes out, and on a phone the actions the toolbar has elsewhere. */
export function ScheduledBanner({ email, timeFormat, canCancel, onReschedule, onCancelForEdit, onCancelSend }: {
  email: Email;
  timeFormat: '12h' | '24h';
  canCancel: boolean;
  onReschedule: () => void;
  onCancelForEdit?: () => void;
  onCancelSend?: () => void;
}) {
  const t = useTranslations('email_viewer');
  return (
    <div className="border-b border-border bg-primary/10">
      <div className="px-4 sm:px-6 py-2.5 flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2">
        <div className="flex items-center gap-2 text-primary">
          <CalendarClock className="w-4 h-4" />
          <span className="text-sm font-medium">
            {t('scheduled_banner', { date: email.scheduledSendAt ? formatScheduledSendAt(email.scheduledSendAt, timeFormat) : '' })}
          </span>
        </div>
        {/* The toolbar has these from sm up; on the phone it has no room. */}
        <div className="flex flex-wrap items-center gap-2 sm:hidden">
          {canCancel && (
            <>
              <Button
                size="sm"
                variant="outline"
                onClick={onReschedule}
                className="gap-1.5"
              >
                <CalendarClock className="w-3.5 h-3.5" />
                {t('reschedule_send')}
              </Button>
              <Button size="sm" variant="outline" onClick={onCancelForEdit} className="gap-1.5">
                <Pencil className="w-3.5 h-3.5" />
                {email.isSmimeScheduled ? t('cancel_and_compose_again') : t('cancel_and_edit')}
              </Button>
              {onCancelSend && !email.isSmimeScheduled && (
                <Button size="sm" variant="outline" onClick={onCancelSend} className="gap-1.5">
                  <CalendarX className="w-3.5 h-3.5" />
                  {t('cancel_scheduled_send')}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** A draft opened in the reader. */
export function DraftBanner() {
  const t = useTranslations('email_viewer');
  return (
    <div className="border-b border-border bg-warning/10">
      <div className="px-6 py-2.5 flex items-center justify-between">
        <div className="flex items-center gap-2 text-warning">
          <FilePen className="w-4 h-4" />
          <span className="text-sm font-medium">{t('draft_banner')}</span>
        </div>
      </div>
    </div>
  );
}

/**
 * The body's remote content is held back: why, and the ways to load it
 * there are (this message, or the sender trusted from now on).
 */
export function RemoteContentNotice({ blockedByOrg, onLoad, onTrustSender }: {
  /** The organisation turned remote content off: nothing to offer. */
  blockedByOrg: boolean;
  /** Load it for this message (the "ask" policy). */
  onLoad?: () => void;
  /** Trust the sender and load it. */
  onTrustSender?: () => void;
}) {
  const t = useTranslations('email_viewer');
  const tThirdParty = useTranslations('third_party');
  return (
    <ReaderNotice
      icon={Image}
      label={t('external_content_label')}
      testId="external-content-notice"
      actions={!blockedByOrg && (onLoad || onTrustSender) ? (
        <>
          {onLoad && <ReaderNoticeAction onClick={onLoad}>{t('load_external_content')}</ReaderNoticeAction>}
          {/* Trusting a forged address would load remote content
            for the next forgery too; and no sender's trust covers an
            attached message's body. The reader offers it only where it may. */}
          {onTrustSender && <ReaderNoticeAction onClick={onTrustSender}>{t('trust_sender')}</ReaderNoticeAction>}
        </>
      ) : undefined}
    >
      {blockedByOrg ? tThirdParty('remote_content_blocked') : t('external_content_warning')}
    </ReaderNotice>
  );
}
