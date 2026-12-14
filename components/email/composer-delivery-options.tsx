'use client';

import { useTranslations } from 'next-intl';
import { ComposerToolbarMenuCheckItem } from './composer-toolbar-menu';

type Toggle = { checked: boolean; toggle: () => void };

export function ComposerDeliveryOptions({ plain, receipt, dsn, tls }: {
  plain: Toggle;
  receipt: Toggle;
  dsn?: Toggle;
  tls?: Toggle;
}) {
  const t = useTranslations('email_composer');
  const tWords = useTranslations('compose_words');
  return (
    <>
      <ComposerToolbarMenuCheckItem
        checked={plain.checked}
        onToggle={plain.toggle}
        description={t('option_plain_text_hint')}
        testId="composer-format-toggle"
      >
        {t('option_plain_text')}
      </ComposerToolbarMenuCheckItem>
      <ComposerToolbarMenuCheckItem
        checked={receipt.checked}
        onToggle={receipt.toggle}
        description={t('option_read_receipt_hint')}
        testId="composer-read-receipt-toggle"
      >
        {t('option_read_receipt')}
      </ComposerToolbarMenuCheckItem>
      {dsn && (
        <ComposerToolbarMenuCheckItem
          checked={dsn.checked}
          onToggle={dsn.toggle}
          description={t('option_dsn_hint')}
          testId="composer-dsn-toggle"
        >
          {t('option_dsn')}
        </ComposerToolbarMenuCheckItem>
      )}
      {/* REQUIRETLS only secures the way there, so it is an advanced
          option; one already ticked stays visible to untick. */}
      {tls && (
        <ComposerToolbarMenuCheckItem
          checked={tls.checked}
          onToggle={tls.toggle}
          description={tWords('require_tls_hint')}
          testId="composer-require-tls-toggle"
        >
          {tWords('require_tls')}
        </ComposerToolbarMenuCheckItem>
      )}
    </>
  );
}
