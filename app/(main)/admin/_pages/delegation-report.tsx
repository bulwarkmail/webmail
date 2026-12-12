'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/browser-navigation';
import { saveBlobAs } from '@/lib/download-guard';
import { labels } from './delegated-permissions';
import type { Permission } from '@/lib/admin/permissions';

interface Report {
  generated: number;
  total: number;
  rows: Array<{
    principal: string; issuer: string; kind: string; role: string;
    permissions: Permission[]; schedule?: string | null; expires: number | null; expired: boolean;
  }>;
}

const endpoint = '/api/admin/v1/reports/delegation';

export function DelegationReport({ canExport }: { canExport: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="rounded-md border border-border p-3 text-sm" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">Delegated access report</summary>
      {open && <ReportBody canExport={canExport} />}
    </details>
  );
}

function ReportBody({ canExport }: { canExport: boolean }) {
  const [state, setState] = useState('all');
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    let stale = false;
    setReport(undefined);
    setError('');
    apiFetch(endpoint + '?state=' + state + '&page=' + page).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!stale) setReport(data);
    }).catch(() => { if (!stale) setError('Could not load the report. Refresh to try again.'); });
    return () => { stale = true; };
  }, [page, state, reload]);

  async function download(format: 'csv' | 'json') {
    setExporting(true);
    setError('');
    try {
      const result = await apiFetch(endpoint + '?state=' + state + '&format=' + format);
      if (!result.ok) throw new Error();
      saveBlobAs(await result.blob(), 'delegated-access.' + format, { kind: 'export', share: false });
    } catch { setError('Could not export the report.'); }
    finally { setExporting(false); }
  }

  return (
    <div className="mt-3 space-y-3">
      <p className="text-muted-foreground">Configured assignments across this installation, including permissions for disabled features. This excludes full administrators and does not expand group membership or prove sign-in access.</p>
      <div className="flex flex-wrap items-center gap-2">
        <label>Assignments <select disabled={exporting} className="rounded border border-input bg-background p-2" value={state}
          onChange={event => { setPage(1); setState(event.target.value); }}>
          <option value="all">All</option><option value="current">Unexpired</option>
          <option value="temporary">Unexpired with a deadline</option><option value="expired">Expired</option>
        </select></label>
        <Button type="button" variant="outline" size="sm" onClick={() => setReload(n => n + 1)}>Refresh</Button>
        {canExport && ['csv', 'json'].map(format => (
          <Button type="button" variant="outline" size="sm" key={format} disabled={!report || exporting}
            onClick={() => download(format === 'csv' ? 'csv' : 'json')}>Export {format.toUpperCase()}</Button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      {!report && !error && <p role="status">Loading report…</p>}
      {report && <>
        <p role="status">{report.total} assignments · {new Date(report.generated * 1000).toLocaleString()}</p>
        {!report.rows.length && <p>No matching assignments on this page.</p>}
        <ul className="divide-y">
          {report.rows.map((row, i) => <li key={i} className="space-y-1 break-words py-2">
            <strong>{row.principal}</strong> · {row.kind === 'idp' ? 'Provider group' : 'Account'} · {row.issuer}
            <p>{row.role} · {row.permissions.map(p => labels[p] ?? p).join(', ')}</p>
            {row.schedule && <p>{row.schedule}</p>}
            <p>{row.expires ? (row.expired ? 'Expired ' : 'Expires ') + new Date(row.expires * 1000).toLocaleString() : 'No deadline'}</p>
          </li>)}
        </ul>
        {(page > 1 || report.total > 50) && <div className="flex items-center justify-between">
          <Button type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <span>Page {page}</span>
          <Button type="button" disabled={page * 50 >= report.total} onClick={() => setPage(page + 1)}>Next</Button>
        </div>}
      </>}
    </div>
  );
}
