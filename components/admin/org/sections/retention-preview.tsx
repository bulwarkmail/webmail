'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { inputClass } from '@/components/admin/config-items';
import { apiFetch } from '@/lib/browser-navigation';
import { actions, parseRetentionRules, scopes, type previewRetention, type RetentionRule } from '@/lib/admin/retention-preview';

const endpoint = '/api/admin/v1/retention';
const ACTION_KEYS = { retain: 'preview_retain', indefinite: 'preview_indefinite', exclude: 'preview_exclude',
  review: 'preview_review', archive: 'preview_archive', delete: 'preview_delete' };
/** An action with its days, for the rule list. Indefinite and exclude have none. */
const ACTION_DAYS_KEYS: Partial<Record<RetentionRule['action'], string>> = { retain: 'preview_retain_days',
  review: 'preview_review_days', archive: 'preview_archive_days', delete: 'preview_delete_days' };
const RESULT_KEYS = { retain: 'preview_result_retain', indefinite: 'preview_result_indefinite',
  exclude: 'preview_result_exclude', review: 'preview_result_review', archive: 'preview_result_archive',
  delete: 'preview_result_delete', held: 'preview_result_held', unverified: 'preview_result_unverified',
  none: 'preview_result_none' };
const SCOPE_KEYS: Record<RetentionRule['scope'], string> = { organization: 'preview_scope_organization',
  server: 'preview_scope_server', domain: 'preview_scope_domain', group: 'preview_scope_group', user: 'preview_scope_user',
  mailbox: 'preview_scope_mailbox', folder: 'preview_scope_folder', classification: 'preview_scope_classification' };
const MATCH_KEYS: Record<Exclude<RetentionRule['scope'], 'organization'>, string> = { server: 'preview_match_server',
  domain: 'preview_match_domain', group: 'preview_match_group', user: 'preview_match_user',
  mailbox: 'preview_match_mailbox', folder: 'preview_match_folder', classification: 'preview_match_classification' };
interface Draft {
  rules: RetentionRule[];
  version: string | null;
  readOnly: boolean;
}

