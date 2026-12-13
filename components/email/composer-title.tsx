'use client';

import { useTranslations } from 'next-intl';
import { AlertCircle, Save, Check } from '@/components/icons';
import { cn } from '@/lib/utils';

export function ComposerTitle({ title, saveStatus, savedOnDevice, phoneLayout }: {
  title: string;
  saveStatus: 'idle' | 'saving' | 'saved' | 'error';
  savedOnDevice: boolean;
  phoneLayout: boolean;
}) {
  const t = useTranslations('email_composer');
  const tOfflineDrafts = useTranslations('offlineDrafts');
  return (
    <div className="flex min-w-0 items-center gap-2" data-testid="composer-save-status" data-status={saveStatus}>
      <h3 className="min-w-0 truncate font-semibold text-base">
        {title}
      </h3>
      {/* On a phone the title row is full with Discard and Send: only a failed save shows there. */}
      {saveStatus === 'saving' && (
        <div className={cn("flex items-center gap-1 text-xs text-muted-foreground", phoneLayout && "max-md:hidden")}>
          <Save className="w-3 h-3 animate-pulse" />
          <span className={phoneLayout ? "hidden md:inline" : undefined}>{t('saving')}</span>
        </div>
      )}
      {saveStatus === 'saved' && (
        <div className={cn("flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400", phoneLayout && "max-md:hidden")}>
          <Check className="w-3 h-3" />
          <span className={phoneLayout ? "hidden md:inline" : undefined}>{savedOnDevice ? tOfflineDrafts('saved_on_device') : t('draft_saved')}</span>
        </div>
      )}
      {saveStatus === 'error' && (
        <div className="flex items-center gap-1 text-xs text-red-600 dark:text-red-400">
          <AlertCircle className="w-3 h-3" />
          <span className={phoneLayout ? "hidden md:inline" : undefined}>{t('save_failed')}</span>
        </div>
      )}
    </div>
  );
}
