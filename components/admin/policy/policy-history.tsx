'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { apiFetch } from '@/lib/browser-navigation';
import { summarizePolicyChange } from '@/lib/admin/policy-diff';
import type { SettingsPolicy } from '@/lib/admin/types';

const endpoint = '/api/admin/v1/policy/history';
interface Version { version: string; captured: string }

export function PolicyHistory({ current, dirty, onRestore }: {
  current: SettingsPolicy; dirty: boolean; onRestore: (policy: SettingsPolicy) => void;
}) {
  const [versions, setVersions] = useState<Version[]>();
  const [value, setValue] = useState('');
  const [selected, setSelected] = useState<SettingsPolicy>();
  const [confirm, setConfirm] = useState(false);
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

  if (error) return <p role="alert">Could not load policy history. <Button type="button" variant="outline" onClick={() => setRevision(n => n + 1)}>Reload</Button></p>;
  if (!versions) return null;
  const summary = selected && summarizePolicyChange(current, selected);
  const changes = summary && Object.entries(summary).flatMap(([key, area]) => {
    if (typeof area === 'boolean') return [];
    const items = Array.isArray(area) ? area : [...area.added, ...area.changed, ...area.removed];
    return items.map(item => key + '.' + item);
  });

  return (
    <div className="space-y-2 pb-4 text-sm">
      <h3 className="font-medium">Policy history</h3>
      {!versions.length ? <p>The next dashboard save will keep a copy of the current policy.</p> : (
        <label className="block">Copy captured before save
          <select className="block max-w-full rounded-md border bg-background p-2" value={value}
            onChange={event => { setSelected(undefined); setValue(event.target.value); }}>
            <option value="">Choose a version</option>
            {versions.map(row => <option key={row.version} value={row.version}>
              {new Date(row.captured).toLocaleString()} / {row.version.slice(0, 10)}
            </option>)}
          </select>
        </label>
      )}
      <p role="status" className="break-words">{value && !selected ? 'Loading…' : summary?.unchanged ? 'Matches the saved policy.' : changes?.join(', ')}</p>
      {selected && !summary?.unchanged && (
        <Button type="button" variant="outline" size="sm" onClick={() => setConfirm(true)}>Preview as draft</Button>
      )}
      <ConfirmDialog isOpen={confirm} title="Load the entire policy into the editor?"
        message={(dirty ? 'This replaces your unsaved changes. ' : '') + 'Review all sections, including organisation settings and scopes. Save to apply the policy or discard to keep the current version.'}
        onClose={() => setConfirm(false)} onConfirm={() => { setConfirm(false); if (selected) onRestore(selected); }}
        confirmText="Load draft" />
    </div>
  );
}
