'use client';

import { useTranslations } from 'next-intl';
import { Forward, Reply } from '@/components/icons';
import { useOwnResponses } from '@/hooks/use-own-responses';
import type { Email } from '@/lib/jmap/types';
import { cn } from '@/lib/cn';
import { formatDateTime } from '@/lib/date-format';
import { useSettingsStore } from '@/stores/settings-store';
import type { EmailBlobContext } from '@/stores/email/types';

/** Whether `email` was replied to or forwarded: the banner has something to say. */
export function hasOwnResponse(email: Pick<Email, 'keywords'>): boolean {
  return !!email.keywords?.$answered || !!email.keywords?.$forwarded;
}

/** "You replied to this message on <date>." and the same for a forward, above a message with $answered or $forwarded (#2081). */
export function OwnResponseBanner({ email, blobSource, className }: { email: Email; blobSource?: EmailBlobContext; className?: string }) {
  const t = useTranslations('email_viewer.own_response');
  const timeFormat = useSettingsStore((state) => state.timeFormat);
  const responses = useOwnResponses(email, blobSource);
  if (!responses) return null;
  const formatWhen = (date: string): string => formatDateTime(date, timeFormat, { year: 'numeric', month: 'short', day: 'numeric' });

  return (
    <div
      role="note"
      data-testid="own-response-banner"
      data-notice-bar=""
      className={cn('flex flex-col gap-1 border-b border-border bg-muted/30 px-4 py-2 text-sm text-muted-foreground sm:px-6', className)}
    >
      {responses.replied && (
        <span className="flex items-start gap-2">
          <Reply className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {responses.repliedAt ? t('replied_on', { date: formatWhen(responses.repliedAt) }) : t('replied')}
        </span>
      )}
      {responses.forwarded && (
        <span className="flex items-start gap-2">
          <Forward className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {responses.forwardedAt ? t('forwarded_on', { date: formatWhen(responses.forwardedAt) }) : t('forwarded')}
        </span>
      )}
    </div>
  );
}
