'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineQuestion } from '@/components/ui/ask-in-place';
import { apiFetch } from '@/lib/browser-navigation';
import { summarizePolicyChange } from '@/lib/admin/policy-diff';
import type { SettingsPolicy } from '@/lib/admin/types';

const endpoint = '/api/admin/v1/policy/history';
interface Version { version: string; captured: string }

export function PolicyHistory({ current, dirty, onRestore }: {
  current: SettingsPolicy; dirty: boolean; onRestore: (policy: SettingsPolicy) => void;
}) {
  const t = useTranslations('admin.policy_history');
  const [versions, setVersions] = useState<Version[]>();
  const [value, setValue] = useState('');
  const [selected, setSelected] = useState<SettingsPolicy>();
  const [confirm, setConfirm] = useState(false);
  const previewRef = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let stale = false;
    apiFetch(endpoint).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!stale) {
        setVersions(data.enabled ? data.versions : undefined);
        setValue('');
        setSelected(undefined);
        setError(false);
      }
    }).catch(() => { if (!stale) setError(true); });
    return () => { stale = true; };
  }, [current, revision]);

  useEffect(() => {
    if (!value) return;
    let stale = false;
    apiFetch(endpoint + '?version=' + encodeURIComponent(value)).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!data.policy) throw new Error();
      if (!stale) setSelected(data.policy);
    }).catch(() => { if (!stale) setError(true); });
    return () => { stale = true; };
  }, [value]);

  if (error) return <p role="alert">{t('load_failed')} <Button type="button" variant="outline" onClick={() => setRevision(n => n + 1)}>{t('reload')}</Button></p>;
  if (!versions) return null;
  const summary = selected && summarizePolicyChange(current, selected);
  const changes = summary && Object.entries(summary).flatMap(([key, area]) => {
    if (typeof area === 'boolean') return [];
    const items = Array.isArray(area) ? area : [...area.added, ...area.changed, ...area.removed];
    return items.map(item => key + '.' + item);
  });

  return (
    <div className="space-y-2 pb-4 text-sm">
      <h3 className="font-medium">{t('title')}</h3>
      {!versions.length ? <p>{t('empty')}</p> : (
        <label className="block">{t('version_label')}
          <select className="block max-w-full rounded-md border bg-background p-2" value={value}
            onChange={event => { setConfirm(false); setSelected(undefined); setValue(event.target.value); }}>
            <option value="">{t('choose')}</option>
            {versions.map(row => <option key={row.version} value={row.version}>
              {new Date(row.captured).toLocaleString()} / {row.version.slice(0, 10)}
            </option>)}
          </select>
        </label>
      )}
      <p role="status" className="break-words">{value && !selected ? t('loading') : summary?.unchanged ? t('unchanged') : changes?.join(', ')}</p>
      {/* Drawn here and not with useAskInPlace: the policy can be edited while it asks, and the text has to say what is lost then. */}
      {selected && !summary?.unchanged && (confirm ? (
        <InlineQuestion title={t('confirm_title')} message={t(dirty ? 'confirm_message_dirty' : 'confirm_message')}
          confirmText={t('confirm')} variant={dirty ? 'destructive' : 'default'}
          onAnswer={yes => {
            setConfirm(false);
            if (yes) onRestore(selected);
            requestAnimationFrame(() => previewRef.current?.focus());
          }} />
      ) : (
        <Button ref={previewRef} type="button" variant="outline" size="sm" onClick={() => setConfirm(true)}>{t('preview')}</Button>
      ))}
    </div>
  );
}
