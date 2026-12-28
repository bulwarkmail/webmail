'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { SettingsSection } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { useAskInPlace } from '@/components/ui/ask-in-place';
import { apiFetch } from '@/lib/browser-navigation';
import type { SessionView } from '@/lib/admin/session-inventory';

interface Page {
  enabled: boolean;
  sessions: SessionView[];
  total: number;
}

export function AdminSessions({ canRevoke = true }: { canRevoke?: boolean } = {}) {
  const t = useTranslations();
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<Page>();
  const [selection, setSelection] = useState<string[]>([]);
  const ask = useAskInPlace();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [ended, setEnded] = useState<SessionView[]>([]);

  useEffect(() => {
    let stale = false;
    apiFetch(`/api/admin/sessions?offset=${offset}`).then(async response => {
      if (!response.ok) throw new Error();
      const data: Page = await response.json();
      if (stale) return;
      if (data.enabled && offset && offset >= data.total) setOffset(0);
      else setPage(data);
    }).catch(() => { if (!stale) setFailed(true); });
    return () => { stale = true; };
  }, [offset, revision]);

  function refresh(start: number) {
    setFailed(false);
    setPage(undefined);
    setSelection([]);
    setOffset(start);
    setRevision(n => n + 1);
  }

  async function revoke() {
    const ok = await ask.confirm({
      at: 'actions',
      title: t('admin.shell.sign_out') + ' (' + selection.length + ')',
      message: t('admin.sessions.scope') + ' ' + page?.sessions.filter(row => selection.includes(row.id)).map(label).join(', '),
      confirmText: t('sidebar.sign_out'),
      variant: 'destructive',
    });
    if (!ok) return;
    setBusy(true);
    setFailed(false);
    setEnded([]);
    try {
      const response = await apiFetch('/api/admin/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: selection }),
      });
      if (!response.ok) throw new Error();
      const { revoked }: { revoked: string[] } = await response.json();
      setEnded(page?.sessions.filter(row => revoked.includes(row.id)) ?? []);
      refresh(offset);
      if (revoked.length !== selection.length) setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  if (page && !page.enabled) return null;
  const label = (row: SessionView) => [
    row.name, row.delegated && t('admin.sessions.delegated'), row.via === 'password' ? t('admin.shell.state_password') :
      row.via === 'group' ? t('sharing.group') : row.via === 'account_list' ? t('settings.account.title') :
        row.via === 'superuser' ? 'Stalwart' : t('common.unknown'),
    row.client, new Date(row.started * 1000).toLocaleString(), '#' + row.id.slice(0, 8),
  ].filter(Boolean).join(' / ');

  return (
    <SettingsSection id="admin-sessions" title={t('admin.sessions.title')} description={t('admin.sessions.scope')}>
      {failed && <p role="alert" className="text-sm text-destructive">{t('admin.sessions.retry')}</p>}
      <div role="status" className="text-sm">
        {!page && !failed && t('common.loading')}
        {ended.length > 0 && <p>{t('admin.sessions.ended')} {ended.map(label).join(', ')}</p>}
      </div>
      {page?.sessions.map(row => (
        <label key={row.id} className="flex items-start gap-3 border-b py-3 text-sm [overflow-wrap:anywhere]">
          {canRevoke && <input type="checkbox" className="mt-1" checked={selection.includes(row.id)} disabled={busy || ask.askingAt !== null || row.current || row.protected}
            onChange={event => setSelection(event.target.checked ? [...selection, row.id] : selection.filter(id => id !== row.id))} />}
          <span>
            {label(row)} {row.current && <strong>({t('admin.sessions.current')})</strong>}
            <span className="block text-muted-foreground">
              {t('admin.sessions.active')} {new Date(row.active * 1000).toLocaleString()}
              {' / '}{t('smime.expires')} {new Date(row.expires * 1000).toLocaleString()}
            </span>
          </span>
        </label>
      ))}
      {ask.place('actions', <div className="flex flex-wrap gap-2 pt-3">
        {canRevoke && <Button size="sm" disabled={busy || !selection.length} onClick={() => void revoke()}>
          {t('admin.shell.sign_out')} ({selection.length})
        </Button>}
        <Button size="sm" variant="outline" disabled={busy} onClick={() => refresh(offset)}>{t('common.refresh')}</Button>
        {offset > 0 && <Button size="sm" variant="outline" disabled={busy} onClick={() => refresh(offset - 50)}>{t('calendar.nav_prev')}</Button>}
        {page && offset + 50 < page.total && <Button size="sm" variant="outline" disabled={busy} onClick={() => refresh(offset + 50)}>{t('calendar.nav_next')}</Button>}
      </div>)}
      {ask.fallback}
    </SettingsSection>
  );
}