export function RetentionPreview() {
  const t = useTranslations('admin.org.retention');
  const tCommon = useTranslations('common');
  const [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<RetentionRule['action']>('retain');
  const [scope, setScope] = useState<RetentionRule['scope']>('organization');
  const [result, setResult] = useState<ReturnType<typeof previewRetention>>();
  const [dirty, setDirty] = useState(false);
  const unlimited = action === 'indefinite' || action === 'exclude';
  const loadFailed = t('preview_load_failed');
  useEffect(() => {
    let stale = false;
    apiFetch(endpoint).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!stale) {
        setDraft(data.enabled ? data : undefined);
        setError('');
        setDirty(false);
        setResult(undefined);
      }
    }).catch(() => { if (!stale) setError(loadFailed); });
    return () => { stale = true; };
  }, [revision, loadFailed]);

  async function submit(method: 'PUT' | 'POST', payload: object) {
    setBusy(true);
    setError('');
    setResult(undefined);
    try {
      const response = await apiFetch(endpoint, { method, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      if (method === 'POST') setResult(data.results[0]);
      else {
        setDraft(previous => previous && { ...previous, version: data.version, rules: data.rules });
        setDirty(false);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('preview_failed'));
    } finally { setBusy(false); }
  }

  const alert = error && <p role="alert">{error} <Button type="button" onClick={() => setRevision(n => n + 1)}>{t('preview_reload')}</Button></p>;
  if (!draft) return alert || null;
  const { rules } = draft;
  const update = (next: RetentionRule[]) => {
    setDraft({ ...draft, rules: next });
    setDirty(true);
    setResult(undefined);
    setError('');
  };
  const actionText = (rule: RetentionRule) => {
    const withDays = ACTION_DAYS_KEYS[rule.action];
    return withDays && rule.days > 0 ? t(withDays, { count: rule.days }) : t(ACTION_KEYS[rule.action]);
  };
  return (
    <details className="space-y-3 rounded-md border border-border p-3 text-sm">
      <summary className="cursor-pointer font-semibold">{t('preview_title')}</summary>
      <p>{t('preview_description')}</p>
      {alert}
      <fieldset disabled={busy || draft.readOnly} className="min-w-0 space-y-3">
        {!rules.length && <p>{t('preview_empty')}</p>}
        <ol className="divide-y">
          {rules.map((r, i) => <li key={r.name} className="flex flex-wrap items-center gap-2 py-2">
            <span className="min-w-0 flex-1 break-words">{r.name} · {t(SCOPE_KEYS[r.scope])} {r.target} · {actionText(r)}</span>
            {i > 0 && <Button type="button" size="sm" variant="outline" aria-label={t('preview_move_up_named', { name: r.name })} onClick={() => {
              const next = [...rules];
              [next[i - 1], next[i]] = [next[i], next[i - 1]];
              update(next);
            }}>{t('preview_move_up')}</Button>}
            <Button type="button" size="sm" variant="outline" aria-label={t('preview_remove_named', { name: r.name })} onClick={() => update(rules.filter(x => x !== r))}>{t('preview_remove')}</Button>
          </li>)}
        </ol>
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={event => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          const next = parseRetentionRules([...rules, { name: fields.get('name'), scope, target: fields.get('target') ?? '',
            action, days: Number(fields.get('days')) }]);
          if (!next) { setError(t('preview_invalid')); return; }
          update(next);
          event.currentTarget.reset();
          setAction('retain');
          setScope('organization');
        }}>
          <label>{t('preview_rule_name')}<input required maxLength={256} name="name" className={inputClass} /></label>
          <label>{t('preview_scope')}<select className={inputClass} value={scope} onChange={event => setScope(event.target.value as typeof scope)}>
            {scopes.map(value => <option key={value} value={value}>{t(SCOPE_KEYS[value])}</option>)}
          </select></label>
          {scope !== 'organization' && <label>{t(MATCH_KEYS[scope])}<input name="target" required maxLength={256} className={inputClass} /></label>}
          <label>{t('preview_action')}<select className={inputClass} value={action} onChange={event => setAction(event.target.value as typeof action)}>
            {actions.map(value => <option key={value} value={value}>{t(ACTION_KEYS[value])}</option>)}
          </select></label>
          {!unlimited && <label>{t('preview_days')}<input required type="number" min="1" max="365000" name="days" className={inputClass} /></label>}
          <Button type="submit" variant="outline" disabled={rules.length >= 100}>{t('preview_add')}</Button>
        </form>
        <Button type="button" disabled={!dirty} onClick={() => submit('PUT', { version: draft.version, rules })}>{t('preview_save')}</Button>
      </fieldset>
      {rules.length > 0 && <form onChange={() => setResult(undefined)} onSubmit={event => {
        event.preventDefault();
        const fields = Object.fromEntries(new FormData(event.currentTarget));
        void submit('POST', { rules, samples: [{ ...fields, ageDays: Number(fields.ageDays),
          groups: String(fields.groups).split(',').map(g => g.trim()).filter(Boolean) }] });
      }}>
        <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2">
          <legend className="mb-2 font-medium">{t('preview_sample')}</legend>
          <label>{t('preview_user')}<input type="email" name="user" required maxLength={256} className={inputClass} /></label>
          <label>{t('preview_age')}<input type="number" min="0" max="365000" required name="ageDays" className={inputClass} /></label>
          {(['server', 'mailbox', 'folder', 'classification', 'groups'] as const).map(key =>
            <label key={key}>{key === 'groups' ? t('preview_groups') : t(SCOPE_KEYS[key])}<input name={key} maxLength={256} className={inputClass} /></label>)}
          <label>{t('preview_hold')}<select name="hold" className={inputClass}>
            <option value="unknown">{tCommon('unknown')}</option><option value="active">{t('preview_hold_active')}</option><option value="clear">{t('preview_hold_clear')}</option>
          </select></label>
          <Button type="submit">{t('preview_run')}</Button>
        </fieldset>
      </form>}
      {busy && <p role="status">{t('preview_working')}</p>}
      {result && <div role="status" className="break-words">
        <strong>{t(RESULT_KEYS[result.outcome])}</strong>
        {result.rule && <p>{t('preview_rule', { rule: result.rule })}</p>}
        {result.conflict && <p>{t('preview_conflicts', { rules: result.applicable.join(', ') })}</p>}
      </div>}
    </details>
  );
}
