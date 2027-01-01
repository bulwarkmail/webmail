'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus, ChevronDown, ChevronRight, X } from '@/components/icons';
import type { JmapServerEntry } from '@/lib/admin/jmap-servers';
import { formatDomainList, oauthClientOf, rowToServerEntry, type JmapServerRow } from '@/lib/admin/jmap-server-rows';
import { Button } from '@/components/ui/button';
import { inputClass, RevertButton, SourceBadge } from '@/components/admin/config-items';
import { ToggleSwitch } from '@/components/settings/settings-section';
import { cn } from '@/lib/cn';
import type { TokenAuthMethod } from '@/lib/oauth/client-auth';

interface Props {
  value: JmapServerEntry[];
  source?: string;
  onChange: (next: JmapServerEntry[]) => void;
  onRevert: () => void;
}

interface RowDraft extends JmapServerRow {
  /** Where Bulwark's server reaches this server (#1294); empty uses the URL. */
  internalUrl: string;
  oauthClientId: string;
  oauthIssuerUrl: string;
  oauthClientSecret: string;
  /** The server holds a secret the dashboard is not shown; an empty field keeps it for the client it was saved with. */
  hasClientSecret: boolean;
  savedClient: string;
  /** As saved: the global secret isn't this server's, and it has none. Unknown while the client is edited. */
  needsClientSecret: boolean;
  oauthTokenAuthMethod: TokenAuthMethod;
  oauthButtonLabel: string;
  oauthEndSessionUrl: string;
  oauthExpanded: boolean;
  /** Its superusers may open the admin dashboard without the admin password. */
  adminAccess: boolean;
  /** Only as an extra account next to a sign-in elsewhere (#1687). */
  extraAccountOnly: boolean;
}

function entryToDraft(e: JmapServerEntry): RowDraft {
  const hasClientSecret = !!(e.oauth?.hasClientSecret || e.oauth?.clientSecret);
  return {
    id: e.id,
    label: e.label,
    url: e.url,
    domains: formatDomainList(e.domains),
    internalUrl: e.internalUrl ?? '',
    oauthClientId: e.oauth?.clientId ?? '',
    oauthIssuerUrl: e.oauth?.issuerUrl ?? '',
    oauthClientSecret: '',
    hasClientSecret,
    savedClient: oauthClientOf({ ...e.oauth, url: e.url }),
    needsClientSecret: e.oauth?.needsClientSecret === true,
    oauthTokenAuthMethod: e.oauth?.tokenAuthMethod ?? 'auto',
    oauthButtonLabel: e.oauth?.buttonLabel ?? '',
    oauthEndSessionUrl: e.oauth?.endSessionUrl ?? '',
    oauthExpanded: !!(e.oauth && (e.oauth.clientId || e.oauth.issuerUrl || hasClientSecret || e.oauth.tokenAuthMethod || e.oauth.endSessionUrl)),
    adminAccess: e.adminAccess === true,
    extraAccountOnly: e.extraAccountOnly === true,
  };
}

const clientOf = (d: RowDraft) => oauthClientOf({ url: d.url, clientId: d.oauthClientId, issuerUrl: d.oauthIssuerUrl });

/** The stored secret goes with this save: it was for another client or provider. */
const losesClientSecret = (d: RowDraft) => d.hasClientSecret && !d.oauthClientSecret && clientOf(d) !== d.savedClient;

