'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { inputClass } from '@/components/admin/config-items';
import { Button } from '@/components/ui/button';
import { estimateImpact, type Impact } from '@/lib/admin/policy-impact';
import type { SettingsPolicy } from '@/lib/admin/types';

export function PolicyImpact({ current, proposed }: { current: SettingsPolicy; proposed: SettingsPolicy }) {
  const t = useTranslations('policy_impact');
  const [sample, setSample] = useState('');
  const [result, setResult] = useState<Impact | 'failed'>();
  const [progress, setProgress] = useState<number>();
  const job = useRef<AbortController | null>(null);

  function reset() {
    job.current?.abort();
    job.current = null;
    setProgress(undefined);
    setResult(undefined);
  }
  useEffect(() => {
    reset();
    return () => job.current?.abort();
  }, [current, proposed]);

  async function run() {
    reset();
    const controller = new AbortController();
    job.current = controller;
    setProgress(0);
    try {
      const impact = await estimateImpact(current, proposed, sample, controller.signal,
        (done, total) => setProgress(done / total));
      if (!controller.signal.aborted) setResult(impact);
    } catch {
      if (!controller.signal.aborted) setResult('failed');
    } finally {
      if (job.current === controller) {
        job.current = null;
        setProgress(undefined);
      }
    }
  }

  return <details className="space-y-2" onToggle={event => {
    if (!event.currentTarget.open) { reset(); setSample(''); }
  }}>
    <summary className="cursor-pointer text-sm">{t('title')}</summary>
    <p className="text-xs text-muted-foreground">{t('description')}</p>
    <label className="block text-sm">{t('sample')}
      <textarea className={inputClass + ' w-full'} rows={4} value={sample}
        placeholder="jo@example.org sales@example.org" autoComplete="off" spellCheck={false}
        onChange={event => { reset(); setSample(event.target.value); }} />
    </label>
    <div className="flex flex-wrap items-center gap-2">
      {progress === undefined
        ? <Button type="button" disabled={!sample.trim()} onClick={run}>{t('estimate')}</Button>
        : <><progress aria-label={t('estimate')} value={progress} max={1} />
          <Button type="button" onClick={reset}>{t('cancel')}</Button></>}
      <Button type="button" variant="outline" onClick={() => { reset(); setSample(''); }}>{t('clear')}</Button>
    </div>
    <p role="status" className="text-sm">{result && (result === 'failed' ? t('failed') :
      'error' in result ? t(result.error, { line: result.line ?? 0 }) :
      t('result', { affected: result.affected, total: result.total }))}</p>
  </details>;
}
