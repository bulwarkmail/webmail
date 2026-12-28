'use client';

import { useEffect, useId, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, ExternalLink, Loader2, RefreshCw, Send, Trash2, Upload } from '@/components/icons';
import { SettingsSection, SettingItem, ToggleSwitch } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { useAskInPlace } from '@/components/ui/ask-in-place';
import { AdminPageHeader } from '@/components/admin/page-header';
import { AdminButtonLink } from '@/components/admin/button-link';
import { EmptyState } from '@/components/admin/empty-state';
import { AdminBodySkeleton } from '@/components/boot-skeleton/admin-skeleton';
import { Badge, type BadgeTone } from '@/components/admin/badge';
import { useAdminFeedback } from '@/components/admin/feedback';
import { ConfigNote, inputClass } from '@/components/admin/config-items';
import { LicenseQuestionView } from '@/components/admin/license-question';
import { adminPath } from '@/lib/admin/admin-nav';
import { adminUrl, replaceAdminQuery } from '@/hooks/use-admin-navigation';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { apiFetch, withBasePath } from '@/lib/browser-navigation';
import { EXPIRY_NOTICE_DAYS, MAX_LICENSE_TEXT_LENGTH, type InstalledLicenseView, type LicenseAdminStatus, type LicenseQuestion } from '@/lib/license/types';
import { cn } from '@/lib/cn';
import { docsLinkClass } from '@/components/admin/docs-link';
import { nextRun, timeAgo } from './time-text';

// System > Licence. A licence is a support subscription: Bulwark is free
// software and every feature works without one, so nothing on this page
// switches a feature on or off, and every state says so where it could be
// read otherwise (expired, more users than licensed).

const DOCS_URL = 'https://bulwarkmail.org/docs/licensing';

/** The same shape the server checks; a code that fails here is never sent. */
const ACTIVATION_CODE = /^[A-Z0-9][A-Z0-9-]{6,38}[A-Z0-9]$/;

/** What a licence includes, by its id; the catalog key of its name (admin.license). An unknown id shows as it is. */
const ENTITLEMENT_KEYS: Readonly<Record<string, string>> = {
  advisories: 'entitlement_advisories',
  lts: 'entitlement_lts',
  support: 'entitlement_support',
  listing: 'entitlement_listing',
};

/** The words of the licence status: admin.license in the catalog. */
export type Translate = (key: string, values?: { count: number }) => string;

const linkClass = `inline-flex items-center gap-1 ${docsLinkClass}`;

/** The time stands alone in its row here, so it starts with a capital ("Never", "Just now"). */
function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function normaliseActivationCode(raw: string | null | undefined): string | null {
  const code = (raw ?? '').trim().toUpperCase();
  return ACTIVATION_CODE.test(code) ? code : null;
}

export function licenceStatus(license: InstalledLicenseView, t: Translate): { label: string; tone: BadgeTone } {
  if (license.validity === 'expired') return { label: t('status_expired'), tone: 'danger' };
  if (license.validity === 'not-yet-valid') return { label: t('status_not_yet_valid'), tone: 'warning' };
  if (license.cancelled) return { label: t('status_cancelled'), tone: 'warning' };
  if (license.daysLeft <= EXPIRY_NOTICE_DAYS && !license.renews) {
    return { label: t('status_ends_in', { count: license.daysLeft }), tone: 'warning' };
  }
  return { label: t('status_active'), tone: 'success' };
}

/** `utc` for a plain calendar day (YYYY-MM-DD), which must not move with the time zone. */
function formatDay(iso: string, utc = false): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: 'numeric', month: 'long', day: 'numeric', ...(utc ? { timeZone: 'UTC' } : {}),
  });
}

function isHttpUrl(url: string): boolean {
  return url.startsWith('https:') || url.startsWith('http:');
}

function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