function draftToEntry(d: RowDraft): JmapServerEntry | null {
  const base = rowToServerEntry(d);
  if (!base) return null;
  const clientId = d.oauthClientId.trim();
  const issuerUrl = d.oauthIssuerUrl.trim().replace(/\/+$/, '');
  const clientSecret = d.oauthClientSecret;
  const tokenAuthMethod = d.oauthTokenAuthMethod === 'auto' ? undefined : d.oauthTokenAuthMethod;
  const buttonLabel = d.oauthButtonLabel.trim();
  const endSessionUrl = d.oauthEndSessionUrl.trim();
  const internalUrl = d.internalUrl.trim().replace(/\/+$/, '');
  // A typed secret replaces the stored one; an empty field keeps it (the
  // server fills it back in), and the flag keeps the block alive so the
  // server knows there is still an OAuth client here.
  const oauth = clientId || issuerUrl || clientSecret || tokenAuthMethod || endSessionUrl || d.hasClientSecret
    ? {
        ...(clientId ? { clientId } : {}),
        ...(issuerUrl ? { issuerUrl } : {}),
        ...(clientSecret ? { clientSecret } : d.hasClientSecret ? { hasClientSecret: true } : {}),
        ...(tokenAuthMethod ? { tokenAuthMethod } : {}),
        ...(buttonLabel ? { buttonLabel } : {}),
        ...(endSessionUrl ? { endSessionUrl } : {}),
      }
    : undefined;
  return {
    ...base,
    ...(internalUrl ? { internalUrl } : {}),
    ...(oauth ? { oauth } : {}),
    ...(d.adminAccess ? { adminAccess: true } : {}),
    ...(d.extraAccountOnly ? { extraAccountOnly: true } : {}),
  };
}

function emptyDraft(): RowDraft {
  return {
    id: '',
    label: '',
    url: '',
    domains: '',
    internalUrl: '',
    oauthClientId: '',
    oauthIssuerUrl: '',
    oauthClientSecret: '',
    hasClientSecret: false,
    savedClient: '',
    needsClientSecret: false,
    oauthTokenAuthMethod: 'auto',
    oauthButtonLabel: '',
    oauthEndSessionUrl: '',
    oauthExpanded: false,
    adminAccess: false,
    extraAccountOnly: false,
  };
}

const fieldLabelClass = 'block text-2xs font-medium text-muted-foreground mb-1';
const fieldClass = cn(inputClass, 'w-full');

