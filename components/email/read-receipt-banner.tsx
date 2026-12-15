'use client';

import { SendUnconfirmedError } from '@/lib/jmap/email-submission';
import { useState } from 'react';
import { MailCheck, Loader2, CheckCircle } from '@/components/icons';
import { useTranslations } from 'next-intl';
import { ReaderNotice, ReaderNoticeAction } from './reader-banners';

interface ReadReceiptBannerProps {
  /** Address that requested the receipt (Disposition-Notification-To). */
  requestedBy: string;
  /** Sends the MDN. Should resolve when the receipt has been submitted. */
  onSend: () => Promise<void>;
  /** Suppresses the request without sending (sets $MDNSent server-side). */
  onIgnore: () => void;
}

export function ReadReceiptBanner({ requestedBy, onSend, onIgnore }: ReadReceiptBannerProps) {
  const t = useTranslations('email_viewer.read_receipt');
  const errors = useTranslations('errors');
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'unconfirmed'>('idle');

  // The Send button that had focus is gone: the confirmation takes focus
  // and is read out, instead of focus falling back to the page.
  if (state === 'sent') {
    return (
      <div role="status" tabIndex={-1} ref={(el) => el?.focus()} className="outline-none">
        <ReaderNotice icon={CheckCircle} tone="success" label={t('label')}>{t('sent')}</ReaderNotice>
      </div>
    );
  }

  return (
    <ReaderNotice
      icon={MailCheck}
      label={t('label')}
      actions={(
        <>
          <ReaderNoticeAction
            onClick={async () => {
              setState('sending');
              try {
                await onSend();
                setState('sent');
              } catch (error) {
                setState(error instanceof SendUnconfirmedError ? 'unconfirmed' : 'idle');
              }
            }}
            disabled={state === 'sending'}
          >
            {state === 'sending' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {state === 'unconfirmed' ? errors('retry') : t('send')}
          </ReaderNoticeAction>
          <ReaderNoticeAction onClick={onIgnore}>{t('ignore')}</ReaderNoticeAction>
        </>
      )}
    >
      {t('prompt')}
      <span className="block text-xs break-all">{t('requested_by', { address: requestedBy })}</span>
    </ReaderNotice>
  );
}
