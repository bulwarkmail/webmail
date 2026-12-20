'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ExternalLink, Loader2, RotateCcw, Power, RefreshCw, ArrowUpCircle } from '@/components/icons';
import { SettingsSection, SettingItem, ToggleSwitch, RadioGroup } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { Badge, type BadgeTone } from '@/components/admin/badge';
import { Dialog } from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { TimeField } from '@/components/ui/time-field';
import { SearchableSelect, type SearchableOption } from '@/components/ui/searchable-select';
import { inputClass } from '@/components/admin/config-items';
import { docsLinkClass } from '@/components/admin/docs-link';
import { useAdminFeedback } from '@/components/admin/feedback';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { useConfirmDialog } from '@/hooks/use-confirm-dialog';
import { apiFetch } from '@/lib/browser-navigation';
import { cn } from '@/lib/cn';
import { listTimeZones } from '@/lib/timezone';
import { timeZoneChoices, timeZoneCity, timeZoneSearchRank } from '@/lib/time-zone-choices';
import { updaterCodeKey } from '@/lib/updater/codes';
import { WINDOW_MAX_MINUTES, WINDOW_MIN_MINUTES, windowMinutes } from '@/lib/updater/validate';
import type { UpdaterAction, UpdaterOverview, UpdaterRun, UpdaterSettings, UpdaterStatus } from '@/lib/updater/types';
import { timeAgo } from './time-text';

export const UPDATES_DOCS_URL = 'https://bulwarkmail.org/docs/deployment/updates';

/** While something runs or a write waits for the agent. */
const BUSY_POLL_MS = 2500;
const IDLE_POLL_MS = 30_000;
/** The agent takes a request within a few seconds; after this it didn't. */
const PICKUP_TIMEOUT_MS = 30_000;
/** Polls failing this long say so (the swap itself takes a minute or two). */
const STALE_AFTER_MS = 3 * 60_000;

/** A date and time without seconds, in the admin's locale. */
function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** The words of admin.updater, for the helpers outside the components. */
type Translate = (key: string, values?: Record<string, string | number>) => string;

const hasOwn = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);

/** The sentence for an updater code in the admin's language (lib/updater/codes), or the code itself when it is unknown. */
function codeText(code: string | null | undefined, t: Translate): string | null {
  if (!code) return null;
  const key = updaterCodeKey(code);
  return key ? t(key) : code;
}

interface Pending {
  seq: number;
  sentAt: number;
}

export interface Updater {
  overview: UpdaterOverview | null;
  /** The agent is there and its status could be read. */
  status: UpdaterStatus | null;
  busy: boolean;
  /** The last poll failed and the one before it is older than STALE_AFTER_MS. */
  stale: boolean;
  lastOkAt: number | null;
  pendingRequest: (Pending & { action: UpdaterAction }) | null;
  pendingSettings: (Pending & { settings: UpdaterSettings }) | null;
  send: (action: UpdaterAction) => Promise<boolean>;
  saveSettings: (settings: UpdaterSettings) => Promise<void>;
  refresh: () => Promise<void>;
}

