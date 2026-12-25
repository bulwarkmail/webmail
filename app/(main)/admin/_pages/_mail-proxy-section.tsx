'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { SettingsSection } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useAdminFeedback } from '@/components/admin/feedback';
import { MailServerEditor, ResultRow } from '@/components/mail-proxy/mail-server-editor';
import { UseProxy } from '@/components/mail-proxy/use-proxy';
import { Notice } from '../../setup/_wizard-ui';
import { callMailProxyRoute, errorText, loadMailProxy, missingText, problemText } from '@/components/mail-proxy/api';
import type { CheckedServer, MailProxyOverview, SavedMailServer } from '@/lib/mail-proxy/types';

const ROUTE = '/api/admin/mail-proxy';

/**
 * The mail servers of the proxy next to Bulwark, for deployments whose mail
 * server speaks IMAP. Not there at all without a proxy.
 */
export function MailProxySection({ onServerChanged }: { /** The sign-in server above was changed here. */ onServerChanged: () => void }) {
  const t = useTranslations('mail_proxy');
  const tSetup = useTranslations('setup');
  const tCommon = useTranslations('common');
  const setMessage = useAdminFeedback();
  const [overview, setOverview] = useState<MailProxyOverview | null>(null);
  /** The server being changed, `new` for another one. */
  const [editing, setEditing] = useState<SavedMailServer | 'new' | null>(null);
  const [removing, setRemoving] = useState<SavedMailServer | null>(null);
  const [checked, setChecked] = useState<CheckedServer[] | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setOverview(await loadMailProxy(ROUTE).catch(() => null));
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (!overview || (!overview.connected && overview.reason === 'not_set_up')) return null;

  async function run(work: () => Promise<void>) {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      setMessage({ type: 'error', text: errorText(t, err) });
    } finally {
      setBusy(false);
    }
  }
  const check = () => run(async () => {
    setChecked((await callMailProxyRoute<{ servers: CheckedServer[] }>(ROUTE, { action: 'check' })).servers);
  });
  const remove = (server: SavedMailServer) => run(async () => {
    await callMailProxyRoute(ROUTE, { action: 'remove', id: server.id });
    setChecked(null);
    await load();
  });

  if (!overview.connected) {
    return (
      <SettingsSection id="mail-proxy" title={t('section')}>
        <p role="alert" className="py-3 text-sm text-destructive">{t(missingText(overview.reason))}</p>
        <Button type="button" size="sm" variant="outline" onClick={() => void load()}>{t('check_again')}</Button>
      </SettingsSection>
    );
  }

  const { servers, editable } = overview;
  if (editing) {
    return (
      <SettingsSection id="mail-proxy" title={t('section')}>
        <div className="max-w-xl py-3">
          <MailServerEditor
            route={ROUTE}
            initial={editing === 'new' ? undefined : editing}
            others={servers.filter((s) => editing === 'new' || s.id !== editing.id)}
            onCancel={() => setEditing(null)}
            onSaved={async () => {
              setChecked(null);
              await load();
              setEditing(null);
              setMessage({ type: 'success', text: t('saved') });
            }}
          />
        </div>
      </SettingsSection>
    );
  }
  return (
    <SettingsSection id="mail-proxy" title={t('section')}>
      {overview.problem && <Notice tone="warning" title={t('settings_problem')} />}
      {!editable && <p className="py-3 text-sm text-muted-foreground">{t('from_file', { path: overview.path ?? '' })}</p>}
      {servers.length > 0 && (
        <ul className="divide-y divide-border border-b border-border">
          {servers.map((server) => {
            const services = checked?.find((c) => c.id === server.id)?.services;
            return (
              <li key={server.id} className="py-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-medium">{server.imap.host}</p>
                    <p className="mt-0.5 break-words text-xs text-muted-foreground">{server.domains.length ? server.domains.join(', ') : t('everyone')}</p>
                  </div>
                  {editable && (
                    <div className="flex gap-2">
                      <Button type="button" size="sm" variant="outline" onClick={() => setEditing(server)} aria-label={t('change_service', { service: server.imap.host })}>
                        {t('change')}
                      </Button>
                      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setRemoving(server)}>
                        {tSetup('remove')}
                      </Button>
                    </div>
                  )}
                </div>
                {services && (
                  <ul className="mt-2">
                    {services.map((s) => (
                      <ResultRow key={s.service} service={s.service} state={s.reachable ? 'ok' : 'failed'}>
                        {s.reachable ? t('reachable') : problemText(t, s.code, s.params)}
                      </ResultRow>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {servers.length > 0 && overview.inUse === false && (
        <div className="max-w-xl space-y-3 pt-3">
          <Notice tone="warning" title={t('not_in_use')} />
          <UseProxy
            route={ROUTE}
            label={t('use')}
            start
            replaces={overview.signIn}
            onSaved={() => {
              setMessage({ type: 'success', text: t('saved') });
              onServerChanged();
              void load();
            }}
          />
        </div>
      )}
      <div className="flex flex-wrap gap-2 py-3">
        {editable && <Button type="button" size="sm" variant={servers.length > 0 ? 'outline' : 'default'} onClick={() => setEditing('new')}>{t('add')}</Button>}
        {servers.length > 0 && (
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void check()}>
            {busy ? tSetup('server.testing') : t('check')}
          </Button>
        )}
      </div>
      <ConfirmDialog
        isOpen={removing !== null}
        onClose={() => setRemoving(null)}
        onConfirm={() => { if (removing) void remove(removing); }}
        title={t('remove_title', { host: removing?.imap.host ?? '' })}
        message={t('remove_body', { count: removing?.accounts ?? 0 })}
        confirmText={tSetup('remove')}
        cancelText={tCommon('cancel')}
        variant="destructive"
      />
    </SettingsSection>
  );
}
