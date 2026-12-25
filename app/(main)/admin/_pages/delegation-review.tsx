'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { apiFetch } from '@/lib/browser-navigation';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { inputClass } from '@/components/admin/config-items';
import type { DelegationReview } from '@/lib/admin/delegation';
import { roleName, type AccessPolicy } from '@/lib/admin/permissions';
import { permissionName, roleTitle } from './delegated-permissions';
import { useScheduleText } from './access-hours';

const endpoint = '/api/admin/v1/access-reviews';
type Batch = { version: string; reason: string; decisions: { id: string; decision: string }[] };

export function DelegationReviewPanel({ policy, version, history, readOnly, refresh }: {
  policy: AccessPolicy; version: string | null; history: DelegationReview[]; readOnly: boolean; refresh: () => void;
}) {
  const t = useTranslations('admin.delegation');
  const tCalendar = useTranslations('calendar');
  const schedule = useScheduleText();
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<{ batch: Batch; id: string; decisions: DelegationReview['decisions'] }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const selected = Object.entries(choices).filter(([, value]) => value).map(([id, decision]) => ({ id, decision }));
  const role = (id: string) => roleTitle(t, id, roleName(policy, id));
  const filtered = policy.assignments.filter(a => [a.principal, a.issuer, role(a.role)].join(' ').toLowerCase().includes(query.trim().toLowerCase()));

  async function submit(batch: Batch, confirm?: string) {
    setBusy(true);
    setError('');
    setPreview(undefined);
    try {
      const response = await apiFetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...batch, confirm }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || t('review_save_failed'));
      if (result.saved) refresh();
      else setPreview({ batch, id: result.id, decisions: result.decisions });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('review_save_failed'));
    } finally { setBusy(false); }
  }

  return (
    <details className="rounded-md border border-border p-3 text-sm">
      <summary className="cursor-pointer font-medium">{t('review_title')}</summary>
      <p className="my-2 text-muted-foreground">{t('review_intro')}</p>
      {error && <p role="alert">{error} <Button type="button" onClick={refresh}>{t('reload')}</Button></p>}
      {version && policy.assignments.length > 0 && <fieldset className="min-w-0 space-y-3" disabled={busy || readOnly}>
        <label className="block">{t('review_find')}<input className={inputClass} type="search" value={query}
          onChange={event => { setQuery(event.target.value); setPage(0); }} /></label>
        {!filtered.length && <p>{t('review_no_match')}</p>}
        {filtered.slice(page * 20, page * 20 + 20).map(a => (
          <label key={a.id} className="flex flex-wrap items-center justify-between gap-2 break-all">
            <span>{a.principal} · {t('kind', { kind: a.kind })} · {a.issuer} · {role(a.role)}
              {a.window && ' / ' + schedule(a.window)}
              {a.expires && ' · ' + new Date(a.expires * 1000).toLocaleString()}</span>
            <select className={inputClass} value={Object.hasOwn(choices, a.id) ? choices[a.id] : ''}
              onChange={event => setChoices({ ...choices, [a.id]: event.target.value })}>
              <option value="">{t('review_skip')}</option><option value="retain">{t('review_retain')}</option><option value="revoke">{t('review_revoke')}</option>
            </select>
          </label>
        ))}
        {filtered.length > 20 && <div className="flex justify-between">
          <Button type="button" disabled={!page} onClick={() => setPage(page - 1)}>{tCalendar('nav_prev')}</Button>
          <Button type="button" disabled={(page + 1) * 20 >= filtered.length} onClick={() => setPage(page + 1)}>{tCalendar('nav_next')}</Button>
        </div>}
        <label className="block">{t('review_reason')}
          <textarea maxLength={500} className={inputClass} value={reason} onChange={event => setReason(event.target.value)} />
        </label>
        <Button type="button" disabled={!selected.length || selected.length > 50 || !reason.trim()}
          onClick={() => submit({ version, reason, decisions: selected })}>{t('review_preview', { count: selected.length })}</Button>
      </fieldset>}
      <h4 className="mt-4 font-medium">{t('review_history')}</h4>
      {!history.length && <p>{t('review_history_empty')}</p>}
      {history.map(review => (
        <details key={review.id} className="mt-2 break-words">
          <summary className="cursor-pointer">{new Date(review.reviewedAt * 1000).toLocaleString()} · {review.reviewer.name ?? review.reviewer.via} · {t('review_decisions', { count: review.decisions.length })}</summary>
          <p>{review.reason}</p>
          <ul>{review.decisions.map(d => <li key={d.assignment.id}>
            {t('review_decision', { decision: d.decision })} · {d.assignment.principal}{d.assignment.window && ' / ' + schedule(d.assignment.window)} · {d.assignment.issuer} · {roleTitle(t, d.assignment.role, d.roleName)} · {d.permissions.map(p => permissionName(t, p)).join(', ')}
          </li>)}</ul>
        </details>
      ))}
      <ConfirmDialog isOpen={!!preview} title={t('review_confirm_title')} confirmText={t('review_confirm')}
        message={t('review_confirm_message')}
        variant={preview?.decisions.some(d => d.decision === 'revoke') ? 'destructive' : 'default'}
        details={preview && <div className="max-h-60 overflow-y-auto break-words text-sm" tabIndex={0}>
          <p>{preview.batch.reason}</p>
          <ul className="divide-y">{preview.decisions.map(d => <li key={d.assignment.id} className="py-2">
            <strong>{d.decision === 'revoke' ? t('review_revoke') : t('review_retain')}</strong> · {d.assignment.principal}{d.assignment.window && ' / ' + schedule(d.assignment.window)} · {t('review_kind', { kind: d.assignment.kind })} · {d.assignment.issuer}
            <p>{roleTitle(t, d.assignment.role, d.roleName)} · {d.permissions.map(p => permissionName(t, p)).join(', ')}</p>
          </li>)}</ul>
        </div>}
        onClose={() => setPreview(undefined)} onConfirm={() => { if (preview) void submit(preview.batch, preview.id); }} />
    </details>
  );
}
