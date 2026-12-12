'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { AdminSessions } from './admin-sessions';
import { LogsPage } from './logs';

export function DelegatedConsole({ permissions, onLogout }: { permissions: string[]; onLogout: () => void }) {
  const t = useTranslations();
  return (
    <main className="h-dvh overflow-y-auto bg-background text-foreground">
      <div className="mx-auto max-w-5xl space-y-6 p-4 desk:p-8">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-semibold">Bulwark</h1>
          <Button variant="outline" onClick={onLogout}>{t('admin.shell.sign_out')}</Button>
        </header>
        {permissions.includes('sessions.view') && <AdminSessions canRevoke={permissions.includes('sessions.delete')} />}
        {permissions.includes('audit.view') && <LogsPage canExport={permissions.includes('audit.export')} />}
      </div>
    </main>
  );
}