async function postUpdater(body: unknown, t: Translate): Promise<{ seq: number } | { error: string }> {
  try {
    const res = await apiFetch('/api/admin/updater', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as { seq?: number; error?: string };
    if (res.ok && typeof json.seq === 'number') return { seq: json.seq };
    return { error: json.error ?? t('server_status', { status: res.status }) };
  } catch {
    return { error: t('server_unreachable') };
  }
}

/**
 * The host's update agent as the version page sees it: polled every 2.5 s
 * while something runs or a write waits for the agent, every 30 s
 * otherwise and on focus. A failed poll keeps the last answer (during an
 * update the old container goes away under the page) and tries again.
 */
export function useUpdater(): Updater {
  // Read when a message is written, so the polling doesn't hang on the translator's identity.
  const t = useTranslations('admin.updater');
  const words = useRef<Translate>(t);
  words.current = t;
  const setMessage = useAdminFeedback();
  const [overview, setOverview] = useState<UpdaterOverview | null>(null);
  const [lastOkAt, setLastOkAt] = useState<number | null>(null);
  const [failing, setFailing] = useState(false);
  const [pendingRequest, setPendingRequest] = useState<Updater['pendingRequest']>(null);
  const [pendingSettings, setPendingSettings] = useState<Updater['pendingSettings']>(null);
  const pending = useRef({ request: pendingRequest, settings: pendingSettings });
  pending.current = { request: pendingRequest, settings: pendingSettings };

  const settle = useCallback((status: UpdaterStatus | null) => {
    const t = words.current;
    const now = Date.now();
    const { request, settings } = pending.current;
    if (request) {
      if (status && status.requestSeq >= request.seq) {
        setPendingRequest(null);
        if (status.requestSeq === request.seq && status.requestError) {
          setMessage({ type: 'error', text: codeText(status.requestError, t)! });
        }
      } else if (now - request.sentAt > PICKUP_TIMEOUT_MS) {
        setPendingRequest(null);
        setMessage({ type: 'error', text: t('not_picked_up') });
      }
    }
    if (settings) {
      if (status && status.settingsSeq >= settings.seq) {
        setPendingSettings(null);
        if (status.settingsSeq === settings.seq && status.settingsError) {
          setMessage({ type: 'error', text: t('settings_not_taken', { reason: codeText(status.settingsError, t)! }) });
        }
      } else if (now - settings.sentAt > PICKUP_TIMEOUT_MS) {
        setPendingSettings(null);
        setMessage({ type: 'error', text: t('not_picked_up') });
      }
    }
  }, [setMessage]);

  const refresh = useCallback(async () => {
    try {
      const res = await apiFetch('/api/admin/updater', { cache: 'no-store' });
      if (!res.ok) throw new Error(String(res.status));
      const next = (await res.json()) as UpdaterOverview;
      setOverview(next);
      setLastOkAt(Date.now());
      setFailing(false);
      settle(next.status);
    } catch {
      setFailing(true);
      settle(null);
    }
  }, [settle]);

  const status = overview?.present ? overview.status : null;
  const busy = !!status && status.state !== 'idle';
  const fast = busy || !!pendingRequest || !!pendingSettings;

  useEffect(() => { void refresh(); }, [refresh]);
  const configured = overview?.configured !== false;
  useEffect(() => {
    // Without the shared directory there is nothing to follow.
    if (!configured) return;
    const timer = setInterval(() => { void refresh(); }, fast ? BUSY_POLL_MS : IDLE_POLL_MS);
    const onFocus = () => { if (document.visibilityState !== 'hidden') void refresh(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [fast, refresh, configured]);

  const send = useCallback(async (action: UpdaterAction) => {
    const result = await postUpdater({ action }, words.current);
    if ('error' in result) {
      setMessage({ type: 'error', text: result.error });
      return false;
    }
    setPendingRequest({ action, seq: result.seq, sentAt: Date.now() });
    void refresh();
    return true;
  }, [refresh, setMessage]);

  const saveSettings = useCallback(async (settings: UpdaterSettings) => {
    const result = await postUpdater({ settings }, words.current);
    if ('error' in result) {
      setMessage({ type: 'error', text: result.error });
      return;
    }
    setPendingSettings({ settings, seq: result.seq, sentAt: Date.now() });
    void refresh();
  }, [refresh, setMessage]);

  const stale = failing && lastOkAt !== null && Date.now() - lastOkAt > STALE_AFTER_MS;
  return { overview, status, busy, stale, lastOkAt, pendingRequest, pendingSettings, send, saveSettings, refresh };
}

// ─── Status ─────────────────────────────────────────────────────────────────

function stateText(status: UpdaterStatus, t: Translate): string {
  switch (status.state) {
    case 'checking': return t('state_checking');
    case 'updating': return status.available ? t('state_updating_to', { version: status.available.version }) : t('state_updating');
    case 'rolling-back': return status.previous ? t('state_rolling_back_to', { version: status.previous.version }) : t('state_rolling_back');
    case 'restarting': return t('state_restarting');
    case 'rebooting': return t('state_rebooting');
    default: return status.state;
  }
}

/** The catalog key of each action a run can have; another one shows as it is. */
const ACTION_KEYS: Record<string, string> = {
  update: 'action_update',
  rollback: 'action_rollback',
  restart: 'action_restart',
  'self-update': 'action_self_update',
  'os-reboot': 'action_os_reboot',
  restore: 'action_restore',
};

function resultBadge(result: string, t: Translate): { label: string; tone: BadgeTone } {
  switch (result) {
    case 'ok': return { label: t('result_ok'), tone: 'success' };
    case 'rolled-back': return { label: t('result_rolled_back'), tone: 'warning' };
    case 'failed': return { label: t('result_failed'), tone: 'danger' };
    default: return { label: result, tone: 'muted' };
  }
}

function runTitle(run: UpdaterRun, t: Translate): string {
  const action = hasOwn(ACTION_KEYS, run.action) ? t(ACTION_KEYS[run.action]) : run.action;
  if (run.from && run.to && run.from !== run.to) return `${action} ${run.from} → ${run.to}`;
  return run.to || run.from ? `${action} ${run.to ?? run.from}` : action;
}

function RunLine({ run, onShowLog }: { run: UpdaterRun; onShowLog: (run: UpdaterRun) => void }) {
  const t = useTranslations('admin.updater');
  const tTime = useTranslations('admin.time');
  const badge = resultBadge(run.result, t);
  const reason = run.result !== 'ok' ? codeText(run.reason, t) : null;
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-sm text-foreground">{runTitle(run, t)}</span>
        <Badge tone={badge.tone}>{badge.label}</Badge>
        <span className="text-xs text-muted-foreground">{timeAgo(run.finishedAt ?? run.startedAt, tTime)}</span>
      </div>
      {reason && <p className="text-xs text-muted-foreground">{reason}</p>}
      {run.dataRestored && (
        <p className="text-xs text-muted-foreground">
          {t('data_restored', { from: when(run.dataRestored.from), until: when(run.dataRestored.until) })}
        </p>
      )}
      <button type="button" className={cn(docsLinkClass, 'text-xs')} onClick={() => onShowLog(run)}>
        {t('show_log')}
      </button>
    </div>
  );
}

/** Why a run's log is not shown: none kept, or loading it failed (with the server's status). */
type LogError = { key: 'log_missing' | 'log_failed' } | { key: 'log_failed_status'; status: number };

function LogDialog({ run, onClose }: { run: UpdaterRun | null; onClose: () => void }) {
  const t = useTranslations('admin.updater');
  const tCommon = useTranslations('common');
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<LogError | null>(null);
  const logRef = useRef<HTMLPreElement>(null);
  // Opens at the end, where a run says how it ended.
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [text]);
  useEffect(() => {
    if (!run) return;
    let cancelled = false;
    setText(null);
    setError(null);
    void (async () => {
      try {
        const res = await apiFetch(`/api/admin/updater/log?id=${encodeURIComponent(run.id)}`, { cache: 'no-store' });
        if (cancelled) return;
        if (res.status === 404) setError({ key: 'log_missing' });
        else if (!res.ok) setError({ key: 'log_failed_status', status: res.status });
        else setText(await res.text());
      } catch {
        if (!cancelled) setError({ key: 'log_failed' });
      }
    })();
    return () => { cancelled = true; };
  }, [run]);

  return (
    <Dialog isOpen={run !== null} onClose={onClose} size="full-on-phone" title={run ? runTitle(run, t) : ''} description={run ? when(run.startedAt) : undefined}>
      {error ? (
        <p className="text-sm text-destructive">
          {error.key === 'log_failed_status' ? t('log_failed_status', { status: error.status }) : t(error.key)}
        </p>
      ) : text === null ? (
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label={tCommon('loading')} />
      ) : (
        <pre
          ref={logRef}
          data-testid="updater-log"
          className="max-h-[60vh] overflow-auto whitespace-pre-wrap wrap-anywhere rounded-md bg-muted/50 p-3 font-mono text-xs text-foreground max-sm:max-h-[calc(100dvh-9rem)] sm:whitespace-pre"
        >
          {text || t('log_empty')}
        </pre>
      )}
    </Dialog>
  );
}

/** The update the agent offers, for the header: "Update now" while one waits and nothing runs. */
export function UpdateNowButton({ updater, onConfirm }: { updater: Updater; onConfirm: (version: string) => void }) {
  const t = useTranslations('admin.updater');
  const available = updater.status?.available;
  if (!available || available.held) return null;
  const waiting = updater.pendingRequest?.action === 'update';
  return (
    <Button type="button" size="sm" className="gap-2" disabled={updater.busy || !!updater.pendingRequest} onClick={() => onConfirm(available.version)}>
      {waiting || updater.status?.state === 'updating' ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUpCircle className="h-4 w-4" />}
      {t('update_now')}
    </Button>
  );
}

/** What the agent is doing right now; first in the status section, only while it does something. */
export function UpdaterNowRow({ updater }: { updater: Updater }) {
  const t = useTranslations('admin.updater');
  const status = updater.status;
  if (!status || status.state === 'idle') return null;
  return (
    <SettingItem label={t('now')}>
      <span className="inline-flex items-center gap-2 text-sm text-foreground" role="status">
        <Loader2 className="h-4 w-4 animate-spin" />
        {stateText(status, t)}
      </span>
    </SettingItem>
  );
}

/** The agent's rows in the status section: what is available, when it runs, the last runs, maintenance. */
export function UpdaterStatusRows({ updater }: { updater: Updater }) {
  const t = useTranslations('admin.updater');
  const tCommon = useTranslations('common');
  const tTime = useTranslations('admin.time');
  const status = updater.status!;
  const [logRun, setLogRun] = useState<UpdaterRun | null>(null);
  const { dialogProps, confirm: confirmDialog } = useConfirmDialog();
  const disabled = updater.busy || !!updater.pendingRequest;
  const available = status.available;
  const history = (updater.overview?.history ?? []).filter((run) => run.id !== status.last?.id).slice(0, 10);
  const showReboot = status.rebootPending || status.settings.osUpdates;

  const ask = async (action: UpdaterAction, options: Parameters<typeof confirmDialog>[0] | null) => {
    if (options && !(await confirmDialog(options))) return;
    await updater.send(action);
  };

  let availableNote: string | null = null;
  if (status.state !== 'idle') availableNote = null;
  else if (available?.held) availableNote = codeText('held', t);
  else if (available?.autoInstallAt) {
    const at = new Date(available.autoInstallAt);
    availableNote = at.getTime() <= Date.now() ? t('installs_soon') : t('installs_at', { date: when(available.autoInstallAt) });
  }
  else if (available && status.settings.channel === 'off') availableNote = t('auto_off');

  return (
    <>
      {available && (
        <SettingItem label={t('available')} description={availableNote ?? undefined}>
          <span className="inline-flex flex-wrap items-center justify-end gap-2">
            {available.severity === 'security' && <Badge tone="danger">{t('security')}</Badge>}
            <span className="text-sm font-mono text-foreground">{available.version}</span>
          </span>
        </SettingItem>
      )}
      {available?.advisory && (
        <SettingItem label={t('advisory')}>
          <span className="text-sm font-mono text-foreground wrap-anywhere">{available.advisory}</span>
        </SettingItem>
      )}
      {/* Not when it is the install time the Available row already gives. */}
      {status.nextRun && status.settings.channel !== 'off' && status.nextRun !== available?.autoInstallAt && (
        <SettingItem label={t('next_run')}>
          <span className="text-sm text-foreground">{when(status.nextRun)}</span>
        </SettingItem>
      )}
      {status.rebootPending && (
        <SettingItem
          label={t('reboot_pending')}
          description={status.settings.osReboot ? t('reboot_in_window') : t('reboot_waits')}
        >
          <Badge tone="warning">{tCommon('yes')}</Badge>
        </SettingItem>
      )}
      {status.last && (
        <div className="space-y-1.5 py-3 border-b border-border">
          <p className="text-sm font-medium text-foreground">{t('last_run')}</p>
          <RunLine run={status.last} onShowLog={setLogRun} />
        </div>
      )}
      {history.length > 0 && (
        <details className="group py-3 border-b border-border">
          <summary className="cursor-pointer text-sm font-medium text-primary hover:underline">
            <span className="group-open:hidden">{t('show_history')}</span>
            <span className="hidden group-open:inline">{t('hide_history')}</span>
          </summary>
          <ul className="mt-3 space-y-3">
            {history.map((run) => <li key={run.id}><RunLine run={run} onShowLog={setLogRun} /></li>)}
          </ul>
        </details>
      )}
      <SettingItem label={t('maintenance')}>
        <div className="flex flex-wrap gap-2 sm:justify-end">
          {status.previous && (
            <Button
              type="button" size="sm" variant="outline" className="gap-2" disabled={disabled}
              onClick={() => void ask('rollback', {
                title: t('rollback_title', { version: status.previous!.version }),
                message: t('rollback_message', { previous: status.previous!.version, current: status.current.version }),
                confirmText: t('action_rollback'),
                variant: 'destructive',
              })}
            >
              <RotateCcw className="h-4 w-4" />
              {t('action_rollback')}
            </Button>
          )}
          <Button type="button" size="sm" variant="outline" className="gap-2" disabled={disabled} onClick={() => void ask('restart', null)}>
            <RefreshCw className="h-4 w-4" />
            {t('action_restart')}
          </Button>
          {showReboot && (
            <Button
              type="button" size="sm" variant="outline" className="gap-2" disabled={disabled}
              onClick={() => void ask('reboot', {
                title: t('reboot_title'),
                message: t('reboot_message'),
                confirmText: t('reboot_now'),
                variant: 'destructive',
              })}
            >
              <Power className="h-4 w-4" />
              {t('reboot_now')}
            </Button>
          )}
        </div>
      </SettingItem>
      {updater.stale && (
        <p className="text-xs text-muted-foreground" role="status">
          {t('stale', { time: timeAgo(new Date(updater.lastOkAt!).toISOString(), tTime) })}
        </p>
      )}
      <LogDialog run={logRun} onClose={() => setLogRun(null)} />
      <ConfirmDialog {...dialogProps} />
    </>
  );
}

// ─── Settings ───────────────────────────────────────────────────────────────

function TimezoneSelect({ value, onChange, disabled }: { value: string; onChange: (value: string) => void; disabled: boolean }) {
  const t = useTranslations('admin.updater');
  const tz = useTranslations('uxs_general');
  // After mount: the server has no zone list, and a mismatch would trip hydration.
  const [zones, setZones] = useState<string[]>([]);
  useEffect(() => { setZones(listTimeZones()); }, []);
  const offsets = useMemo(() => new Map<string, number>(), []);
  const options = useMemo<SearchableOption[]>(() => {
    const { common, all } = timeZoneChoices(zones, { extra: value !== 'local' ? [value] : [] });
    for (const choice of all) offsets.set(choice.value, choice.offsetMinutes);
    const toOption = (group: string) => (choice: (typeof all)[number]): SearchableOption => ({
      value: choice.value,
      label: choice.city,
      hint: choice.offset,
      keywords: [choice.value.replace(/_/g, ' '), choice.name, choice.offset.replace('GMT', 'UTC')].filter(Boolean).join(' '),
      group,
    });
    return [
      { value: 'local', label: t('server_time'), keywords: 'local host' },
      ...common.map(toOption(tz('time_zone_common'))),
      ...all.map(toOption(tz('time_zone_all'))),
    ];
  }, [zones, value, offsets, tz, t]);
  const rank = useCallback(
    (query: string, option: SearchableOption, wordsMatch: boolean) =>
      option.value === 'local' ? (wordsMatch ? 1 : null) : timeZoneSearchRank(query, { value: option.value, offsetMinutes: offsets.get(option.value) }, wordsMatch),
    [offsets],
  );
  const current = options.find((o) => o.value === value);
  if (disabled) {
    return <span className="text-sm text-foreground">{current?.label ?? (value === 'local' ? t('server_time') : timeZoneCity(value))}</span>;
  }
  return (
    <SearchableSelect
      className="w-64 max-w-full"
      menuClassName="w-72"
      value={value}
      options={options}
      onSelect={onChange}
      rank={rank}
      ariaLabel={t('time_zone_named', { zone: current?.label ?? value })}
      searchLabel={tz('time_zone_search')}
      noMatchLabel={tz('time_zone_no_match')}
      renderValue={(option) => (
        <span className="flex-1 truncate text-start">
          {option ? option.label : timeZoneCity(value)}
          {option?.hint && <span className="ms-2 text-xs text-muted-foreground">{option.hint}</span>}
        </span>
      )}
    />
  );
}

function windowError(start: string, end: string, t: Translate): string | null {
  const length = windowMinutes(start, end);
  if (length === null) return t('window_missing');
  if (length < WINDOW_MIN_MINUTES) return t('window_short');
  if (length > WINDOW_MAX_MINUTES) return t('window_long');
  return null;
}

/** Each change is handed to the agent as it is made, like the telemetry page saves. */
export function UpdaterSettingsSection({ updater }: { updater: Updater }) {
  const t = useTranslations('admin.updater');
  const tAdminCommon = useTranslations('admin.common');
  const nav = useAdminNavText();
  const channels = [
    { value: 'stable', label: t('channel_stable') },
    { value: 'beta', label: t('channel_beta') },
    { value: 'off', label: tAdminCommon('off') },
  ];
  const status = updater.status!;
  const locked = !!updater.overview?.settingsLocked;
  const settings = updater.pendingSettings?.settings ?? status.settings;
  const [windowDraft, setWindowDraft] = useState(settings.window);
  // The agent's settings changed (another admin, the host's CLI): show them.
  const effective = `${settings.window.start}-${settings.window.end}`;
  useEffect(() => { setWindowDraft({ start: settings.window.start, end: settings.window.end }); }, [effective]); // eslint-disable-line react-hooks/exhaustive-deps

  const change = (patch: Partial<UpdaterSettings>) => void updater.saveSettings({ ...settings, ...patch });
  const error = windowError(windowDraft.start, windowDraft.end, t);
  const setWindow = (patch: Partial<UpdaterSettings['window']>) => {
    const next = { ...windowDraft, ...patch };
    setWindowDraft(next);
    if (!windowError(next.start, next.end, t) && (next.start !== settings.window.start || next.end !== settings.window.end)) {
      change({ window: next });
    }
  };
  const settingsError = status.settingsError && !updater.pendingSettings ? codeText(status.settingsError, t) : null;

  return (
    <SettingsSection
      id="updates"
      title={nav.section('version', 'updates')}
      description={locked ? t('locked') : undefined}
    >
      {settingsError && <p className="text-sm text-destructive" role="alert">{t('last_settings_not_taken', { reason: settingsError })}</p>}
      <fieldset disabled={locked} className="min-w-0 space-y-0">
        <SettingItem label={t('channel')} description={settings.channel === 'beta' ? t('channel_beta_description') : undefined}>
          {locked
            ? <span className="text-sm text-foreground">{channels.find((c) => c.value === settings.channel)?.label}</span>
            : <RadioGroup value={settings.channel} options={channels} onChange={(channel) => change({ channel: channel as UpdaterSettings['channel'] })} />}
        </SettingItem>
        <SettingItem label={t('window')} description={error ? <span className="text-destructive">{error}</span> : undefined}>
          {locked ? (
            <span className="text-sm text-foreground">{t('window_range', { start: settings.window.start, end: settings.window.end })}</span>
          ) : (
            <div className="flex items-center gap-2">
              <TimeField
                aria-label={t('window_start')}
                className={cn(inputClass, 'w-24 text-center')}
                value={windowDraft.start}
                onChange={(start) => setWindow({ start })}
              />
              <span className="text-sm text-muted-foreground" aria-hidden="true">{t('window_to')}</span>
              <TimeField
                aria-label={t('window_end')}
                className={cn(inputClass, 'w-24 text-center')}
                value={windowDraft.end}
                onChange={(end) => setWindow({ end })}
              />
            </div>
          )}
        </SettingItem>
        <SettingItem label={t('time_zone')}>
          <TimezoneSelect value={settings.timezone} onChange={(timezone) => change({ timezone })} disabled={locked} />
        </SettingItem>
        <SettingItem label={t('security_immediately')} description={t('security_immediately_description')}>
          <ToggleSwitch checked={settings.securityImmediately} disabled={locked} onChange={(securityImmediately) => change({ securityImmediately })} />
        </SettingItem>
        <SettingItem label={t('os_updates')} description={t('os_updates_description')}>
          <ToggleSwitch checked={settings.osUpdates} disabled={locked} onChange={(osUpdates) => change({ osUpdates })} />
        </SettingItem>
        <SettingItem label={t('os_reboot')} nested>
          <ToggleSwitch checked={settings.osReboot} disabled={locked || !settings.osUpdates} onChange={(osReboot) => change({ osReboot })} />
        </SettingItem>
      </fieldset>
    </SettingsSection>
  );
}

/** Without the agent: one row under the status, linking to how to set it up. */
export function UpdaterMissingRow({ configured, running }: { configured: boolean; running: boolean }) {
  const t = useTranslations('admin.updater');
  const nav = useAdminNavText();
  const description = !configured
    ? undefined
    : running
      ? t('missing_unreadable')
      : t('missing_not_running');
  return (
    <SettingItem label={nav.section('version', 'updates')} description={description}>
      <a href={UPDATES_DOCS_URL} target="_blank" rel="noreferrer" className={cn(docsLinkClass, 'inline-flex items-center gap-1 text-sm')}>
        {configured ? t('troubleshooting') : t('how_to_turn_on')} <ExternalLink className="h-3 w-3" />
      </a>
    </SettingItem>
  );
}

