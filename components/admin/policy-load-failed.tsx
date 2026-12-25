'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';

/** In place of the policy's controls while it couldn't be loaded: what they'd show, and save, would be the defaults. */
export function PolicyLoadFailed({ onRetry }: { onRetry: () => void }) {
  const tOrg = useTranslations('admin.org');
  const tCommon = useTranslations('admin.common');
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3">
      <p className="text-sm text-destructive">{tOrg('load_failed')}</p>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>{tCommon('retry')}</Button>
    </div>
  );
}
