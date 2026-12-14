"use client";

import { useTranslations } from "next-intl";
import type { Email } from "@/lib/jmap/types";
import { Button } from "@/components/ui/button";
import { CalendarClock, CalendarX, FilePen, Image, Pencil, UserCheck } from "@/components/icons";
import { formatScheduledSendAt } from "@/lib/scheduled-send-label";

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
    <div className="flex items-start gap-3 py-1" data-testid="external-content-notice">
      <div className="w-10 h-10 rounded-full bg-info/15 text-info flex items-center justify-center flex-shrink-0 shadow-sm">
        <Image className="w-5 h-5" />
      </div>
      <div className="flex-1 min-w-0 space-y-2">
        <div>
          <div className="text-[0.6875rem] font-semibold text-muted-foreground">
            External Content
          </div>
          <div className="text-sm font-medium text-foreground break-words">
            {blockedByOrg ? tThirdParty('remote_content_blocked') : t('external_content_warning')}
          </div>
        </div>
        {!blockedByOrg && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {onLoad && (
          <button
            onClick={onLoad}
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground px-3 py-1.5 rounded-md border border-border hover:bg-muted transition-colors min-h-[36px]"
          >
            <Image className="w-3.5 h-3.5" />
            {t('load_external_content')}
          </button>
          )}
          {/* Trusting a forged address would load remote content
            for the next forgery too; and no sender's trust covers an
            attached message's body. The reader offers it only where it may. */}
          {onTrustSender && (
          <button
            onClick={onTrustSender}
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground px-3 py-1.5 rounded-md border border-border hover:bg-muted transition-colors min-h-[36px]"
          >
            <UserCheck className="w-3.5 h-3.5" />
            {t('trust_sender')}
          </button>
          )}
        </div>
        )}
      </div>
    </div>
  );
}