export function JmapServersSection({ value, source, onChange, onRevert }: Props) {
  const tAdminAccess = useTranslations('admin_access');
  const t = useTranslations('admin.servers');
  const tAuth = useTranslations('admin.auth');
  const [drafts, setDrafts] = useState<RowDraft[]>(() => value.map(entryToDraft));
  // Ids that tie each row's labels to its fields.
  const idBase = useId();
  const labelFor = (row: number) => (key: string) => `${idBase}-${row}-${key}`;
  const lastEmittedRef = useRef(value);

  // Reset only when the value changes from outside (a save, a revert, a
  // discard), not when an edit lands back on the saved value, so a row the
  // admin is still filling in stays.
  useEffect(() => {
    if (JSON.stringify(value) === JSON.stringify(lastEmittedRef.current)) return;
    lastEmittedRef.current = value;
    setDrafts(value.map(entryToDraft));
  }, [value]);

  function commit(next: RowDraft[]) {
    setDrafts(next);
    const entries = next.map(draftToEntry).filter((e): e is JmapServerEntry => e !== null);
    lastEmittedRef.current = entries;
    onChange(entries);
  }

  function update(idx: number, patch: Partial<RowDraft>) {
    commit(drafts.map((d, i) => (i === idx ? { ...d, ...patch } : d)));
  }

  function remove(idx: number) {
    commit(drafts.filter((_, i) => i !== idx));
  }

  function add() {
    setDrafts((prev) => [...prev, emptyDraft()]);
    // Don't commit yet - new row needs id+url before it counts.
  }

  const ids = new Set<string>();
  const duplicateIdx = new Set<number>();
  drafts.forEach((d, i) => {
    const id = d.id.trim();
    if (!id) return;
    if (ids.has(id)) duplicateIdx.add(i);
    ids.add(id);
  });

  return (
    <div className="space-y-3 py-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="min-w-0 sm:pe-4">
          <span className="text-sm font-medium text-foreground">{t('title')}</span>
          <p className="text-xs text-muted-foreground mt-1">
            {t.rich('intro', { code: (chunks) => <code className="text-2xs">{chunks}</code> })}
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <SourceBadge source={source} />
          {source === 'admin' && <RevertButton onClick={onRevert} />}
          <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={add}>
            <Plus className="w-3.5 h-3.5" />
            {t('add')}
          </Button>
        </div>
      </div>

      {drafts.length === 0 && (
        <div className="text-xs text-muted-foreground italic">{t('empty')}</div>
      )}

      {drafts.map((d, i) => {
        const isDuplicate = duplicateIdx.has(i);
        return (
          <div key={i} className="rounded-md border border-border bg-muted/20 p-3 space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-start">
              <div className="sm:col-span-3">
                <label htmlFor={labelFor(i)("id")} className={fieldLabelClass}>{t('id')}</label>
                <input
                  id={labelFor(i)("id")}
                  type="text"
                  value={d.id}
                  onChange={(e) => update(i, { id: e.target.value })}
                  placeholder="main"
                  className={cn(fieldClass, isDuplicate && 'border-destructive')}
                />
                {isDuplicate && <p className="text-3xs text-destructive mt-0.5">{t('duplicate_id')}</p>}
              </div>
              <div className="sm:col-span-4">
                <label htmlFor={labelFor(i)("label")} className={fieldLabelClass}>{t('label')}</label>
                <input
                  id={labelFor(i)("label")}
                  type="text"
                  value={d.label}
                  onChange={(e) => update(i, { label: e.target.value })}
                  placeholder={t('label_placeholder')}
                  className={fieldClass}
                />
              </div>
              <div className="sm:col-span-5">
                <label htmlFor={labelFor(i)("url")} className={fieldLabelClass}>{t('url')}</label>
                <div className="flex items-center gap-2">
                  <input
                    id={labelFor(i)("url")}
                    type="url"
                    value={d.url}
                    onChange={(e) => update(i, { url: e.target.value })}
                    placeholder="https://mail.example.com"
                    className={fieldClass}
                  />
                  <button
                    type="button"
                    onClick={() => remove(i)}
                    className="shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-destructive transition-colors"
                    title={t('remove')}
                    aria-label={t('remove')}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
            <div>
              <label htmlFor={labelFor(i)("domains")} className={fieldLabelClass}>
                {t('domains')}
              </label>
              <input
                id={labelFor(i)("domains")}
                type="text"
                value={d.domains}
                onChange={(e) => update(i, { domains: e.target.value })}
                placeholder="example.com, example.org"
                className={fieldClass}
              />
            </div>
            <div>
              <label htmlFor={labelFor(i)("internal-url")} className={fieldLabelClass}>
                {t('internal_url')}
              </label>
              <input
                id={labelFor(i)("internal-url")}
                type="url"
                value={d.internalUrl}
                onChange={(e) => update(i, { internalUrl: e.target.value })}
                placeholder="http://stalwart:8080"
                className={fieldClass}
              />
              <p className="mt-1 text-2xs text-muted-foreground">
                {t('internal_url_hint')}
              </p>
            </div>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <span className="block text-xs font-medium text-foreground">
                  {tAdminAccess('label')}
                </span>
                <p className="mt-0.5 text-2xs text-muted-foreground">
                  {tAdminAccess('help')}
                </p>
              </div>
              <ToggleSwitch
                checked={d.adminAccess}
                onChange={(checked) => update(i, { adminAccess: checked })}
                ariaLabel={tAdminAccess('label')}
                testId={`jmap-server-admin-access-${i}`}
              />
            </div>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <span className="block text-xs font-medium text-foreground">{t('extra_only')}</span>
                <p className="mt-0.5 text-2xs text-muted-foreground">
                  {t('extra_only_hint', { variable: 'LOGIN_GRANT_SECRET' })}
                </p>
              </div>
              <ToggleSwitch
                checked={d.extraAccountOnly}
                onChange={(checked) => update(i, { extraAccountOnly: checked })}
                ariaLabel={t('extra_only')}
                testId={`jmap-server-extra-only-${i}`}
              />
            </div>
            <button
              onClick={() => update(i, { oauthExpanded: !d.oauthExpanded })}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              type="button"
            >
              {d.oauthExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              {t('oauth')}
            </button>
            {d.oauthExpanded && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 ps-4 border-s border-border">
                <div>
                  <label htmlFor={labelFor(i)("oauth-client-id")} className={fieldLabelClass}>{t('oauth_client_id')}</label>
                  <input
                    id={labelFor(i)("oauth-client-id")}
                    type="text"
                    value={d.oauthClientId}
                    onChange={(e) => update(i, { oauthClientId: e.target.value, needsClientSecret: false })}
                    className={fieldClass}
                  />
                </div>
                <div>
                  <label htmlFor={labelFor(i)("oauth-issuer")} className={fieldLabelClass}>{t('oauth_issuer')}</label>
                  <input
                    id={labelFor(i)("oauth-issuer")}
                    type="url"
                    value={d.oauthIssuerUrl}
                    onChange={(e) => update(i, { oauthIssuerUrl: e.target.value, needsClientSecret: false })}
                    placeholder="https://auth.example.com"
                    className={fieldClass}
                  />
                </div>
                <div>
                  <label htmlFor={labelFor(i)("oauth-secret")} className={fieldLabelClass}>{t('oauth_secret')}</label>
                  <input
                    id={labelFor(i)("oauth-secret")}
                    type="password"
                    value={d.oauthClientSecret}
                    onChange={(e) => update(i, { oauthClientSecret: e.target.value })}
                    placeholder={d.hasClientSecret && clientOf(d) === d.savedClient ? `••••••••  ${tAuth('secret_saved')}` : undefined}
                    aria-describedby={d.needsClientSecret || losesClientSecret(d) ? labelFor(i)("oauth-secret-needed") : undefined}
                    className={fieldClass}
                  />
                  {(d.needsClientSecret || losesClientSecret(d)) && (
                    <p id={labelFor(i)("oauth-secret-needed")} className="mt-1 text-2xs text-amber-700 dark:text-amber-400">
                      {t(losesClientSecret(d) ? 'oauth_secret_again' : 'oauth_secret_needed')}
                    </p>
                  )}
                </div>
                <div className="sm:col-span-3">
                  <label htmlFor={labelFor(i)("oauth-secret-method")} className={fieldLabelClass}>{tAuth('secret_method')}</label>
                  <select
                    id={labelFor(i)("oauth-secret-method")}
                    value={d.oauthTokenAuthMethod}
                    onChange={(e) => update(i, { oauthTokenAuthMethod: e.target.value as TokenAuthMethod })}
                    className={cn(fieldClass, 'cursor-pointer')}
                  >
                    <option value="auto">{tAuth('secret_auto')}</option>
                    <option value="client_secret_basic">{tAuth('secret_header', { method: 'client_secret_basic' })}</option>
                    <option value="client_secret_post">{tAuth('secret_body', { method: 'client_secret_post' })}</option>
                  </select>
                </div>
                <div className="sm:col-span-3">
                  <label htmlFor={labelFor(i)("oauth-button")} className={fieldLabelClass}>{t('button_label')}</label>
                  <input
                    id={labelFor(i)("oauth-button")}
                    type="text"
                    value={d.oauthButtonLabel}
                    onChange={(e) => update(i, { oauthButtonLabel: e.target.value })}
                    placeholder={t('button_placeholder')}
                    maxLength={64}
                    className={fieldClass}
                  />
                  <p className="mt-1 text-2xs text-muted-foreground">
                    {t('button_hint')}
                  </p>
                </div>
                <div className="sm:col-span-3">
                  <label htmlFor={labelFor(i)("logout-url")} className={fieldLabelClass}>{tAuth('logout_url')}</label>
                  <input
                    id={labelFor(i)("logout-url")}
                    type="url"
                    value={d.oauthEndSessionUrl}
                    onChange={(e) => update(i, { oauthEndSessionUrl: e.target.value })}
                    placeholder="https://auth.example.com/logout"
                    className={fieldClass}
                  />
                  <p className="mt-1 text-2xs text-muted-foreground">
                    {t('logout_hint', { endpoint: 'end_session_endpoint' })}
                  </p>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
