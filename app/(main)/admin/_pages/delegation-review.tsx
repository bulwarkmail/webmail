'use client';

import { describeWindow } from '@/lib/admin/access-window';

import { useState } from 'react';
import { apiFetch } from '@/lib/browser-navigation';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { inputClass } from '@/components/admin/config-items';
import type { DelegationReview } from '@/lib/admin/delegation';
import { roleName, type AccessPolicy } from '@/lib/admin/permissions';
import { labels } from './delegated-permissions';

const endpoint = '/api/admin/v1/access-reviews';
type Batch = { version: string; reason: string; decisions: { id: string; decision: string }[] };

export function DelegationReviewPanel({ policy, version, history, readOnly, refresh }: {
  policy: AccessPolicy; version: string | null; history: DelegationReview[]; readOnly: boolean; refresh: () => void;
}) {
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<{ batch: Batch; id: string; decisions: DelegationReview['decisions'] }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const selected = Object.entries(choices).filter(([, value]) => value).map(([id, decision]) => ({ id, decision }));
  const role = (id: string) => roleName(policy, id);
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
      if (!response.ok) throw new Error(result.error || 'Could not save this review.');
      if (result.saved) refresh();
      else setPreview({ batch, id: result.id, decisions: result.decisions });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save this review.');
    } finally { setBusy(false); }
  }

  return (
    <details className="rounded-md border border-border p-3 text-sm">
      <summary className="cursor-pointer font-medium">Review delegated access</summary>
      <p className="my-2 text-muted-foreground">Review up to 50 assignments at once. Retaining access keeps its current expiry. Revoking removes only the selected grant. Saving ends all delegated dashboard sessions.</p>
      {error && <p role="alert">{error} <Button type="button" onClick={refresh}>Reload</Button></p>}
      {version && policy.assignments.length > 0 && <fieldset className="min-w-0 space-y-3" disabled={busy || readOnly}>
        <label className="block">Find assignments<input className={inputClass} type="search" value={query}
          onChange={event => { setQuery(event.target.value); setPage(0); }} /></label>
        {!filtered.length && <p>No assignments match.</p>}
        {filtered.slice(page * 20, page * 20 + 20).map(a => (
          <label key={a.id} className="flex flex-wrap items-center justify-between gap-2 break-all">
            <span>{a.principal} · {a.kind === 'idp' ? 'Provider group' : 'Account'} · {a.issuer} · {role(a.role)}
              {a.window && ' / ' + describeWindow(a.window)}
              {a.expires && ' · ' + new Date(a.expires * 1000).toLocaleString()}</span>
            <select className={inputClass} value={Object.hasOwn(choices, a.id) ? choices[a.id] : ''}
              onChange={event => setChoices({ ...choices, [a.id]: event.target.value })}>
              <option value="">Skip</option><option value="retain">Retain</option><option value="revoke">Revoke</option>
            </select>
          </label>
        ))}
        {filtered.length > 20 && <div className="flex justify-between">
          <Button type="button" disabled={!page} onClick={() => setPage(page - 1)}>Previous</Button>
          <Button type="button" disabled={(page + 1) * 20 >= filtered.length} onClick={() => setPage(page + 1)}>Next</Button>
        </div>}
        <label className="block">Reason for these decisions
          <textarea maxLength={500} className={inputClass} value={reason} onChange={event => setReason(event.target.value)} />
        </label>
        <Button type="button" disabled={!selected.length || selected.length > 50 || !reason.trim()}
          onClick={() => submit({ version, reason, decisions: selected })}>Preview decisions ({selected.length}/50)</Button>
      </fieldset>}
      <h4 className="mt-4 font-medium">Last 20 reviews</h4>
      {!history.length && <p>No decisions recorded.</p>}
      {history.map(review => (
        <details key={review.id} className="mt-2 break-words">
          <summary className="cursor-pointer">{new Date(review.reviewedAt * 1000).toLocaleString()} · {review.reviewer.name ?? review.reviewer.via} · {review.decisions.length} decisions</summary>
          <p>{review.reason}</p>
          <ul>{review.decisions.map(d => <li key={d.assignment.id}>
            {d.decision} · {d.assignment.principal}{d.assignment.window && ' / ' + describeWindow(d.assignment.window)} · {d.assignment.issuer} · {d.roleName} · {d.permissions.map(p => labels[p]).join(', ')}
          </li>)}</ul>
        </details>
      ))}
      <ConfirmDialog isOpen={!!preview} title="Apply access review?" confirmText="Apply decisions"
        message="Check each decision before applying it. All delegated sessions will end."
        variant={preview?.decisions.some(d => d.decision === 'revoke') ? 'destructive' : 'default'}
        details={preview && <div className="max-h-60 overflow-y-auto break-words text-sm" tabIndex={0}>
          <p>{preview.batch.reason}</p>
          <ul className="divide-y">{preview.decisions.map(d => <li key={d.assignment.id} className="py-2">
            <strong>{d.decision === 'revoke' ? 'Revoke' : 'Retain'}</strong> · {d.assignment.principal}{d.assignment.window && ' / ' + describeWindow(d.assignment.window)} · {d.assignment.kind} · {d.assignment.issuer}
            <p>{d.roleName} · {d.permissions.map(p => labels[p]).join(', ')}</p>
          </li>)}</ul>
        </div>}
        onClose={() => setPreview(undefined)} onConfirm={() => { if (preview) void submit(preview.batch, preview.id); }} />
    </details>
  );
}
