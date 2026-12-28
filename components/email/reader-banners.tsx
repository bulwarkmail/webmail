"use client";

import { forwardRef, type ButtonHTMLAttributes, type ComponentType, type HTMLAttributes, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { Email } from "@/lib/jmap/types";
import { Button } from "@/components/ui/button";
import { CalendarClock, CalendarX, FilePen, Image, Pencil, ShieldAlert } from "@/components/icons";
import { formatScheduledSendAt } from "@/lib/scheduled-send-label";
import { cn } from "@/lib/cn";

// The icon's colour. The text stays in the foreground colour (a muted
// notice's in the muted one): yellow or green text on the white reader is
// unreadable.
const NOTICE_TONES = {
  muted: "text-muted-foreground",
  foreground: "text-foreground",
  success: "text-success",
  warning: "text-warning",
  destructive: "text-destructive",
} as const;
export type ReaderNoticeTone = keyof typeof NOTICE_TONES;
const NOTICE_TEXT_TONE = (tone: ReaderNoticeTone) => (tone === "muted" ? "text-muted-foreground" : "text-foreground");

// The notice row's parts. The plugin kit's InfoBar and BarButton copy the
// icon's and the action's word for word (lib/plugin-sandbox/ui-kit/notice-classes.ts,
// kept equal by plugin-ui-kit.test.tsx).
export const NOTICE_ROW_CLASS = "flex items-start gap-2 py-1 text-sm";
export const NOTICE_ICON_CLASS = "w-4 h-4 mt-0.5 flex-shrink-0";
export const NOTICE_BODY_CLASS = "flex-1 min-w-0 flex flex-wrap items-center justify-between gap-x-3 gap-y-1";
export const NOTICE_TEXT_CLASS = "min-w-0 flex-1 basis-48 break-words";
export const NOTICE_ACTIONS_CLASS = "flex flex-wrap items-center gap-x-2 gap-y-1";
export const NOTICE_ACTION_CLASS = "inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground hover:bg-muted px-3 py-1.5 rounded-md transition-colors min-h-9 text-start disabled:opacity-50";

/**
 * One notice in the reader (blocked content, a read receipt, the sender
 * check, an invitation, a structured mail card): the icon plain, in the
 * notice's tone, on its first line, then the text, and the actions
 * after it, or under it where they don't fit. No box, no tinted chip, no
 * label above the text: `label` names the notice for screen readers.
 * `rootProps`: what the row itself does (an invitation folded away opens on
 * a click).
 */
export function ReaderNotice({ icon: Icon, tone = "muted", label, children, actions, testId, as: Root = "div", rootProps }: {
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" | "false" }>;
  tone?: ReaderNoticeTone;
  label?: string;
  children: ReactNode;
  actions?: ReactNode;
  testId?: string;
  as?: "div" | "section";
  rootProps?: HTMLAttributes<HTMLElement> & Record<`data-${string}`, string | undefined>;
}) {
  return (
    <Root
      role={label && Root === "div" ? "group" : undefined}
      aria-label={label}
      data-reader-notice=""
      data-testid={testId}
      {...rootProps}
      className={cn(NOTICE_ROW_CLASS, rootProps?.className)}
    >
      {/* Beside a button, the icon and the first line stand level with its label. */}
      <Icon aria-hidden className={cn(NOTICE_ICON_CLASS, actions && "mt-2.5", NOTICE_TONES[tone])} />
      <div className={NOTICE_BODY_CLASS}>
        <div className={cn(NOTICE_TEXT_CLASS, actions && "py-2", NOTICE_TEXT_TONE(tone))}>{children}</div>
        {actions && <div className={NOTICE_ACTIONS_CLASS}>{actions}</div>}
      </div>
    </Root>
  );
}

/** An action of a reader notice: plain until pointed at, at least 36 px high. */
export const ReaderNoticeAction = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(
  function ReaderNoticeAction({ className, type = "button", ...props }, ref) {
    return <button ref={ref} type={type} data-button="outline" data-button-size="sm" className={cn(NOTICE_ACTION_CLASS, className)} {...props} />;
  },
);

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
    <div data-notice-bar="" className="border-b border-border bg-primary/10">
      <div className="px-4 sm:px-6 py-2.5 flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2">
        <div className="flex items-center gap-2 text-foreground">
          <CalendarClock className="w-4 h-4 text-primary" />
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
    <div data-notice-bar="" className="border-b border-border bg-warning/10">
      <div className="px-6 py-2.5 flex items-center justify-between">
        <div className="flex items-center gap-2 text-foreground">
          <FilePen className="w-4 h-4 text-warning" />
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
export function RemoteContentNotice({ blockedByOrg, onLoad, onTrustSender, onTrustDomain, domain }: {
  /** The organisation turned remote content off: nothing to offer. */
  blockedByOrg: boolean;
  /** Load it for this message: under "ask", and under "block" when a check speaks against a trusted sender's address. */
  onLoad?: () => void;
  /** Trust the sender and load it. */
  onTrustSender?: () => void;
  /** Trust the sender's whole domain and load it (#2328). */
  onTrustDomain?: () => void;
  /** The sender's domain, shown in the domain-trust action. */
  domain?: string;
}) {
  const t = useTranslations('email_viewer');
  const tThirdParty = useTranslations('third_party');
  return (
    <ReaderNotice
      icon={Image}
      label={t('external_content_label')}
      testId="external-content-notice"
      rootProps={{ 'data-notice-kind': 'remote-content' }}
      actions={!blockedByOrg && (onLoad || onTrustSender || (onTrustDomain && domain)) ? (
        <>
          {onLoad && <ReaderNoticeAction onClick={onLoad}>{t('load_external_content')}</ReaderNoticeAction>}
          {/* Trusting a forged address would load remote content
            for the next forgery too; and no sender's trust covers an
            attached message's body. The reader offers it only where it may. */}
          {onTrustSender && <ReaderNoticeAction onClick={onTrustSender}>{t('trust_sender')}</ReaderNoticeAction>}
          {onTrustDomain && domain && (
            <ReaderNoticeAction onClick={onTrustDomain}>{t('trust_domain', { domain })}</ReaderNoticeAction>
          )}
        </>
      ) : undefined}
    >
      {blockedByOrg ? tThirdParty('remote_content_blocked') : t('external_content_warning')}
    </ReaderNotice>
  );
}

/** The message's signature covers only some of its text, and the body shows that alone until `onShowAll`. */
export function PartlySignedNotice({ onShowAll }: { onShowAll?: () => void }) {
  const t = useTranslations('email_viewer');
  return (
    <ReaderNotice
      icon={ShieldAlert}
      testId="partly-signed-notice"
      rootProps={{ 'data-notice-kind': 'partly-signed' }}
      actions={onShowAll && <ReaderNoticeAction onClick={onShowAll}>{t('partly_signed_show_all')}</ReaderNoticeAction>}
    >
      {t('partly_signed')}
    </ReaderNotice>
  );
}
