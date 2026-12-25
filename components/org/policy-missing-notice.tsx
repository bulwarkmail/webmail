'use client';

import { useTranslations } from 'next-intl';
import { Info } from '@/components/icons';
import { usePolicyStore } from '@/stores/policy-store';

/**
 * A line across the top of the apps while the organisation's settings
 * couldn't be loaded and the page holds to the strict ones
 * (stores/policy-store.ts `missing`). It goes by itself once they load.
 */
export function PolicyMissingNotice() {
  const t = useTranslations('policy_load');
  const missing = usePolicyStore((s) => s.missing);
  if (!missing) return null;
  return (
    <div
      role="status"
      data-testid="policy-missing-notice"
      data-window-top-row=""
      data-notice-bar=""
      className="flex shrink-0 items-start gap-2 border-b border-border bg-muted px-3 py-2 text-sm text-foreground sm:px-4"
    >
      <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{t('missing')}</span>
    </div>
  );
}
