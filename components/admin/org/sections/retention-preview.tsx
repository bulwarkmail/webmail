'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { inputClass } from '@/components/admin/config-items';
import { apiFetch } from '@/lib/browser-navigation';
import { actions, parseRetentionRules, scopes, type previewRetention, type RetentionRule } from '@/lib/admin/retention-preview';

const endpoint = '/api/admin/v1/retention';
const names = { retain: 'Retain until', indefinite: 'Retain indefinitely', exclude: 'Exclude from processing',
  review: 'Disposition review after', archive: 'Archive after', delete: 'Delete after' };
const results = { retain: 'Keep until the retention period ends', indefinite: 'Keep indefinitely',
  exclude: 'Exclude from processing', review: 'Request disposition review', archive: 'Archive candidate',
  delete: 'Deletion candidate', held: 'Preserve under the supplied hold', unverified: 'Hold status unknown. Do not process.',
  none: 'No action due' };
interface Draft {
  rules: RetentionRule[];
  version: string | null;
  readOnly: boolean;
}

export function RetentionPreview() {
  const [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<RetentionRule['action']>('retain');
  const [scope, setScope] = useState<RetentionRule['scope']>('organization');
  const [result, setResult] = useState<ReturnType<typeof previewRetention>>();
  const [dirty, setDirty] = useState(false);
  const unlimited = action === 'indefinite' || action === 'exclude';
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
    }).catch(() => { if (!stale) setError('Could not load retention preview.'); });
    return () => { stale = true; };
  }, [revision]);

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
      setError(cause instanceof Error ? cause.message : 'Retention preview failed.');
    } finally { setBusy(false); }
  }

  const alert = error && <p role="alert">{error} <Button type="button" onClick={() => setRevision(n => n + 1)}>Reload saved draft</Button></p>;
  if (!draft) return alert || null;
  const { rules } = draft;
  const update = (next: RetentionRule[]) => {
    setDraft({ ...draft, rules: next });
    setDirty(true);
    setResult(undefined);
    setError('');
  };
  return (
    <details className="space-y-3 rounded-md border border-border p-3 text-sm">
      <summary className="cursor-pointer font-semibold">Retention preview</summary>
      <p>These installation-wide drafts save separately. Bulwark evaluates supplied metadata only. It cannot verify legal holds, preserve items, archive or delete mail. When both apply, archive takes precedence over deletion.</p>
      {alert}
      <fieldset disabled={busy || draft.readOnly} className="min-w-0 space-y-3">
        {!rules.length && <p>Add a rule to preview an item.</p>}
        <ol className="divide-y">
          {rules.map((r, i) => <li key={r.name} className="flex flex-wrap items-center gap-2 py-2">
            <span className="min-w-0 flex-1 break-words">{r.name} · {r.scope} {r.target} · {names[r.action]} {r.days > 0 && r.days + ' days'}</span>
            {i > 0 && <Button type="button" size="sm" variant="outline" aria-label={'Move up ' + r.name} onClick={() => {
              const next = [...rules];
              [next[i - 1], next[i]] = [next[i], next[i - 1]];
              update(next);
            }}>Move up</Button>}
            <Button type="button" size="sm" variant="outline" aria-label={'Remove ' + r.name} onClick={() => update(rules.filter(x => x !== r))}>Remove</Button>
          </li>)}
        </ol>
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={event => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          const next = parseRetentionRules([...rules, { name: fields.get('name'), scope, target: fields.get('target') ?? '',
            action, days: Number(fields.get('days')) }]);
          if (!next) { setError('Use a unique name, a valid target and a whole number of days.'); return; }
          update(next);
          event.currentTarget.reset();
          setAction('retain');
          setScope('organization');
        }}>
          <label>Rule name<input required maxLength={256} name="name" className={inputClass} /></label>
          <label>Scope<select className={inputClass} value={scope} onChange={event => setScope(event.target.value as typeof scope)}>
            {scopes.map(value => <option key={value}>{value}</option>)}
          </select></label>
          {scope !== 'organization' && <label>Match {scope}<input name="target" required maxLength={256} className={inputClass} /></label>}
          <label>Action<select className={inputClass} value={action} onChange={event => setAction(event.target.value as typeof action)}>
            {actions.map(value => <option key={value} value={value}>{names[value]}</option>)}
          </select></label>
          {!unlimited && <label>Days<input required type="number" min="1" max="365000" name="days" className={inputClass} /></label>}
          <Button type="submit" variant="outline" disabled={rules.length >= 100}>Add preview rule</Button>
        </form>
        <Button type="button" disabled={!dirty} onClick={() => submit('PUT', { version: draft.version, rules })}>Save preview rules</Button>
      </fieldset>
      {rules.length > 0 && <form onChange={() => setResult(undefined)} onSubmit={event => {
        event.preventDefault();
        const fields = Object.fromEntries(new FormData(event.currentTarget));
        void submit('POST', { rules, samples: [{ ...fields, ageDays: Number(fields.ageDays),
          groups: String(fields.groups).split(',').map(g => g.trim()).filter(Boolean) }] });
      }}>
        <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2">
          <legend className="mb-2 font-medium">Test a metadata sample</legend>
          <label>User email<input type="email" name="user" required maxLength={256} className={inputClass} /></label>
          <label>Age in days<input type="number" min="0" max="365000" required name="ageDays" className={inputClass} /></label>
          {['server', 'mailbox', 'folder', 'classification', 'groups'].map(key =>
            <label key={key}>{key === 'groups' ? 'Groups, comma separated' : key}<input name={key} maxLength={256} className={inputClass} /></label>)}
          <label>Assumed hold status<select name="hold" className={inputClass}>
            <option value="unknown">Unknown</option><option value="active">Held</option><option value="clear">No hold</option>
          </select></label>
          <Button type="submit">Run preview</Button>
        </fieldset>
      </form>}
      {busy && <p role="status">Working…</p>}
      {result && <div role="status" className="break-words">
        <strong>{results[result.outcome]}</strong>
        {result.rule && <p>Rule: {result.rule}</p>}
        {result.conflict && <p>Conflicting rules: {result.applicable.join(', ')}</p>}
      </div>}
    </details>
  );
}
