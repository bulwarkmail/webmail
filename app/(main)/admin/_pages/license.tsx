'use client';

import { useEffect, useId, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import { AlertTriangle, ExternalLink, Loader2, RefreshCw, Send, Trash2, Upload } from '@/components/icons';
import { SettingsSection, SettingItem, ToggleSwitch } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { AdminPageHeader } from '@/components/admin/page-header';
import { AdminButtonLink } from '@/components/admin/button-link';
import { EmptyState } from '@/components/admin/empty-state';
import { AdminBodySkeleton } from '@/components/boot-skeleton/admin-skeleton';
import { Badge, type BadgeTone } from '@/components/admin/badge';
import { useAdminFeedback } from '@/components/admin/feedback';
import { ConfigNote, inputClass } from '@/components/admin/config-items';
import { useConfirmDialog } from '@/hooks/use-confirm-dialog';
import { adminPath } from '@/lib/admin/admin-nav';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { apiFetch, withBasePath } from '@/lib/browser-navigation';
import { EXPIRY_NOTICE_DAYS, MAX_LICENSE_TEXT_LENGTH, type InstalledLicenseView, type LicenseAdminStatus } from '@/lib/license/types';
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

const ENTITLEMENT_LABELS: Record<string, string> = {
  advisories: 'Early security notices',
  lts: 'LTS releases',
  support: 'Support with a response time',
  listing: 'Listing as a supporter',
};

const linkClass = `inline-flex items-center gap-1 ${docsLinkClass}`;

/** The time stands alone in its row here, so it starts with a capital ("Never", "Just now"). */
function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function normaliseActivationCode(raw: string | null | undefined): string | null {
  const code = (raw ?? '').trim().toUpperCase();
  return ACTIVATION_CODE.test(code) ? code : null;
}

export function licenceStatus(license: InstalledLicenseView): { label: string; tone: BadgeTone } {
  if (license.validity === 'expired') return { label: 'Expired', tone: 'danger' };
  if (license.validity === 'not-yet-valid') return { label: 'Not valid yet', tone: 'warning' };
  if (license.cancelled) return { label: 'Subscription ended', tone: 'warning' };
  if (license.daysLeft <= EXPIRY_NOTICE_DAYS && !license.renews) {
    return { label: `Ends in ${license.daysLeft} ${license.daysLeft === 1 ? 'day' : 'days'}`, tone: 'warning' };
  }
  return { label: 'Active', tone: 'success' };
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
  const url = new URL(window.location.href);
  if (!url.searchParams.has('activate')) return;
  url.searchParams.delete('activate');
  window.history.replaceState(null, '', url.toString());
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
  const [data, setData] = useState<LicenseAdminStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [code, setCode] = useState('');
  // The code of an activation link (?activate=), waiting for the admin's click.
  const [linkCode, setLinkCode] = useState<string | null>(null);
  const [support, setSupport] = useState(SUPPORT_EMPTY);
  const [sent, setSent] = useState<{ reference: string; replyTo: string } | null>(null);
  const setMessage = useAdminFeedback();
  const { dialogProps: confirmProps, confirm } = useConfirmDialog();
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
    const raw = new URLSearchParams(window.location.search).get('activate');
    if (raw === null) return;
    const fromLink = normaliseActivationCode(raw);
    if (fromLink) {
      setLinkCode(fromLink);
    } else {
      removeActivateParam();
      setMessage({ type: 'error', text: 'The activation link is not valid. Enter the code by hand.' });
    }
  }, [setMessage]);

  /** One action; the answer when it worked, null (and a toast) when it didn't. */
  async function act(name: string, body: Record<string, unknown>, done: string): Promise<Record<string, unknown> | null> {
    setBusy(name);
    setMessage(null);
    try {
      const r = await apiFetch('/api/admin/license', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const answer = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      if (!r.ok) {
        setMessage({ type: 'error', text: typeof answer.error === 'string' ? answer.error : 'The request failed.' });
        // The page may still have changed: a failed sync is on record.
        await refresh();
        return null;
      }
      setMessage({ type: 'success', text: done });
      await refresh();
      return answer;
    } catch {
      setMessage({ type: 'error', text: 'This server could not be reached.' });
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function upload(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const input = event.target;
    const file = input.files?.[0];
    // The same file can be picked again after a failure.
    input.value = '';
    if (!file) return;
    if (file.size > MAX_LICENSE_TEXT_LENGTH) {
      setMessage({ type: 'error', text: `This file is too large to be a Bulwark licence (more than ${MAX_LICENSE_TEXT_LENGTH / 1024} KB).` });
      return;
    }
    let text: string;
    try {
      text = await readText(file);
    } catch {
      setMessage({ type: 'error', text: 'The file could not be read.' });
      return;
    }
    await act('install', { action: 'install', license: text }, 'Licence installed.');
  }

  async function activate(raw: string): Promise<boolean> {
    const normalised = normaliseActivationCode(raw);
    if (!normalised) {
      setMessage({ type: 'error', text: 'This does not look like an activation code.' });
      return false;
    }
    const ok = !!(await act('activate', { action: 'activate', code: normalised }, 'Licence activated.'));
    if (ok) setCode('');
    return ok;
  }

  async function activateFromLink(): Promise<void> {
    if (!linkCode) return;
    const fromLink = linkCode;
    removeActivateParam();
    const ok = await activate(fromLink);
    setLinkCode(null);
    // Still at hand for another try after a failure that may pass.
    if (!ok) setCode(fromLink);
  }

  function cancelLink(): void {
    removeActivateParam();
    setLinkCode(null);
  }

  async function remove(): Promise<void> {
    const ok = await confirm({
      title: 'Remove this licence?',
      message: 'The licence is removed from this server and the daily sync stops. Every feature keeps working. The subscription itself is not cancelled: do that under Manage subscription.',
      confirmText: 'Remove',
      cancelText: 'Cancel',
      variant: 'destructive',
    });
    if (!ok) return;
    await act('remove', { action: 'remove' }, 'Licence removed.');
  }

  async function sendSupport(event: FormEvent): Promise<void> {
    event.preventDefault();
    const replyTo = support.replyTo.trim();
    const answer = await act('support', { action: 'support', ...support, replyTo }, 'Support request sent.');
    if (!answer) return;
    setSent({ reference: String(answer.reference ?? ''), replyTo });
    setSupport(SUPPORT_EMPTY);
  }

  const header = <AdminPageHeader title={nav.page('license')} description={nav.description('license')} />;

  if (!loading && !data) {
    return (
      <div>
        {header}
        <EmptyState
          title="Could not load the licence"
          action={<Button type="button" size="sm" onClick={() => void refresh()}>Retry</Button>}
        />
      </div>
    );
  }

  // A refresh after an action keeps the page, and with it the scroll position.
  if (!data) {
    return (
      <div>
        {header}
        <AdminBodySkeleton status="Loading" />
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
      Manage subscription <ExternalLink className="h-3.5 w-3.5" />
    </AdminButtonLink>
  );

  const syncDescription = [
    sync.source === 'env' && 'Switched off by the BULWARK_LICENSE_SYNC environment variable.',
    sync.source === 'no-third-party' && 'Off while no third-party traffic is on (Users > Security).',
    sync.source === 'file' && sync.enabled && 'Renews the licence by itself and fetches notices from Bulwark.',
    sync.source === 'file' && !license && sync.enabled && 'Nothing is sent without a licence.',
    !sync.enabled && 'Nothing is sent. Renew the licence by uploading the new file.',
  ].filter(Boolean).join(' ');

  const status = license ? licenceStatus(license) : null;
  const expired = license?.validity === 'expired';

  return (
    <div>
      {header}

      <div className="space-y-10">
        {linkCode && (
          <div
            role="group"
            aria-label="Activate a licence"
            data-testid="license-activation-confirm"
            className="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-4"
          >
            <p className="text-sm font-medium text-foreground">
              Activate the licence for code <span className="font-mono break-all">{linkCode}</span> on this server?
            </p>
            <p className="text-xs text-muted-foreground">
              This server sends the code to {hostOf(serverUrl)} and stores the licence it gets back.
              {license && ' The licence installed now is replaced.'}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" className="gap-2" disabled={working} onClick={() => void activateFromLink()}>
                {busy === 'activate' && <Loader2 className="h-4 w-4 animate-spin" />}
                Activate
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={working} onClick={cancelLink}>
                Cancel
              </Button>
            </div>
          </div>
        )}

        <SettingsSection id="licence" title={nav.section('license', 'licence')}>
          {data.settingsDamaged && (
            <ConfigNote tone="warning">
              This build of Bulwark has a broken licence setting, so it doesn't check whether old-format
              licences have run past their cut-off date. Licences keep working. Please report this to the
              Bulwark project: only a new release can fix it.
            </ConfigNote>
          )}
          {!license && (
            <>
              <ConfigNote>
                Bulwark is free software under the AGPL. Every feature works without a licence, and a
                licence never switches one off. A licence is a support subscription: depending on the
                plan it brings early security notices, the LTS releases, support with a response time
                and a listing as a supporter.{' '}
                <ExternalTextLink href={DOCS_URL}>How licences work</ExternalTextLink>
              </ConfigNote>
              {data.invalid && data.invalidReason === 'bwl1-retired' && !sync.enabled && (
                <ConfigNote tone="warning">
                  The stored licence is in a format this version of Bulwark no longer accepts. Nothing was
                  switched off. Download the current licence file from the licence portal and upload it; if
                  the portal offers only the file for older versions, update Bulwark first.
                </ConfigNote>
              )}
              {data.invalid && data.invalidReason === 'bwl1-retired' && sync.enabled && (
                <ConfigNote tone="warning">
                  The stored licence is in a format this version of Bulwark no longer accepts. Nothing was
                  switched off. The next sync replaces it with the licence in the current format, or{' '}
                  <button type="button" className="underline" disabled={working} onClick={() => void act('sync-now', { action: 'sync-now' }, 'Synced with the licence server.')}>
                    sync now
                  </button>. Without the sync, download the current licence file from the licence portal and
                  upload it; if the portal offers only the file for older versions, update Bulwark first.
                </ConfigNote>
              )}
              {data.invalid && data.invalidReason !== 'bwl1-retired' && (
                <ConfigNote tone="warning">
                  A licence is stored on this server, but it can no longer be read: it is damaged, or it
                  was signed with a key this version of Bulwark does not know. Nothing was switched off.
                  Upload the licence file again, update Bulwark, or{' '}
                  <button type="button" className="underline" disabled={working} onClick={() => void remove()}>
                    remove the stored licence
                  </button>.
                </ConfigNote>
              )}
              {links && (
                <SettingItem
                  label="Get a licence"
                  description="Opens the Bulwark shop in a new tab, with this server's address and number of users filled in."
                >
                  <AdminButtonLink href={buyUrl(serverUrl, users.total)} external target="_blank" rel="noreferrer">
                    Get a licence <ExternalLink className="h-3.5 w-3.5" />
                  </AdminButtonLink>
                </SettingItem>
              )}
              <SettingItem
                label="Licence file"
                description="The .lic file from your order or your account. Its signature is checked on this server."
              >
                {uploadButton('Upload licence file')}
              </SettingItem>
              <SettingItem
                label="Activation code"
                description={mayContact
                  ? 'The code from the shop. This server swaps it for the licence at the licence server.'
                  : 'This server does not contact the licence server. Upload the licence file instead.'}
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
                    aria-label="Activation code"
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    maxLength={48}
                    disabled={!mayContact || working}
                    className={cn(inputClass, 'min-w-0 flex-1 font-mono uppercase placeholder:normal-case sm:w-56 sm:flex-none')}
                  />
                  <Button type="submit" size="sm" variant="outline" className="gap-2" disabled={!mayContact || working || !code.trim()}>
                    {busy === 'activate' && <Loader2 className="h-4 w-4 animate-spin" />}
                    Activate
                  </Button>
                </form>
              </SettingItem>
            </>
          )}

          {license && status && (
            <>
              {expired && (
                <ConfigNote tone="warning">
                  This licence ended on {formatDay(license.validUntil)}. Nothing was switched off: every
                  feature keeps working as before. What the licence included is no longer covered until
                  it is renewed.{' '}
                  {sync.enabled
                    ? 'Once the subscription is renewed, this server picks up the new licence with the next daily sync.'
                    : 'Once the subscription is renewed, upload the new licence file here.'}
                </ConfigNote>
              )}
              {license.validity === 'not-yet-valid' && (
                <ConfigNote>This licence starts on {formatDay(license.validFrom)}.</ConfigNote>
              )}
              {license.cancelled && !expired && (
                <ConfigNote>
                  The subscription was cancelled and will not renew. The licence stays valid until{' '}
                  {formatDay(license.validUntil)}, and nothing is switched off after that either.
                </ConfigNote>
              )}
              <SettingItem label="Customer">
                <span className="text-sm text-foreground">{license.customer}</span>
              </SettingItem>
              <SettingItem label="Plan">
                <span className="text-sm text-foreground capitalize">{license.plan}</span>
              </SettingItem>
              <SettingItem label="Licence ID">
                <span className="text-sm font-mono text-foreground break-all">{license.id}</span>
              </SettingItem>
              <SettingItem label="Status">
                <div className="flex flex-wrap items-center gap-1.5" data-testid="license-status">
                  <Badge tone={status.tone}>{status.label}</Badge>
                  {license.testKey && (
                    <Badge tone="warning" icon={<AlertTriangle className="h-3 w-3" />} title="Verified with a key from BULWARK_LICENSE_PUBLIC_KEYS, not one built into Bulwark">
                      Signed by a test key
                    </Badge>
                  )}
                </div>
              </SettingItem>
              <SettingItem label="Valid until">
                <span className="text-sm text-foreground">{formatDay(license.validUntil)}</span>
              </SettingItem>
              <SettingItem label="Includes">
                {license.entitlements.length === 0 ? (
                  <span className="text-sm text-muted-foreground">-</span>
                ) : (
                  <ul className="space-y-0.5 text-sm text-foreground sm:text-end" data-testid="license-entitlements">
                    {license.entitlements.map((entitlement) => (
                      <li key={entitlement}>{ENTITLEMENT_LABELS[entitlement] ?? entitlement}</li>
                    ))}
                  </ul>
                )}
              </SettingItem>
              <SettingItem
                label="Licensed for"
                description={license.hostCovered ? undefined : 'This server is open under an address the licence does not name. Nothing is switched off; have the address added under Manage subscription.'}
              >
                {license.hosts.length === 0 ? (
                  <span className="text-sm text-foreground">Any address</span>
                ) : (
                  <div className="space-y-1 sm:text-end">
                    <ul className="space-y-0.5 text-sm font-mono text-foreground break-all">
                      {license.hosts.map((host) => <li key={host}>{host}</li>)}
                    </ul>
                    {!license.hostCovered && (
                      <Badge tone="warning" icon={<AlertTriangle className="h-3 w-3" />}>This address is not one of them</Badge>
                    )}
                  </div>
                )}
              </SettingItem>
              <div className="flex flex-wrap gap-2 pt-1">
                {uploadButton('Replace licence file')}
                {manageLink}
                <Button type="button" size="sm" variant="outline" className="gap-2" disabled={working} onClick={() => void remove()}>
                  {busy === 'remove' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                  Remove licence
                </Button>
              </div>
            </>
          )}
        </SettingsSection>

        <SettingsSection
          id="users"
          title={nav.section('license', 'users')}
          description="Accounts that signed in within the last 90 days, counted by this server. A licence is bought for this number."
        >
          <SettingItem
            label="Active users (90 days)"
            description={license && users.seats === null ? 'This plan does not count users.' : undefined}
          >
            <span className="text-sm font-mono text-foreground" data-testid="license-users">
              {users.seats === null ? users.total : `${users.total} of ${users.seats}`}
            </span>
          </SettingItem>
          <SettingItem label="Active in the last 7 days">
            <span className="text-sm font-mono text-foreground">{users.active7d}</span>
          </SettingItem>
          {users.over > 0 && (
            <ConfigNote tone="warning">
              <span data-testid="license-users-over">
                {users.over} {users.over === 1 ? 'user' : 'users'} more than the licence covers. Nothing is
                switched off and nobody is locked out. Please raise the number of users in your
                subscription.
              </span>{' '}
              {links && <ExternalTextLink href={accountUrl}>Manage subscription</ExternalTextLink>}
            </ConfigNote>
          )}
        </SettingsSection>

        <SettingsSection
          id="sync"
          title={nav.section('license', 'sync')}
          description="With a licence installed, this server contacts the licence server once a day: it hands in the licence, takes a renewed one and reports how many users it has and what it runs. This is separate from the anonymous usage stats: it is sent under your licence, with exact numbers."
        >
          <SettingItem label="Sync with the licence server once a day" description={syncDescription}>
            <ToggleSwitch
              checked={sync.enabled}
              disabled={syncLocked || working}
              onChange={(checked) => void act(
                'set-sync',
                { action: 'set-sync', enabled: checked },
                checked ? 'Daily sync switched on.' : 'Daily sync switched off.',
              )}
            />
          </SettingItem>
          {license && (
            <SettingItem
              label="Last sync"
              description={sync.lastSyncOk === false && sync.lastSyncError ? `Failed: ${sync.lastSyncError}` : undefined}
            >
              <div className="flex flex-wrap items-center gap-1.5" data-testid="license-last-sync">
                <span className="text-sm text-foreground">{capitalized(timeAgo(sync.lastSyncAt))}</span>
                {sync.lastSyncOk === true && <Badge tone="success">OK</Badge>}
                {sync.lastSyncOk === false && <Badge tone="danger">Failed</Badge>}
              </div>
            </SettingItem>
          )}
          {license && sync.enabled && (
            <SettingItem label="Next sync">
              <span className="text-sm text-foreground">{nextRun(sync.nextScheduledAt)}</span>
            </SettingItem>
          )}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">What is sent</p>
              <p className="mt-1 text-xs text-muted-foreground">
                The licence, a random id for this installation, and this report as it would go out now.
                No user names, no addresses, no mail.
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0 gap-2 self-start"
              disabled={working || !(license || data.invalidReason === 'bwl1-retired') || !sync.enabled}
              onClick={() => void act('sync-now', { action: 'sync-now' }, 'Synced with the licence server.')}
            >
              {busy === 'sync-now' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              Sync now
            </Button>
          </div>
          {/* One click away instead of a page-long block of JSON. */}
          <details className="group">
            <summary className="cursor-pointer text-sm font-medium text-primary hover:underline">
              <span className="group-open:hidden">Show the report</span>
              <span className="hidden group-open:inline">Hide the report</span>
            </summary>
            <pre data-testid="license-report-preview" className="mt-2 text-xs bg-muted/50 rounded-md p-3 overflow-x-auto max-h-96">
              {JSON.stringify(data.reportPreview, null, 2)}
            </pre>
          </details>
        </SettingsSection>

        {notices.length > 0 && (
          <SettingsSection id="notices" title={nav.section('license', 'notices')} description="From Bulwark, for licence holders.">
            <ul className="divide-y divide-border rounded-lg border border-border">
              {notices.map((notice) => (
                <li key={notice.id} className="space-y-1 px-4 py-3" data-testid="license-notice">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    {notice.kind === 'security-release' && <Badge tone="warning">Security release</Badge>}
                    {notice.date && <span className="text-xs text-muted-foreground">{formatDay(notice.date, true)}</span>}
                  </div>
                  <p className="text-sm text-foreground wrap-anywhere">{notice.text}</p>
                  {notice.url && (
                    <p className="text-xs text-muted-foreground">
                      <ExternalTextLink href={notice.url}>More</ExternalTextLink>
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
                Request sent. Reference: <strong className="font-mono">{sent.reference}</strong>. The answer
                goes to {sent.replyTo}.
              </span>
            </ConfigNote>
          )}
          {!license || !license.entitlements.includes('support') ? (
            <p className="text-sm text-muted-foreground">
              Support with a response time comes with a licence that includes it.{' '}
              <ExternalTextLink href={DOCS_URL}>About licences and support</ExternalTextLink>
            </p>
          ) : !mayContact ? (
            <p className="text-sm text-muted-foreground">
              This server does not contact the licence server, so a request cannot be sent from here.
              Write to the support address from your contract instead.
            </p>
          ) : (
            <form className="space-y-4" onSubmit={(event) => void sendSupport(event)}>
              <div>
                <label htmlFor={`${formId}-subject`} className="mb-1 block text-sm font-medium text-foreground">Subject</label>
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
                <label htmlFor={`${formId}-message`} className="mb-1 block text-sm font-medium text-foreground">Message</label>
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
                <label htmlFor={`${formId}-reply`} className="mb-1 block text-sm font-medium text-foreground">Reply to</label>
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
                  Include diagnostics
                  <span className="block text-xs text-muted-foreground">
                    The report shown under &quot;What is sent&quot; in Daily sync: version, platform, features
                    in use and user numbers.
                  </span>
                </span>
              </label>
              <Button
                type="submit"
                size="sm"
                className="gap-2"
                disabled={working || !support.subject.trim() || !support.message.trim() || !support.replyTo.trim()}
              >
                {busy === 'support' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                Send request
              </Button>
            </form>
          )}
        </SettingsSection>
      </div>

      <ConfirmDialog {...confirmProps} />
    </div>
  );
}
