'use client';

// Modal shown the first time a plugin is enabled, listing every permission
// the plugin's manifest declares. Accepting persists the grant on the
// plugin record so future enables skip the prompt.

import React, { useId, useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { head, resolveHead, subscribe } from '@/lib/plugin-sandbox/consent';
import { ModalShell } from '@/components/ui/modal-shell';
import { HIGH_RISK_PERMISSIONS } from '@/lib/plugin-sandbox/permission-text';
import { MEDIA_PERMISSIONS } from '@/lib/plugin-types';
import { Button } from '@/components/ui/button';
import { PluginPermissionList } from './plugin-permission-list';

export function PluginConsentDialog(): React.JSX.Element | null {
  const current = useSyncExternalStore(subscribe, head, () => null);
  const t = useTranslations('plugins.consent');
  const id = useId();

  if (!current) return null;
  // The note is about mail; the microphone, camera and screen say for themselves what they are.
  const risky = current.permissions.some((p) => HIGH_RISK_PERMISSIONS.has(p) && !(MEDIA_PERMISSIONS as readonly string[]).includes(p));
  // An update asks only for what is new in it.
  const title = current.updatedTo
    ? t('update_title', { name: current.pluginName, version: current.updatedTo })
    : t('title', { name: current.pluginName });

  return (
    <ModalShell
      key={current.id}
      answerGuard={current.id}
      title={title}
      onClose={() => resolveHead(false)}
      closeOnBackdrop
      labelledBy={`${id}-title`}
      backdropClassName="fixed inset-0 z-[100001] flex items-center justify-center bg-black/50 p-4"
      className="flex max-h-[90vh] w-full max-w-lg flex-col rounded-lg border border-border bg-background shadow-xl"
    >
      <div className="p-5 pb-3">
        <h2 id={`${id}-title`} className="text-lg font-semibold text-foreground">
          {title}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">{current.updatedTo ? t('update_intro') : t('intro')}</p>
        {risky && (
          <p className="mt-2 rounded-md bg-warning/10 px-3 py-2 text-xs text-foreground">{t('high_risk_note')}</p>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5">
        <PluginPermissionList
          permissions={current.permissions}
          httpOrigins={current.httpOrigins}
          apiPostPaths={current.apiPostPaths}
        />
      </div>
      <div className="flex flex-col gap-3 p-5 pt-4 sm:flex-row sm:items-center sm:justify-between">
        <span className="text-xs text-muted-foreground">{t('revoke_hint')}</span>
        <div className="flex justify-end gap-2">
          <Button data-initial-focus="" variant="outline" className="whitespace-nowrap" onClick={() => resolveHead(false)}>{t('deny')}</Button>
          <Button className="whitespace-nowrap" onClick={() => resolveHead(true)}>{t('allow')}</Button>
        </div>
      </div>
    </ModalShell>
  );
}