/** The shop, told how many users this server has and where to send the admin back to. */
function buyUrl(serverUrl: string, users: number): string {
  if (typeof window === 'undefined') return `${serverUrl}/buy`;
  const params = new URLSearchParams({
    users: String(users),
    host: window.location.host,
    return: `${window.location.origin}${withBasePath(adminPath('license'))}`,
  });
  return `${serverUrl}/buy?${params.toString()}`;
}

function readText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsText(file);
  });
}

function removeActivateParam(): void {
  if (adminUrl().searchParams.has('activate')) replaceAdminQuery((params) => params.delete('activate'));
}

function ExternalTextLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={linkClass}>
      {children} <ExternalLink className="h-3 w-3" />
    </a>
  );
}

const SUPPORT_EMPTY = { subject: '', message: '', replyTo: '', includeDiagnostics: true };

export function LicensePage() {
  const nav = useAdminNavText();
  const t = useTranslations('admin.license');
  const tAdminCommon = useTranslations('admin.common');
  const tOrg = useTranslations('admin.org');
  const tCommon = useTranslations('common');
  const tTime = useTranslations('admin.time');
  const linkInvalid = t('link_invalid');
  const [data, setData] = useState<LicenseAdminStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [code, setCode] = useState('');
  // The code of an activation link (?activate=), waiting for the admin's click.
  const [linkCode, setLinkCode] = useState<string | null>(null);
  // A licence the server wants a yes for, with the request that installs it then.
  const [pending, setPending] = useState<{ question: LicenseQuestion; body: Record<string, unknown>; codeUsed: boolean; done: string } | null>(null);
  const [support, setSupport] = useState(SUPPORT_EMPTY);
  const [sent, setSent] = useState<{ reference: string; replyTo: string } | null>(null);
  const setMessage = useAdminFeedback();
  const ask = useAskInPlace();
  const formId = useId();

  async function refresh(): Promise<void> {
    setLoading(true);
    try {
      const r = await apiFetch('/api/admin/license');
      if (!r.ok) throw new Error('failed to load');
      setData((await r.json()) as LicenseAdminStatus);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void refresh(); }, []);

  // An activation link only fills in the question; the request waits for the click.
  useEffect(() => {
    const raw = adminUrl().searchParams.get('activate');
    if (raw === null) return;
    const fromLink = normaliseActivationCode(raw);
    if (fromLink) {
      setLinkCode(fromLink);
    } else {
      removeActivateParam();
      setMessage({ type: 'error', text: linkInvalid });
    }
  }, [setMessage, linkInvalid]);

  /** One action; the answer when it worked, null (and a toast) when it didn't. */
  async function act(name: string, body: Record<string, unknown>, done: string): Promise<Record<string, unknown> | null> {
    setBusy(name);
    try {
      const r = await apiFetch('/api/admin/license', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const answer = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      if (!r.ok) {
        setMessage({ type: 'error', text: typeof answer.error === 'string' ? answer.error : t('request_failed') });
        // The page may still have changed: a failed sync is on record.
        await refresh();
        return null;
      }
      if (answer.confirm) return answer;
      setMessage({ type: 'success', text: done });
      await refresh();
      return answer;
    } catch {
      setMessage({ type: 'error', text: t('unreachable') });
      return null;
    } finally {
      setBusy(null);
    }
  }

  /** Installs a licence, or puts the server's question about it on the page. `codeUsed` when this is the yes to a question whose code is used up. */
  async function install(name: 'install' | 'activate', body: Record<string, unknown>, done: string, codeUsed = false): Promise<'installed' | 'asked' | null> {
    const answer = await act(name, body, done);
    if (!answer) return null;
    const question = answer.confirm as LicenseQuestion | undefined;
    if (!question) {
      setPending(null);
      return 'installed';
    }
    // The text comes along when the code is used up: the yes installs it as a file.
    const text = typeof answer.license === 'string' ? answer.license : null;
    const next: Record<string, unknown> = text ? { action: 'install', license: text } : body;
    const { id, customer, hosts } = question.license;
    setPending({ question, done, codeUsed: codeUsed || (name === 'activate' && !!text), body: { ...next, confirm: id, ...(text ? {} : { shown: { customer, hosts } }) } });
    return 'asked';
  }

  async function upload(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const input = event.target;
    const file = input.files?.[0];
    // The same file can be picked again after a failure.
    input.value = '';
    if (!file) return;
    if (file.size > MAX_LICENSE_TEXT_LENGTH) {
      setMessage({ type: 'error', text: t('file_too_large', { size: MAX_LICENSE_TEXT_LENGTH / 1024 }) });
      return;
    }
    let text: string;
    try {
      text = await readText(file);
    } catch {
      setMessage({ type: 'error', text: t('file_unreadable') });
      return;
    }
    setPending(null);
    await install('install', { action: 'install', license: text }, t('installed'));
  }

  async function activate(raw: string, via?: 'link'): Promise<boolean> {
    const normalised = normaliseActivationCode(raw);
    if (!normalised) {
      setMessage({ type: 'error', text: t('not_a_code') });
      return false;
    }
    setPending(null);
    const outcome = await install('activate', { action: 'activate', code: normalised, via }, t('activated'));
    if (outcome === 'installed') setCode('');
    return outcome !== null;
  }

  async function activateFromLink(): Promise<void> {
    if (!linkCode) return;
    const fromLink = linkCode;
    removeActivateParam();
    const ok = await activate(fromLink, 'link');
    setLinkCode(null);
    // Still at hand for another try after a failure that may pass.
    if (!ok) setCode(fromLink);
  }

  function cancelLink(): void {
    removeActivateParam();
    setLinkCode(null);
  }

  async function remove(at: 'note' | 'actions'): Promise<void> {
    const ok = await ask.confirm({
      at,
      title: t('remove_title'),
      message: t('remove_message'),
      confirmText: tAdminCommon('remove'),
      variant: 'destructive',
    });
    if (!ok) return;
    await act('remove', { action: 'remove' }, t('removed'));
  }

  async function sendSupport(event: FormEvent): Promise<void> {
    event.preventDefault();
    const replyTo = support.replyTo.trim();
    const answer = await act('support', { action: 'support', ...support, replyTo }, t('support_sent'));
    if (!answer) return;
    setSent({ reference: String(answer.reference ?? ''), replyTo });
    setSupport(SUPPORT_EMPTY);
  }

  const header = <AdminPageHeader title={nav.page('license')} />;

  if (!loading && !data) {
    return (
      <div>
        {header}
        <EmptyState
          title={t('load_failed')}
          action={<Button type="button" size="sm" onClick={() => void refresh()}>{tAdminCommon('retry')}</Button>}
        />
      </div>
    );
  }

  // A refresh after an action keeps the page, and with it the scroll position.
  if (!data) {
    return (
      <div>
        {header}
        <AdminBodySkeleton status={tOrg('loading')} />
      </div>
    );
  }

  const { license, users, sync, notices, serverUrl } = data;
  const links = isHttpUrl(serverUrl);
  const accountUrl = `${serverUrl}/account`;
  const syncLocked = sync.source !== 'file';
  // An activation or a support request is the admin's own doing: only the
  // environment and the no-third-party mode rule it out, not the sync switch.
  const mayContact = !syncLocked;
  const working = busy !== null;

  const uploadButton = (label: string) => (
    <label
      className={cn(
        'inline-flex h-9 cursor-pointer items-center justify-center gap-2 rounded-md border border-input bg-background px-3 text-sm font-medium transition-colors',
        'hover:bg-accent hover:text-accent-foreground focus-within:ring-2 focus-within:ring-ring',
        working && 'pointer-events-none opacity-50',
      )}
    >
      {busy === 'install' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
      {label}
      <input
        type="file"
        accept=".lic,.txt,text/plain"
        onChange={(event) => void upload(event)}
        disabled={working}
        className="sr-only"
      />
    </label>
  );

  const manageLink = links && (
    <AdminButtonLink href={accountUrl} external target="_blank" rel="noreferrer">
      {t('manage')} <ExternalLink className="h-3.5 w-3.5" />
    </AdminButtonLink>
  );

  const syncDescription = [
    sync.source === 'env' && t('sync_env', { variable: 'BULWARK_LICENSE_SYNC' }),
    sync.source === 'no-third-party' && t('sync_no_third_party'),
    sync.source === 'file' && sync.enabled && t('sync_renews'),
    sync.source === 'file' && !license && sync.enabled && t('sync_needs_licence'),
    !sync.enabled && t('sync_off'),
  ].filter(Boolean).join(' ');

  const status = license ? licenceStatus(license, t) : null;
  const syncNow = () => void act('sync-now', { action: 'sync-now' }, t('synced'));
  const expired = license?.validity === 'expired';

  return (
    <div>
      {header}

      <div className="space-y-8">
        {pending && (
          <LicenseQuestionView
            question={pending.question}
            codeUsed={pending.codeUsed}
            className="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-4"
            actions={(
              <>
                <Button type="button" size="sm" className="gap-2" disabled={working} onClick={() => void install(pending.body.action === 'activate' ? 'activate' : 'install', pending.body, pending.done, pending.codeUsed)}>
                  {working && <Loader2 className="h-4 w-4 animate-spin" />}
                  {t('activate')}
                </Button>
                <Button type="button" size="sm" variant="outline" disabled={working} onClick={() => setPending(null)}>
                  {tCommon('cancel')}
                </Button>
              </>
            )}
          />
        )}

        {linkCode && (
          <div
            role="group"
            aria-label={t('activate_group')}
            data-testid="license-activation-confirm"
            className="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-4"
          >
            <p className="text-sm font-medium text-foreground">
              {t.rich('activate_question', { code: linkCode, mono: (chunks) => <span className="font-mono break-all">{chunks}</span> })}
            </p>
            <p className="text-xs text-muted-foreground">
              {t('activate_sends', { host: hostOf(serverUrl) })}
              {license && ` ${t('activate_replaces')}`}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" className="gap-2" disabled={working} onClick={() => void activateFromLink()}>
                {busy === 'activate' && <Loader2 className="h-4 w-4 animate-spin" />}
                {t('activate')}
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={working} onClick={cancelLink}>
                {tCommon('cancel')}
              </Button>
            </div>
          </div>
        )}

        <SettingsSection id="licence" title={nav.section('license', 'licence')}>
          {data.settingsDamaged && (
            <ConfigNote tone="warning">{t('settings_damaged')}</ConfigNote>
          )}
          {!license && (
            <>
              <ConfigNote>
                {t('free_note')}{' '}
                <ExternalTextLink href={DOCS_URL}>{t('free_note_link')}</ExternalTextLink>
              </ConfigNote>
              {data.invalid && data.invalidReason === 'bwl1-retired' && !sync.enabled && (
                <ConfigNote tone="warning">{t('retired_upload')}</ConfigNote>
              )}
              {data.invalid && data.invalidReason === 'bwl1-retired' && sync.enabled && (
                <ConfigNote tone="warning">
                  {t.rich('retired_sync', {
                    sync: (chunks) => <button type="button" className="underline" disabled={working} onClick={syncNow}>{chunks}</button>,
                  })}
                </ConfigNote>
              )}
              {data.invalid && data.invalidReason !== 'bwl1-retired' && ask.place('note', (
                <ConfigNote tone="warning">
                  {t.rich('invalid', {
                    remove: (chunks) => <button type="button" className="underline" disabled={working} onClick={() => void remove('note')}>{chunks}</button>,
                  })}
                </ConfigNote>
              ))}
              {links && (
                <SettingItem
                  label={t('get_licence')}
                  description={t('get_licence_description')}
                >
                  <AdminButtonLink href={buyUrl(serverUrl, users.total)} external target="_blank" rel="noreferrer">
                    {t('get_licence')} <ExternalLink className="h-3.5 w-3.5" />
                  </AdminButtonLink>
                </SettingItem>
              )}
              <SettingItem
                label={t('licence_file')}
                description={t('licence_file_description')}
              >
                {uploadButton(t('upload'))}
              </SettingItem>
              <SettingItem
                label={t('activation_code')}
                description={mayContact ? t('activation_code_description') : t('activation_code_offline')}
              >
                <form
                  className="flex w-full flex-wrap items-center gap-2 sm:w-auto"
                  onSubmit={(event) => { event.preventDefault(); void activate(code); }}
                >
                  <input
                    type="text"
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                    placeholder="BW-XXXX-XXXX-XXXX"
                    aria-label={t('activation_code')}
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    maxLength={48}
                    disabled={!mayContact || working}
                    className={cn(inputClass, 'min-w-0 flex-1 font-mono uppercase placeholder:normal-case sm:w-56 sm:flex-none')}
                  />
                  <Button type="submit" size="sm" variant="outline" className="gap-2" disabled={!mayContact || working || !code.trim()}>
                    {busy === 'activate' && <Loader2 className="h-4 w-4 animate-spin" />}
                    {t('activate')}
                  </Button>
                </form>
              </SettingItem>
            </>
          )}

          {license && status && (
            <>
              {expired && (
                <ConfigNote tone="warning">
                  {t('expired_note', { date: formatDay(license.validUntil) })}{' '}
                  {sync.enabled ? t('expired_sync') : t('expired_upload')}
                </ConfigNote>
              )}
              {license.validity === 'not-yet-valid' && (
                <ConfigNote>{t('starts_on', { date: formatDay(license.validFrom) })}</ConfigNote>
              )}
              {license.cancelled && !expired && (
                <ConfigNote>{t('cancelled_note', { date: formatDay(license.validUntil) })}</ConfigNote>
              )}
              <SettingItem label={t('customer')}>
                <span className="text-sm text-foreground">{license.customer}</span>
              </SettingItem>
              <SettingItem label={t('plan')}>
                <span className="text-sm text-foreground capitalize">{license.plan}</span>
              </SettingItem>
              <SettingItem label={t('licence_id')}>
                <span className="text-sm font-mono text-foreground break-all">{license.id}</span>
              </SettingItem>
              <SettingItem label={t('status')}>
                <div className="flex flex-wrap items-center gap-1.5" data-testid="license-status">
                  <Badge tone={status.tone}>{status.label}</Badge>
                  {license.testKey && (
                    <Badge tone="warning" icon={<AlertTriangle className="h-3 w-3" />} title={t('test_key_title', { variable: 'BULWARK_LICENSE_PUBLIC_KEYS' })}>
                      {t('test_key')}
                    </Badge>
                  )}
                </div>
              </SettingItem>
              <SettingItem label={t('valid_until')}>
                <span className="text-sm text-foreground">{formatDay(license.validUntil)}</span>
              </SettingItem>
              <SettingItem label={t('includes')}>
                {license.entitlements.length === 0 ? (
                  <span className="text-sm text-muted-foreground">-</span>
                ) : (
                  <ul className="space-y-0.5 text-sm text-foreground sm:text-end" data-testid="license-entitlements">
                    {license.entitlements.map((entitlement) => (
                      <li key={entitlement}>{Object.hasOwn(ENTITLEMENT_KEYS, entitlement) ? t(ENTITLEMENT_KEYS[entitlement]) : entitlement}</li>
                    ))}
                  </ul>
                )}
              </SettingItem>
              <SettingItem
                label={t('licensed_for')}
                description={license.hostCovered ? undefined : t('host_not_covered')}
              >
                {license.hosts.length === 0 ? (
                  <span className="text-sm text-foreground">{t('any_address')}</span>
                ) : (
                  <div className="space-y-1 sm:text-end">
                    <ul className="space-y-0.5 text-sm font-mono text-foreground break-all">
                      {license.hosts.map((host) => <li key={host}>{host}</li>)}
                    </ul>
                    {!license.hostCovered && (
                      <Badge tone="warning" icon={<AlertTriangle className="h-3 w-3" />}>{t('host_not_listed')}</Badge>
                    )}
                  </div>
                )}
              </SettingItem>
              {ask.place('actions', <div className="flex flex-wrap gap-2 pt-1">
                {uploadButton(t('replace'))}
                {manageLink}
                <Button type="button" size="sm" variant="outline" className="gap-2" disabled={working} onClick={() => void remove('actions')}>
                  {busy === 'remove' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                  {t('remove')}
                </Button>
              </div>)}
            </>
          )}
        </SettingsSection>

        <SettingsSection
          id="users"
          title={nav.section('license', 'users')}
          description={t('users_description')}
        >
          <SettingItem
            label={t('users_active_90')}
            description={license && users.seats === null ? t('users_not_counted') : undefined}
          >
            <span className="text-sm font-mono text-foreground" data-testid="license-users">
              {users.seats === null ? users.total : t('users_of', { total: String(users.total), seats: String(users.seats) })}
            </span>
          </SettingItem>
          <SettingItem label={t('users_active_7')}>
            <span className="text-sm font-mono text-foreground">{users.active7d}</span>
          </SettingItem>
          {users.over > 0 && (
            <ConfigNote tone="warning">
              <span data-testid="license-users-over">{t('users_over', { count: users.over })}</span>{' '}
              {links && <ExternalTextLink href={accountUrl}>{t('manage')}</ExternalTextLink>}
            </ConfigNote>
          )}
        </SettingsSection>

        <SettingsSection
          id="sync"
          title={nav.section('license', 'sync')}
          description={t('sync_description')}
        >
          <SettingItem label={t('sync_label')} description={syncDescription}>
            <ToggleSwitch
              checked={sync.enabled}
              disabled={syncLocked || working}
              onChange={(checked) => void act(
                'set-sync',
                { action: 'set-sync', enabled: checked },
                checked ? t('sync_switched_on') : t('sync_switched_off'),
              )}
            />
          </SettingItem>
          {license && (
            <SettingItem
              label={t('last_sync')}
              description={sync.lastSyncOk === false && sync.lastSyncError ? t('last_sync_failed', { error: sync.lastSyncError }) : undefined}
            >
              <div className="flex flex-wrap items-center gap-1.5" data-testid="license-last-sync">
                <span className="text-sm text-foreground">{capitalized(timeAgo(sync.lastSyncAt, tTime))}</span>
                {sync.lastSyncOk === true && <Badge tone="success">{t('sync_ok')}</Badge>}
                {sync.lastSyncOk === false && <Badge tone="danger">{t('sync_failed')}</Badge>}
              </div>
            </SettingItem>
          )}
          {license && sync.enabled && (
            <SettingItem label={t('next_sync')}>
              <span className="text-sm text-foreground">{nextRun(sync.nextScheduledAt, tTime)}</span>
            </SettingItem>
          )}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">{t('what_is_sent')}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t('what_is_sent_description')}</p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0 gap-2 self-start"
              disabled={working || !(license || data.invalidReason === 'bwl1-retired') || !sync.enabled}
              onClick={syncNow}
            >
              {busy === 'sync-now' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              {t('sync_now')}
            </Button>
          </div>
          {/* One click away instead of a page-long block of JSON. */}
          <details className="group">
            <summary className="cursor-pointer text-sm font-medium text-primary hover:underline">
              <span className="group-open:hidden">{t('show_report')}</span>
              <span className="hidden group-open:inline">{t('hide_report')}</span>
            </summary>
            <pre data-testid="license-report-preview" className="mt-2 text-xs bg-muted/50 rounded-md p-3 overflow-x-auto max-h-96">
              {JSON.stringify(data.reportPreview, null, 2)}
            </pre>
          </details>
        </SettingsSection>

        {notices.length > 0 && (
          <SettingsSection id="notices" title={nav.section('license', 'notices')} description={t('notices_description')}>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {notices.map((notice) => (
                <li key={notice.id} className="space-y-1 px-4 py-3" data-testid="license-notice">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    {notice.kind === 'security-release' && <Badge tone="warning">{t('security_release')}</Badge>}
                    {notice.date && <span className="text-xs text-muted-foreground">{formatDay(notice.date, true)}</span>}
                  </div>
                  <p className="text-sm text-foreground wrap-anywhere">{notice.text}</p>
                  {notice.url && (
                    <p className="text-xs text-muted-foreground">
                      <ExternalTextLink href={notice.url}>{t('more')}</ExternalTextLink>
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </SettingsSection>
        )}

        <SettingsSection id="support" title={nav.section('license', 'support')}>
          {sent && (
            <ConfigNote>
              <span data-testid="license-support-sent">
                {t.rich('support_request_sent', {
                  reference: sent.reference,
                  address: sent.replyTo,
                  strong: (chunks) => <strong className="font-mono">{chunks}</strong>,
                })}
              </span>
            </ConfigNote>
          )}
          {!license || !license.entitlements.includes('support') ? (
            <p className="text-sm text-muted-foreground">
              {t('support_needs_licence')}{' '}
              <ExternalTextLink href={DOCS_URL}>{t('support_needs_licence_link')}</ExternalTextLink>
            </p>
          ) : !mayContact ? (
            <p className="text-sm text-muted-foreground">{t('support_offline')}</p>
          ) : (
            <form className="space-y-4" onSubmit={(event) => void sendSupport(event)}>
              <div>
                <label htmlFor={`${formId}-subject`} className="mb-1 block text-sm font-medium text-foreground">{t('subject')}</label>
                <input
                  id={`${formId}-subject`}
                  type="text"
                  required
                  maxLength={200}
                  value={support.subject}
                  onChange={(event) => setSupport((current) => ({ ...current, subject: event.target.value }))}
                  className={cn(inputClass, 'w-full')}
                />
              </div>
              <div>
                <label htmlFor={`${formId}-message`} className="mb-1 block text-sm font-medium text-foreground">{t('message')}</label>
                <textarea
                  id={`${formId}-message`}
                  required
                  rows={6}
                  maxLength={10_000}
                  dir="auto"
                  value={support.message}
                  onChange={(event) => setSupport((current) => ({ ...current, message: event.target.value }))}
                  className={cn(inputClass, 'h-auto w-full py-2')}
                />
              </div>
              <div>
                <label htmlFor={`${formId}-reply`} className="mb-1 block text-sm font-medium text-foreground">{t('reply_to')}</label>
                <input
                  id={`${formId}-reply`}
                  type="email"
                  required
                  maxLength={254}
                  autoComplete="email"
                  placeholder="you@example.org"
                  value={support.replyTo}
                  onChange={(event) => setSupport((current) => ({ ...current, replyTo: event.target.value }))}
                  className={cn(inputClass, 'w-full sm:w-80')}
                />
              </div>
              <label className="flex cursor-pointer items-start gap-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  className="mt-0.5 rounded border-input"
                  checked={support.includeDiagnostics}
                  onChange={(event) => setSupport((current) => ({ ...current, includeDiagnostics: event.target.checked }))}
                />
                <span>
                  {t('diagnostics')}
                  <span className="block text-xs text-muted-foreground">{t('diagnostics_description')}</span>
                </span>
              </label>
              <Button
                type="submit"
                size="sm"
                className="gap-2"
                disabled={working || !support.subject.trim() || !support.message.trim() || !support.replyTo.trim()}
              >
                {busy === 'support' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                {t('send_request')}
              </Button>
            </form>
          )}
        </SettingsSection>
      </div>

      {ask.fallback}
    </div>
  );
}
