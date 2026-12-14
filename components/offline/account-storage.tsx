'use client';

import { useEffect, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { Lock } from '@/components/icons';
import { SettingItem, Select, ToggleSwitch } from '@/components/settings/settings-section';
import { OrgLockedNote } from '@/components/settings/org-locked-note';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { formatFileSize } from '@/lib/file-size';
import { chooseScope, clearAccount, disableOffline, dismissStoreReset, enableOffline, scopeForAccount, unsentCount } from '@/lib/offline/offline-mode';
import { attachmentCapOptions, maxAttachmentMb, totalCapOptions, windowOptions } from '@/lib/offline/scope';
import { isDesktopApp } from '@/lib/desktop/bridge';
import { NO_TOTAL_LIMIT } from '@/lib/store/area';
import { isOfflineNow, useOfflineStore } from '@/lib/offline/state';
import { minutesLeft, progressWorthShowing, type SyncProgress } from '@/lib/offline/sync-progress';
import { devicesForAccount } from '@/lib/device-policy';
import { localExportAllowed } from '@/components/mail-transfer/start-local-export';
import { useAccountStore } from '@/stores/account-store';
import { openLocalExport } from '@/stores/mail-transfer-store';
import { KeptFiles } from './kept-files';

const MB = 1024 * 1024;
const ALL = 'all';

/**
 * What is being fetched, named by its area: the count after it ("13 so far") has to say
 * 13 of what. Calendar, contacts and files list too, and that isn't "Listing messages"
 * (settings-p3-20).
 */
function useProgressPhase(progress: SyncProgress): string {
  const t = useTranslations('offlineStorage');
  const tWords = useTranslations('ux_p3_words');
  switch (progress.area) {
    case 'mail':
      if (progress.phase === 'list') return t('progress_list');
      if (progress.phase === 'threads') return t('progress_threads');
      if (progress.phase === 'bodies') return t('progress_bodies');
      if (progress.phase === 'attachments') return tWords('progress_attachments');
      break;
    case 'calendar':
      return tWords('progress_events');
    case 'contacts':
      return tWords('progress_contacts');
    case 'files':
      return progress.phase === 'list' ? tWords('progress_files_list') : t('progress_files');
  }
  return tWords('progress_other');
}

function ProgressLine({ progress }: { progress: SyncProgress }) {
  const t = useTranslations('offlineStorage');
  const format = useFormatter();
  const phase = useProgressPhase(progress);
  const left = minutesLeft(progress);
  const count = progress.total === null
    ? t('progress_count_open', { done: format.number(progress.done) })
    : t('progress_count', { done: format.number(progress.done), total: format.number(progress.total) });
  return (
    <div className="space-y-1" data-testid="offline-progress">
      {/* Only the phase is announced: the numbers change every moment. */}
      <p className="sr-only" role="status" aria-live="polite" data-testid="offline-progress-phase">{phase}</p>
      <p className="text-xs text-muted-foreground">
        {phase}: {count}{left !== null && <> · {t('progress_left', { minutes: left })}</>}
      </p>
      {progress.total !== null && progress.total > 0 && (
        <progress className="h-1 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary [&::-moz-progress-bar]:bg-primary" value={Math.min(progress.done, progress.total)} max={progress.total} aria-label={phase} />
      )}
    </div>
  );
}

/** What a clear or switching off would lose, read when the question is asked. */
function useUnsent(account: string) {
  const [unsent, setUnsent] = useState({ messages: 0, changes: 0 });
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  const read = async () => {
    const counted = await unsentCount(account);
    if (live.current) setUnsent(counted);
    return counted;
  };
  return { unsent, read };
}

/** One account in Settings > Offline. */
export function AccountStorage({ account, primary, heading }: { account: string; primary: boolean; heading: string | null }) {
  const t = useTranslations('offline.settings');
  const tStorage = useTranslations('offlineStorage');
  const tWords = useTranslations('ux_p3_words');
  const tExport = useTranslations('offlineExport');
  const format = useFormatter();
  const enabled = useOfflineStore((s) => s.enabled.includes(account));
  const usage = useOfflineStore((s) => s.usage[account]);
  const syncing = useOfflineStore((s) => s.syncing.includes(account));
  const lastSynced = useOfflineStore((s) => s.lastSyncedAt[account] ?? s.health[account]?.lastSync);
  const storeReset = useOfflineStore((s) => s.health[account]?.reset);
  const storageFull = useOfflineStore((s) => !!s.storageFull[account]);
  const progress = useOfflineStore((s) => s.progress[account]);
  const server = useAccountStore((s) => s.accounts.find((entry) => entry.id === account)?.serverUrl);
  const address = useAccountStore((s) => {
    const entry = s.accounts.find((candidate) => candidate.id === account);
    return entry?.email || entry?.username || account;
  });
  // Clearing downloads everything again, which can't happen without the server.
  const cantClear = useOfflineStore((s) => s.startedOffline || s.browserOffline || (!!server && isOfflineNow(server)));
  // Re-renders on a choice; the value itself is worked out below, with the policy.
  useOfflineStore((s) => s.choices[account]);
  const { unsent, read: readUnsent } = useUnsent(account);
  const [confirmOff, setConfirmOff] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const devices = devicesForAccount(account);
  const { scope, locked } = scopeForAccount(account);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { setNow(Date.now()); }, [lastSynced, syncing]);

  const testId = (id: string) => (primary ? id : `${id}-other`);

  if (locked.offline) {
    return (
      <div className="py-3" data-testid={testId('offline-forbidden')}>
        {heading && <p className="mb-1 text-sm font-semibold text-foreground [overflow-wrap:anywhere]">{heading}</p>}
        <p className="text-sm font-medium text-foreground">{t('keep_label')}</p>
        <p className="mt-1 text-xs text-muted-foreground">{t('forbidden')}</p>
        <OrgLockedNote className="mt-1" />
      </div>
    );
  }

  const windows = windowOptions(devices.offlineMaxDays);
  const windowLabel = (days: number | null) => {
    if (days === null) return tStorage('window_everything');
    if (days === 365) return tStorage('window_year');
    return tStorage('window_days', { days });
  };
  const caps = attachmentCapOptions(devices.offlineMaxAttachmentMb);
  const currentCap = maxAttachmentMb(scope);
  const desktop = isDesktopApp();
  const totals = totalCapOptions(devices.offlineMaxTotalMb, desktop);
  // The organisation's total is only news when it takes something away: a
  // browser stops at 2 GB whatever the cap above that.
  const totalCapped = locked.maxTotal && totals.join() !== totalCapOptions(0, desktop).join();
  const unlimited = scope.maxTotalBytes >= NO_TOTAL_LIMIT;
  const currentTotal = unlimited ? null : Math.round(scope.maxTotalBytes / MB);
  // An odd cap still shows what's in force; no limit sorts last.
  const totalOptions = totals.includes(currentTotal) ? totals : [...totals, currentTotal].sort((a, b) => (a ?? Infinity) - (b ?? Infinity));
  const lostText = [
    unsent.messages > 0 ? tStorage('clear_confirm_unsent', { count: unsent.messages }) : null,
    unsent.changes > 0 ? tStorage('unsent_changes', { count: unsent.changes }) : null,
  ].filter(Boolean).join(' ');
  const askClear = () => {
    setConfirmClear(true);
    void readUnsent();
  };
  const turnOff = async () => {
    const counted = await readUnsent();
    if (counted.messages + counted.changes > 0) setConfirmOff(true);
    else void disableOffline(account);
  };

  return (
    <div
      className={heading ? 'rounded-md border border-border px-3' : undefined}
      role={heading ? 'group' : undefined}
      aria-label={heading ?? undefined}
      data-testid={testId('offline-account')}
    >
      {heading && <p className="pt-3 text-sm font-semibold text-foreground [overflow-wrap:anywhere]">{heading}</p>}
      {/* "the files you keep offline in Files", not "chosen files": Files on this computer
          has copies of its own (settings-p3-20). */}
      <SettingItem label={t('keep_label')} description={tWords('keep_description')} locked={locked.forced}>
        <ToggleSwitch
          checked={enabled}
          testId={testId('offline-switch')}
          onChange={(on) => {
            if (on) void enableOffline(account);
            else void turnOff();
          }}
        />
      </SettingItem>
      {storeReset && (
        <div className="my-2 flex flex-col gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200 sm:flex-row sm:items-center sm:justify-between" role="alert" data-testid="offline-evicted">
          <p className="min-w-0">
            {tStorage('evicted')}
            {storeReset.lost > 0 && <> {tStorage('evicted_lost', { count: storeReset.lost })}</>}
          </p>
          <Button variant="outline" size="sm" className="shrink-0" onClick={() => dismissStoreReset(account)}>{tStorage('evicted_dismiss')}</Button>
        </div>
      )}
      {enabled && (
        <>
          {storageFull && (
            <div className="my-2 flex flex-col gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-foreground sm:flex-row sm:items-center sm:justify-between" role="alert" data-testid="offline-storage-full">
              <p className="min-w-0"><span className="font-medium">{tStorage('storage_full_title')}</span> {tStorage('storage_full_text')}</p>
              <Button variant="outline" size="sm" className="shrink-0" disabled={cantClear} onClick={askClear}>{tStorage('clear_button')}</Button>
            </div>
          )}
          <div className="space-y-2 py-3">
            {/* A sync with a progress line says so once, in that line. */}
            {syncing && progressWorthShowing(progress) ? (
              <ProgressLine progress={progress} />
            ) : (
              <p className="text-xs text-muted-foreground" role="status" aria-live="polite" data-testid={testId('offline-status')}>
                {syncing
                  ? t('syncing')
                  : lastSynced
                    ? t('usage_updated', { size: formatFileSize(usage?.bytes ?? 0), time: format.relativeTime(lastSynced, now) })
                    : t('usage', { size: formatFileSize(usage?.bytes ?? 0) })}
              </p>
            )}
            {usage && usage.parts.length > 0 && (
              <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-xs" aria-label={tStorage('usage_label')} data-testid={testId('offline-usage')}>
                {usage.parts.filter((part) => part.items > 0).map((part) => (
                  <div key={part.part} className="contents" data-part={part.part}>
                    <dt className="min-w-0 text-muted-foreground">{tStorage(`usage_${part.part}`)}</dt>
                    <dd className="text-end tabular-nums text-foreground">{tStorage('usage_row', { size: formatFileSize(part.bytes), count: part.items })}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
          <SettingItem label={tStorage('window_label')} description={tStorage('window_description')} locked={windows.length <= 1}>
            <div className="flex flex-col items-start gap-1 sm:items-end">
              <Select
                value={scope.days === null ? ALL : String(scope.days)}
                onChange={(value) => chooseScope(account, { days: value === ALL ? null : Number(value) })}
                options={windows.map((days) => ({ value: days === null ? ALL : String(days), label: windowLabel(days) }))}
              />
              {locked.days && windows.length > 1 && <OrgLockedNote />}
            </div>
          </SettingItem>
          <SettingItem
            label={tStorage('attachments_label')}
            description={unlimited ? tStorage('attachments_description_unlimited') : tStorage('attachments_description', { total: formatFileSize(scope.maxTotalBytes) })}
            locked={locked.attachments}
          >
            <ToggleSwitch
              checked={scope.attachments}
              testId={testId('offline-attachments')}
              onChange={(on) => chooseScope(account, { attachments: on })}
            />
          </SettingItem>
          {/* With attachments on, the total's select below says this. */}
          {totalCapped && !locked.attachments && !scope.attachments && (
            <p className="flex items-center gap-1 pb-2 text-xs text-muted-foreground" data-testid={testId('offline-total-locked')}>
              <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
              {tStorage('total_locked', { size: formatFileSize(scope.maxTotalBytes) })}
            </p>
          )}
          {scope.attachments && (
            <SettingItem label={tStorage('attachment_cap_label')} nested locked={caps.length <= 1}>
              <div className="flex flex-col items-start gap-1 sm:items-end">
                <Select
                  value={String(currentCap)}
                  onChange={(value) => chooseScope(account, { maxAttachmentBytes: Number(value) * MB })}
                  options={(caps.includes(currentCap) ? caps : [...caps, currentCap].sort((a, b) => a - b)).map((mb) => ({ value: String(mb), label: formatFileSize(mb * MB) }))}
                />
                {locked.maxAttachment && caps.length > 1 && <OrgLockedNote />}
              </div>
            </SettingItem>
          )}
          {scope.attachments && (
            <SettingItem label={tStorage('total_cap_label')} nested locked={totals.length <= 1}>
              <div className="flex flex-col items-start gap-1 sm:items-end" data-testid={testId('offline-total-cap')}>
                <Select
                  value={currentTotal === null ? ALL : String(currentTotal)}
                  onChange={(value) => chooseScope(account, { maxTotalBytes: value === ALL ? null : Number(value) * MB })}
                  options={totalOptions.map((mb) => ({ value: mb === null ? ALL : String(mb), label: mb === null ? tStorage('total_cap_unlimited') : formatFileSize(mb * MB) }))}
                />
                {totalCapped && totals.length > 1 && <OrgLockedNote />}
              </div>
            </SettingItem>
          )}
          <KeptFiles account={account} />
          <SettingItem label={tExport('settings_label')} description={tExport('settings_description')} locked={!localExportAllowed(account)}>
            <Button variant="outline" size="sm" disabled={!localExportAllowed(account)} onClick={() => openLocalExport(account)} data-testid={testId('local-export-open')}>{tExport('settings_button')}</Button>
          </SettingItem>
          <SettingItem label={tStorage('clear_label')} description={cantClear ? tStorage('clear_needs_connection') : tStorage('clear_description')}>
            <Button variant="outline" size="sm" disabled={cantClear} onClick={askClear} data-testid={testId('offline-clear')}>{tStorage('clear_button')}</Button>
          </SettingItem>
        </>
      )}
      <ConfirmDialog
        isOpen={confirmOff}
        onClose={() => setConfirmOff(false)}
        onConfirm={() => { setConfirmOff(false); void disableOffline(account); }}
        title={t('off_confirm_title')}
        message={`${tStorage('off_confirm_text', { account: address })} ${lostText}`.trim()}
        confirmText={t('off_confirm')}
        variant="destructive"
      />
      <ConfirmDialog
        isOpen={confirmClear}
        onClose={() => setConfirmClear(false)}
        onConfirm={() => { setConfirmClear(false); void clearAccount(account); }}
        title={tStorage('clear_confirm_title')}
        message={`${tStorage('clear_confirm_message', { account: address })} ${lostText}`.trim()}
        confirmText={tStorage('clear_confirm')}
        variant="destructive"
      />
    </div>
  );
}
