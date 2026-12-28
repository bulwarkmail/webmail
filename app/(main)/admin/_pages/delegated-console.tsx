'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { DelegationReport } from './delegation-report';
import { delegablePermissions, permissionName } from './delegated-permissions';
import { AppMain } from '@/components/layout/app-landmarks';
import { useIsEmbedded } from '@/hooks/use-is-embedded';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/button';
import { AdminSessions } from './admin-sessions';
import { LogsPage } from './logs';

export function DelegatedConsole({ permissions, expires, serverTime, onLogout, onSignInAgain = () => window.location.reload() }: { permissions: string[]; expires?: number; serverTime?: number; onLogout: () => void; onSignInAgain?: () => void }) {
  const t = useTranslations();
  const tDelegation = useTranslations('admin.delegation');
  const isEmbedded = useIsEmbedded();
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!expires) return;
    const timeout = setTimeout(() => setExpired(true), Math.max(0, expires * 1000 - (serverTime ? serverTime * 1000 : Date.now())));
    return () => clearTimeout(timeout);
  }, [expires, serverTime]);
  return (
    <AppMain embedded={isEmbedded} label={t('sidebar.admin')} className={cn('overflow-y-auto bg-background text-foreground', isEmbedded ? 'h-full' : 'h-dvh')}>
      <div className="mx-auto max-w-5xl space-y-6 p-4 desk:p-8">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-semibold">Bulwark</h1>
          <Button variant="outline" onClick={onLogout}>{t('admin.shell.sign_out')}</Button>
        </header>
        {expires && <p role="status">{t('smime.expires')} {new Date(expires * 1000).toLocaleString()}</p>}
        {expired ? <Button onClick={onSignInAgain}>{t('sidebar.sign_in_again')}</Button> : <>
        <details className="rounded-md border border-border p-3 text-sm">
          <summary className="cursor-pointer font-medium">{tDelegation('your_permissions')}</summary>
          <ul className="mt-2 list-inside list-disc">
            {delegablePermissions.filter(key => permissions.includes(key)).map(key => (
              <li key={key}>{permissionName(tDelegation, key)}</li>
            ))}
          </ul>
        </details>
        {permissions.includes('roles.view') && <DelegationReport canExport={permissions.includes('roles.export')} />}
        {permissions.includes('sessions.view') && <AdminSessions canRevoke={permissions.includes('sessions.delete')} />}
        {permissions.includes('audit.view') && <LogsPage canExport={permissions.includes('audit.export')} />}
        </>}
      </div>
    </AppMain>
  );
}
