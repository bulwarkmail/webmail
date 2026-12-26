import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { FileBlockWords } from '@/lib/compose/file-links';
import { getLocaleDirection } from '@/i18n/direction';

/** The app's words in the block of linked files (lib/compose/file-links.ts). */
export function useFileBlockWords(): FileBlockWords {
  const tViewer = useTranslations('email_viewer');
  const tFiles = useTranslations('fileDrop');
  const rtl = getLocaleDirection(useLocale()) === 'rtl';
  return useMemo(() => ({
    download: tViewer('download'),
    summary: (count, size) => (size ? tFiles('files_summary_size', { count, size }) : tFiles('files_summary', { count })),
    rtl,
  }), [tViewer, tFiles, rtl]);
}
