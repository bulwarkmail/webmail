'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Trash2, X } from '@/components/icons';
import { AdminList, AdminListRow } from '@/components/admin/list';
import { Badge } from '@/components/admin/badge';
import { SettingsSection } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useAskInPlace } from '@/components/ui/ask-in-place';
import { apiFetch } from '@/lib/browser-navigation';
import type { DeviceView } from '@/lib/devices/types';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { useLatestRequest } from '@/hooks/use-latest-request';

const PAGE_SIZE = 100;

type Pending =
  | { kind: 'device'; device: DeviceView }
  | { kind: 'user'; userKey: string; user: string; count: number };

type Translate = (key: string, values?: Record<string, string | number>) => string;

/** What went wrong, worded when it is shown (admin.org.device_registry). */
interface PanelError {
  key: 'load_failed' | 'action_failed';
  detail: string;
}

function when(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : '';
}

/**
 * Browsers with offline mode on and desktop apps. A wipe waits for the device's
 * next contact, and the row says so until the device confirms. Its own section,
 * with no draft and no save bar: each action happens when it's confirmed.
 */
export function DeviceRegistryPanel() {
  const nav = useAdminNavText();
  const t = useTranslations('admin.org.device_registry');
  const tCommon = useTranslations('common');
  const tCalendar = useTranslations('calendar');
  const [devices, setDevices] = useState<DeviceView[] | null>(null);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [error, setError] = useState<PanelError | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const ask = useAskInPlace();

  // Only the list of the page and search on screen is shown, also when an
  // action's reload from an earlier page finishes after it.
  const beginLoad = useLatestRequest(`${offset}|${search}`);
  const load = useCallback(async () => {
    const current = beginLoad(`${offset}|${search}`);
    // Asked from a screen that is gone (an action's follow-up): nothing to show.
    if (!current()) return;
    try {
      const params = new URLSearchParams({ offset: String(offset), limit: String(PAGE_SIZE) });
      if (search) params.set('q', search);
      const res = await apiFetch(`/api/admin/devices?${params}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as { devices: DeviceView[]; total: number };
      if (!current()) return;
      // The last device of a later page is gone: go back to the last page there is.
      if (offset > 0 && offset >= data.total) {
        setOffset(Math.max(0, Math.ceil(data.total / PAGE_SIZE) - 1) * PAGE_SIZE);
        return;
      }
      setDevices(data.devices);
      setTotal(data.total);
      setError(null);
    } catch (e) {
      if (current()) setError({ key: 'load_failed', detail: (e as Error).message });
    }
  }, [offset, search, beginLoad]);

  useEffect(() => { void load(); }, [load]);

  const act = async (key: string, body: Record<string, unknown>) => {
    setBusy(key);
    try {
      const res = await apiFetch('/api/admin/devices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await load();
    } catch (e) {
      setError({ key: 'action_failed', detail: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const groups = useMemo(() => {
    const byUser = new Map<string, DeviceView[]>();
    for (const device of devices ?? []) {
      const rows = byUser.get(device.userKey) ?? [];
      rows.push(device);
      byUser.set(device.userKey, rows);
    }
    return [...byUser.entries()].map(([userKey, rows]) => ({
      userKey,
      user: rows[0].user,
      server: rows[0].server,
      rows: [...rows].sort((a, b) => b.lastSeen.localeCompare(a.lastSeen)),
    }));
  }, [devices]);

  const confirmPending = () => {
    if (!pending) return;
    setPending(null);
    if (pending.kind === 'device') void act(pending.device.id, { action: 'wipe', id: pending.device.id });
    else void act(pending.userKey, { action: 'wipe-user', userKey: pending.userKey });
  };

  const forget = async (device: DeviceView) => {
    const ok = await ask.confirm({
      at: device.id,
      title: t('forget_title'),
      message: forgetMessage(t, device),
      confirmText: t('forget'),
      variant: 'destructive',
    });
    if (ok) await act(device.id, { action: 'forget', id: device.id });
  };

  return (
    <SettingsSection
      id="registered"
      title={nav.section('org-devices', 'registered')}
      description={t('description')}
    >
      <form
        className="flex flex-wrap items-center gap-2 pb-3"
        onSubmit={(event) => { event.preventDefault(); setOffset(0); setSearch(query.trim()); }}
      >
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('search_placeholder')}
          aria-label={t('search_placeholder')}
          className="h-8 min-w-48 flex-1 rounded-md border border-input bg-background px-2 text-sm"
          data-testid="devices-search"
        />
        <Button type="submit" variant="outline" size="sm" className="h-8 text-xs">{tCommon('search')}</Button>
      </form>
      {error && <p className="pb-3 text-sm text-destructive" role="alert">{t(error.key, { error: error.detail })}</p>}
      {devices !== null && devices.length === 0 && (
        <p className="py-3 text-sm text-muted-foreground" data-testid="devices-empty">
          {search ? t('empty_search') : t('empty')}
        </p>
      )}
      <div className="space-y-4">
        {groups.map((group) => {
          const wipeable = group.rows.filter((device) => !device.wipe && !device.wipedAt);
          return (
            <div key={group.userKey} data-testid="devices-user" data-user={group.user}>
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
                <p className="min-w-0 text-sm font-medium text-foreground [overflow-wrap:anywhere]">
                  {group.user}
                  <span className="ms-2 text-xs font-normal text-muted-foreground">{group.server}</span>
                </p>
                {wipeable.length > 1 && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 gap-1.5 text-xs"
                    disabled={busy === group.userKey}
                    onClick={() => setPending({ kind: 'user', userKey: group.userKey, user: group.user, count: wipeable.length })}
                    data-testid="devices-wipe-user"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> {t('wipe_all', { count: wipeable.length })}
                  </Button>
                )}
              </div>
              <AdminList>
                {group.rows.map((device) => (
                  <div key={device.id}>{ask.place(device.id, <AdminListRow
                    data-testid="device-row"
                    title={device.platform || t('unknown_device')}
                    titleExtra={device.wipe
                      ? <Badge tone="warning">{t('wipe_waiting')}</Badge>
                      : device.wipedAt
                        ? <Badge tone="muted">{t('wiped')}</Badge>
                        : null}
                    description={device.wipe
                      ? t('wipe_asked', { when: when(device.wipe.requestedAt) })
                      : device.wipedAt
                        ? device.wipeReason && device.wipeReason !== 'admin'
                          ? t('wiped_at_reason', { when: when(device.wipedAt), reason: wipeReasonLabel(t, device.wipeReason) })
                          : t('wiped_at', { when: when(device.wipedAt) })
                        : undefined}
                    meta={device.appVersion
                      ? t('meta_version', { version: device.appVersion, lastSeen: when(device.lastSeen), firstSeen: when(device.firstSeen) })
                      : t('meta', { lastSeen: when(device.lastSeen), firstSeen: when(device.firstSeen) })}
                    control={(
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        {!device.wipe && !device.wipedAt && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-8 gap-1.5 text-xs"
                            disabled={busy === device.id}
                            onClick={() => setPending({ kind: 'device', device })}
                            data-testid="device-wipe"
                          >
                            <Trash2 className="h-3.5 w-3.5" /> {t('wipe')}
                          </Button>
                        )}
                        {device.wipe && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-8 gap-1.5 text-xs"
                            disabled={busy === device.id}
                            onClick={() => { void act(device.id, { action: 'cancel', id: device.id }); }}
                            data-testid="device-cancel"
                          >
                            <X className="h-3.5 w-3.5" /> {t('take_back')}
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-8 text-xs text-muted-foreground"
                          disabled={busy === device.id}
                          onClick={() => void forget(device)}
                          data-testid="device-forget"
                        >
                          {t('forget')}
                        </Button>
                      </div>
                    )}
                  />, 'rounded-lg px-4 py-3')}</div>
                ))}
              </AdminList>
            </div>
          );
        })}
      </div>
      {total > PAGE_SIZE && (
        <div className="flex items-center justify-between gap-2 pt-3 text-xs text-muted-foreground">
          <span>{t('range', { from: offset + 1, to: Math.min(offset + PAGE_SIZE, total), total })}</span>
          <span className="flex gap-2">
            <Button type="button" variant="outline" size="sm" className="h-8 text-xs" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>{tCalendar('nav_prev')}</Button>
            <Button type="button" variant="outline" size="sm" className="h-8 text-xs" disabled={offset + PAGE_SIZE >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>{tCalendar('nav_next')}</Button>
          </span>
        </div>
      )}
      <ConfirmDialog
        isOpen={pending !== null}
        onClose={() => setPending(null)}
        onConfirm={confirmPending}
        title={t('wipe_title')}
        message={confirmMessage(t, pending)}
        confirmText={t('wipe')}
        variant="destructive"
      />
      {ask.fallback}
    </SettingsSection>
  );
}

function wipeReasonLabel(t: Translate, reason: NonNullable<DeviceView['wipeReason']>): string {
  switch (reason) {
    case 'user': return t('reason_user');
    case 'rejected': return t('reason_rejected');
    case 'session': return t('reason_session');
    default: return reason;
  }
}

function confirmMessage(t: Translate, pending: Pending | null): string {
  if (!pending) return '';
  const consequences = t('consequences');
  if (pending.kind === 'user') return t('confirm_user', { count: pending.count, user: pending.user, consequences });
  const { platform, user } = pending.device;
  return platform
    ? t('confirm_device', { device: platform, user, consequences })
    : t('confirm_this_device', { user, consequences });
}

function forgetMessage(t: Translate, { platform, user, wipe }: DeviceView): string {
  if (wipe) {
    return platform ? t('forget_waiting_named', { device: platform, user }) : t('forget_waiting_unnamed', { user });
  }
  return platform ? t('forget_named', { device: platform, user }) : t('forget_unnamed', { user });
}
