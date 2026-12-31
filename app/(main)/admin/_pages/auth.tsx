'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, Wand } from '@/components/icons';
import { useConfigEditor } from './use-config-editor';
import { apiFetch, withBasePath } from '@/lib/browser-navigation';

import { useAdminUnsavedChanges } from '@/stores/admin-unsaved-store';
import { DEFAULT_OAUTH_SCOPES } from '@/lib/oauth/scopes';
import { oauthSetupSuccessMessage } from '@/lib/admin/oauth-setup-message';
import { isStalwartApiKey } from '@/lib/stalwart/api-key';
import { SettingsSection, SettingItem, SectionNav } from '@/components/settings/settings-section';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { AdminPageHeader } from '@/components/admin/page-header';
import { AdminBodySkeleton } from '@/components/boot-skeleton/admin-skeleton';
import { AdminSaveBar } from '@/components/admin/save-bar';
import { useAdminFeedback } from '@/components/admin/feedback';
import { DelegationEditor } from './delegation-editor';
import { ConfigTextItem, ConfigToggleItem, ConfigSelectItem, inputClass } from '@/components/admin/config-items';
import { cn } from '@/lib/cn';
import type { AdminAccountEntry } from '@/lib/admin/admin-accounts';
import type { JmapServerEntry } from '@/lib/admin/jmap-servers';
import { AdminAccountsSection, type AdminAccountServerOption } from './_admin-accounts-section';
import { AdminGroupsSection } from './_admin-groups-section';
import { useAdminNavText } from '@/components/admin/admin-nav-text';

// Code in the dialog's hints, styled as it was.
const code = (chunks: ReactNode) => <code>{chunks}</code>;

export function AuthPage() {
  const nav = useAdminNavText();
  const t = useTranslations('admin.auth');
  // Shared with the server settings page.
  const tServer = useTranslations('admin.settings');
  const tCommon = useTranslations('common');
  const tOrg = useTranslations('admin.org');
  const { config, setEdits, loading, saving, hasEdits, reload, handleChange, currentValue, handleSave, handleRevert } =
    useConfigEditor({ savedText: t('saved') });
  const setMessage = useAdminFeedback();
  const [configReadOnly, setConfigReadOnly] = useState(false);
  // When this panel was last signed in to (the admin session's own record).
  const [lastLogin, setLastLogin] = useState<string | null | undefined>(undefined);

  // The setup runs as the mail account signed in to this webmail. Asked again
  // on focus, since the admin signs in from another tab and comes back.
  const [setupSignIn, setSetupSignIn] = useState<{ signedIn: boolean; username?: string } | null>(null);

  useEffect(() => {
    apiFetch('/api/admin/auth')
      .then(res => (res.ok ? res.json() : null))
      .then(data => {
        setLastLogin(typeof data?.lastLogin === 'string' ? data.lastLogin : null);
        setConfigReadOnly(data?.readOnly === true);
      })
      .catch(() => {});
    const checkSignIn = () => {
      apiFetch('/api/admin/oauth/setup')
        .then(res => (res.ok ? res.json() : null))
        .then(data => { if (data) setSetupSignIn(data); })
        .catch(() => {});
    };
    checkSignIn();
    window.addEventListener('focus', checkSignIn);
    return () => window.removeEventListener('focus', checkSignIn);
  }, []);

  const [setupRunning, setSetupRunning] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupOrigin, setSetupOrigin] = useState('');
  const [setupIssuer, setSetupIssuer] = useState('');
  const [setupIssuerDiscovered, setSetupIssuerDiscovered] = useState(false);
  const setupIssuerTyped = useRef(false);
  const [setupOauthOnly, setSetupOauthOnly] = useState(false);
  const [setupFullAccess, setSetupFullAccess] = useState(false);
  // A Stalwart admin's own sign-in, asked for when no mail account is signed
  // in here or Stalwart refused the session's token (1.0.3 and later, #1611).
  // Sent with this one request and never kept beyond the open dialog.
  const [setupNeedsCredential, setSetupNeedsCredential] = useState(false);
  const [setupUsername, setSetupUsername] = useState('');
  const [setupSecret, setSetupSecret] = useState('');

  function openSetupDialog() {
    if (typeof window === 'undefined') return;
    const origin = window.location.origin;
    const jmapUrl = (currentValue('jmapServerUrl') as string | undefined)?.replace(/\/+$/, '') || '';
    const guess = jmapUrl || origin;
    setSetupOrigin(origin);
    setSetupIssuer(guess);
    setSetupIssuerDiscovered(false);
    setupIssuerTyped.current = false;
    // Stalwart's public URL can be another host than the JMAP URL; its
    // discovery document names the issuer. Replaces the guess unless the
    // admin has typed over it by then.
    apiFetch('/api/admin/oauth/setup?discover=issuer')
      .then(res => (res.ok ? res.json() : null))
      .then(data => {
        if (typeof data?.issuerUrl !== 'string' || setupIssuerTyped.current) return;
        setSetupIssuer(data.issuerUrl);
        setSetupIssuerDiscovered(true);
      })
      .catch(() => {});
    setSetupOauthOnly(currentValue('oauthOnly') === true);
    setSetupFullAccess(false);
    setSetupNeedsCredential(setupSignIn?.signedIn === false);
    setSetupUsername(setupSignIn?.username ?? '');
    setSetupSecret('');
    setSetupOpen(true);
  }

  function closeSetupDialog() {
    setSetupSecret('');
    setSetupOpen(false);
  }

  async function handleAutoSetup() {
    setSetupRunning(true);
    try {
      const res = await apiFetch('/api/admin/oauth/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          origin: setupOrigin.trim().replace(/\/+$/, ''),
          issuerUrl: setupIssuer.trim().replace(/\/+$/, ''),
          oauthOnly: setupOauthOnly,
          fullAccess: setupFullAccess,
          ...(setupNeedsCredential && setupSecret
            ? { stalwartUsername: setupUsername.trim(), stalwartSecret: setupSecret }
            : {}),
        }),
      });
      const data = await res.json();
      if (data.needsAdminCredential) setSetupNeedsCredential(true);
      if (res.ok) {
        setMessage({ type: 'success', text: oauthSetupSuccessMessage(data, t) });
        setEdits({});
        closeSetupDialog();
        await reload();
      } else {
        const detail = data.detail ? ` (${typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail).slice(0, 200)})` : '';
        setMessage({ type: 'error', text: (data.error || t('setup_failed')) + detail });
      }
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : t('setup_failed') });
    } finally {
      setSetupRunning(false);
    }
  }

  const setupOriginValid = /^https?:\/\/[^/]+$/.test(setupOrigin.trim().replace(/\/+$/, ''));
  const setupIssuerValid = /^https?:\/\/[^/]+$/.test(setupIssuer.trim().replace(/\/+$/, ''));
  // An API key names its account; a password needs the username with it.
  const setupCredentialReady = !setupNeedsCredential
    || (setupSecret.length > 0 && (isStalwartApiKey(setupSecret) || setupUsername.trim().length > 0));

  // The mail servers an admin account entry can be tied to.
  const adminAccountServers: AdminAccountServerOption[] = [];
  const globalServerUrl = typeof config.jmapServerUrl?.value === 'string' ? config.jmapServerUrl.value.trim() : '';
  if (globalServerUrl) adminAccountServers.push({ url: globalServerUrl, label: globalServerUrl });
  for (const server of Array.isArray(config.jmapServers?.value) ? config.jmapServers.value as JmapServerEntry[] : []) {
    if (!server?.url || adminAccountServers.some((s) => s.url === server.url)) continue;
    adminAccountServers.push({ url: server.url, label: server.label || server.url });
  }


  useAdminUnsavedChanges('auth', hasEdits);

  if (loading) {
    return (
      <div>
        <AdminPageHeader title={nav.page('auth')} />
        <AdminBodySkeleton status={tOrg('loading')} />
      </div>
    );
  }

  return (
    <div>
      <AdminPageHeader title={nav.page('auth')} />

      {/* The shared dialog: focus moved in and given back, Tab kept inside,
          Escape and an outside click close it unless setup is running. */}
      <Dialog
        isOpen={setupOpen}
        onClose={() => { if (!setupRunning) closeSetupDialog(); }}
        preventOutsideClose={setupRunning}
        showClose={!setupRunning}
        title={t('dialog_title')}
        description={t('dialog_description')}
        footer={
          <>
            <Button type="button" variant="outline" size="sm" onClick={closeSetupDialog} disabled={setupRunning}>
              {tCommon('cancel')}
            </Button>
            <Button
              type="button"
              size="sm"
              className="gap-2"
              onClick={handleAutoSetup}
              disabled={setupRunning || !setupOriginValid || !setupIssuerValid || !setupCredentialReady}
            >
              {setupRunning ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Wand className="w-4 h-4" aria-hidden="true" />}
              {setupRunning ? t('configuring') : t('configure')}
            </Button>
          </>
        }
      >
        <div className="mt-4 space-y-4 [overflow-wrap:anywhere]">
          <div>
            <label htmlFor="setup-origin" className="block text-xs font-medium text-foreground mb-1">
              {t('origin')}
            </label>
            <input
              id="setup-origin"
              type="url"
              value={setupOrigin}
              onChange={(e) => setSetupOrigin(e.target.value)}
              disabled={setupRunning}
              placeholder="https://webmail.example.com"
              className={cn(inputClass, 'w-full')}
            />
            <p className="text-2xs text-muted-foreground mt-1">
              {t.rich('origin_hint', {
                uri: `${setupOrigin.trim().replace(/\/+$/, '') || 'https://…'}${(process.env.NEXT_PUBLIC_BASE_PATH ?? '').replace(/\/+$/, '')}/<locale>/auth/callback`,
                login: '/login',
                code,
              })}
            </p>
            {!setupOriginValid && setupOrigin.length > 0 && (
              <p className="text-2xs text-destructive mt-1">{t('invalid_url')}</p>
            )}
          </div>
          <div>
            <label htmlFor="setup-issuer" className="block text-xs font-medium text-foreground mb-1">
              {t('issuer')}
            </label>
            <input
              id="setup-issuer"
              type="url"
              value={setupIssuer}
              onChange={(e) => {
                setupIssuerTyped.current = true;
                setSetupIssuerDiscovered(false);
                setSetupIssuer(e.target.value);
              }}
              disabled={setupRunning}
              placeholder="https://mail.example.com"
              className={cn(inputClass, 'w-full')}
            />
            <p className="text-2xs text-muted-foreground mt-1">
              {t.rich('issuer_hint', { path: '/.well-known/oauth-authorization-server', variable: 'OAUTH_ISSUER_URL', code })}{' '}
              {setupIssuerDiscovered ? t('issuer_discovered') : t('issuer_from_jmap')}
            </p>
            {!setupIssuerValid && setupIssuer.length > 0 && (
              <p className="text-2xs text-destructive mt-1">{t('invalid_url')}</p>
            )}
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-foreground select-none cursor-pointer">
            <input
              type="checkbox"
              checked={setupOauthOnly}
              onChange={(e) => setSetupOauthOnly(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-input"
              disabled={setupRunning}
            />
            {t('oauth_only_too')}
          </label>
          <div>
            <label className="inline-flex items-center gap-2 text-xs text-foreground select-none cursor-pointer">
              <input
                type="checkbox"
                checked={setupFullAccess}
                onChange={(e) => setSetupFullAccess(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-input"
                disabled={setupRunning}
              />
              {t('full_access')}
            </label>
            <p className="text-2xs text-muted-foreground mt-1">
              {t('full_access_hint')}
            </p>
          </div>
          {setupNeedsCredential && (
            <div className="space-y-3 rounded-md border border-border p-3">
              <div>
                <p className="text-xs font-medium text-foreground">{t('admin_sign_in')}</p>
                <p className="text-2xs text-muted-foreground mt-1">
                  {setupSignIn?.signedIn === false ? t('admin_sign_in_no_account') : t('admin_sign_in_token')}
                  {' '}{t('admin_sign_in_sent')}
                </p>
              </div>
              <div>
                <label htmlFor="setup-stalwart-username" className="block text-xs font-medium text-foreground mb-1">
                  {t('stalwart_username')}
                </label>
                <input
                  id="setup-stalwart-username"
                  type="text"
                  autoComplete="username"
                  value={setupUsername}
                  onChange={(e) => setSetupUsername(e.target.value)}
                  disabled={setupRunning}
                  placeholder="admin@example.com"
                  className={cn(inputClass, 'w-full')}
                />
              </div>
              <div>
                <label htmlFor="setup-stalwart-secret" className="block text-xs font-medium text-foreground mb-1">
                  {t('stalwart_secret')}
                </label>
                <input
                  id="setup-stalwart-secret"
                  type="password"
                  autoComplete="current-password"
                  value={setupSecret}
                  onChange={(e) => setSetupSecret(e.target.value)}
                  disabled={setupRunning}
                  className={cn(inputClass, 'w-full')}
                />
                <p className="text-2xs text-muted-foreground mt-1">
                  {t.rich('stalwart_secret_hint', { path: '/account', code })}
                </p>
              </div>
            </div>
          )}
          <p className="text-2xs text-muted-foreground">
            {t.rich('mobile_client', { client: 'bulwark-mobile', uri: 'org.bulwarkmail.mobile:/auth/callback', code })}
          </p>
        </div>
      </Dialog>

      <div className="space-y-8">
        <SectionNav />

        <SettingsSection id="oauth" title={nav.section('auth', 'oauth')} term="oauth">
          <SettingItem
            label={t('setup')}
            description={t('setup_description')}
          >
            <div className="flex flex-col items-start gap-1 sm:items-end">
              <Button type="button" size="sm" className="gap-2" onClick={openSetupDialog} disabled={setupRunning || configReadOnly}>
                {setupRunning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand className="w-4 h-4" />}
                {setupRunning ? t('configuring') : t('setup')}
              </Button>
              {configReadOnly && (
                <p className="text-xs text-destructive">
                  {t('read_only', { variable: 'ADMIN_CONFIG_READONLY' })}
                </p>
              )}
              {!configReadOnly && setupSignIn?.signedIn === false && (
                <p className="max-w-xs text-xs text-muted-foreground sm:text-end">
                  {t.rich('not_signed_in', {
                    link: (chunks) => <a href={withBasePath('/')} target="_blank" rel="noopener" className="text-primary hover:underline">{chunks}</a>,
                  })}
                </p>
              )}
              {!configReadOnly && setupSignIn?.signedIn && setupSignIn.username && (
                <p className="text-xs text-muted-foreground">{t('runs_as', { username: setupSignIn.username })}</p>
              )}
            </div>
          </SettingItem>
          <ConfigToggleItem label={tServer('enabled')} configKey="oauthEnabled" value={currentValue('oauthEnabled') as boolean} source={config.oauthEnabled?.source} onChange={handleChange} onRevert={handleRevert} />
          <ConfigToggleItem label={t('oauth_only')} description={t('oauth_only_description')} configKey="oauthOnly" value={currentValue('oauthOnly') as boolean} source={config.oauthOnly?.source} onChange={handleChange} onRevert={handleRevert} />
          <ConfigToggleItem label={t('password_fallback')} description={t('password_fallback_description')} configKey="oauthPasswordFallbackEnabled" value={currentValue('oauthPasswordFallbackEnabled') as boolean} source={config.oauthPasswordFallbackEnabled?.source} onChange={handleChange} onRevert={handleRevert} />
          <ConfigTextItem label={t('client_id')} configKey="oauthClientId" value={currentValue('oauthClientId') as string} source={config.oauthClientId?.source} onChange={handleChange} onRevert={handleRevert} />
          <ConfigTextItem label={t('client_secret')} configKey="oauthClientSecret" value={currentValue('oauthClientSecret') as string} source={config.oauthClientSecret?.source} onChange={handleChange} onRevert={handleRevert} type="password" placeholder={config.oauthClientSecret?.hasValue ? `••••••••  ${t('secret_saved')}` : undefined} />
          <ConfigSelectItem
            label={t('secret_method')}
            description={t('secret_method_description')}
            configKey="oauthTokenAuthMethod"
            value={currentValue('oauthTokenAuthMethod') as string}
            source={config.oauthTokenAuthMethod?.source}
            options={[
              { value: 'auto', label: t('secret_auto') },
              { value: 'client_secret_basic', label: t('secret_header', { method: 'client_secret_basic' }) },
              { value: 'client_secret_post', label: t('secret_body', { method: 'client_secret_post' }) },
            ]}
            onChange={handleChange}
            onRevert={handleRevert}
            advanced
          />
          <ConfigTextItem label={t('issuer_url')} configKey="oauthIssuerUrl" value={currentValue('oauthIssuerUrl') as string} source={config.oauthIssuerUrl?.source} onChange={handleChange} onRevert={handleRevert} placeholder="https://auth.example.com" />
          <ConfigToggleItem label={t('private_endpoints')} description={t('private_endpoints_description')} configKey="oauthAllowPrivateEndpoints" value={currentValue('oauthAllowPrivateEndpoints') as boolean} source={config.oauthAllowPrivateEndpoints?.source} onChange={handleChange} onRevert={handleRevert} />
          <ConfigTextItem label={t('scopes')} description={t('scopes_description', { defaults: DEFAULT_OAUTH_SCOPES, scope: 'offline_access' })} configKey="oauthScopes" value={currentValue('oauthScopes') as string} source={config.oauthScopes?.source} onChange={handleChange} onRevert={handleRevert} placeholder={DEFAULT_OAUTH_SCOPES} />
          <ConfigTextItem label={t('extra_scopes')} description={t('extra_scopes_description', { defaults: DEFAULT_OAUTH_SCOPES })} configKey="oauthExtraScopes" value={currentValue('oauthExtraScopes') as string} source={config.oauthExtraScopes?.source} onChange={handleChange} onRevert={handleRevert} placeholder="urn:ietf:params:oauth:..." />
          <ConfigTextItem label={t('resource')} description={t('resource_description')} configKey="oauthResource" value={currentValue('oauthResource') as string} source={config.oauthResource?.source} onChange={handleChange} onRevert={handleRevert} placeholder="https://mail.example.com" />
        </SettingsSection>

        <SettingsSection id="sso" title={nav.section('auth', 'sso')}>
          <ConfigToggleItem label={t('auto_sso')} description={t('auto_sso_description')} configKey="autoSsoEnabled" value={currentValue('autoSsoEnabled') as boolean} source={config.autoSsoEnabled?.source} onChange={handleChange} onRevert={handleRevert} />
          <ConfigToggleItem label={t('end_session')} description={t('end_session_description', { endpoint: 'end_session_endpoint' })} configKey="oauthEndSession" value={currentValue('oauthEndSession') as boolean} source={config.oauthEndSession?.source} onChange={handleChange} onRevert={handleRevert} />
          <ConfigToggleItem label={t('revoke')} description={t('revoke_description')} configKey="oauthRevokeOnSignOut" value={currentValue('oauthRevokeOnSignOut') as boolean} source={config.oauthRevokeOnSignOut?.source} onChange={handleChange} onRevert={handleRevert} />
          <ConfigTextItem label={t('logout_url')} description={t('logout_url_description', { endpoint: 'end_session_endpoint' })} configKey="oauthEndSessionUrl" value={currentValue('oauthEndSessionUrl') as string} source={config.oauthEndSessionUrl?.source} onChange={handleChange} onRevert={handleRevert} placeholder="https://auth.example.com/logout" />
          <ConfigTextItem label={t('post_logout')} description={t('post_logout_description')} configKey="oauthPostLogoutRedirectUri" value={currentValue('oauthPostLogoutRedirectUri') as string} source={config.oauthPostLogoutRedirectUri?.source} onChange={handleChange} onRevert={handleRevert} placeholder="https://mail.example.com/en/login" />
        </SettingsSection>

        <SettingsSection id="admin-access" title={nav.section('auth', 'admin-access')}>
          <ConfigSelectItem
            label={t('stalwart_admins')}
            description={t('stalwart_admins_description')}
            configKey="stalwartAdminAccess"
            value={currentValue('stalwartAdminAccess') as string}
            source={config.stalwartAdminAccess?.source}
            options={[
              { value: 'auto', label: t('access_auto') },
              { value: 'password', label: t('access_password') },
              { value: 'off', label: t('access_off') },
            ]}
            onChange={handleChange}
            onRevert={handleRevert}
          />
          <AdminAccountsSection
            value={Array.isArray(currentValue('adminAccounts')) ? currentValue('adminAccounts') as AdminAccountEntry[] : []}
            source={config.adminAccounts?.source}
            servers={adminAccountServers}
            mode={String(currentValue('stalwartAdminAccess') ?? 'auto')}
            onChange={(next) => handleChange('adminAccounts', next)}
            onRevert={() => handleRevert('adminAccounts')}
          />
          <AdminGroupsSection
            value={Array.isArray(currentValue('adminGroups')) ? currentValue('adminGroups') as string[] : []}
            source={config.adminGroups?.source}
            mode={String(currentValue('stalwartAdminAccess') ?? 'auto')}
            onChange={(next) => handleChange('adminGroups', next)}
            onRevert={() => handleRevert('adminGroups')}
          />
          <ConfigTextItem label={t('group_claim')} description={t('group_claim_description', { example: 'realm_access.roles' })} configKey="adminGroupsClaim" value={currentValue('adminGroupsClaim') as string} source={config.adminGroupsClaim?.source} onChange={handleChange} onRevert={handleRevert} placeholder="groups" advanced />
          <DelegationEditor automatic={currentValue('stalwartAdminAccess') === 'auto'} />
          <SettingItem label={t('last_sign_in')}>
            <span className="text-sm text-foreground">
              {lastLogin === undefined ? '-' : lastLogin ? new Date(lastLogin).toLocaleString() : t('never')}
            </span>
          </SettingItem>
          <ConfigToggleItem label={t('password_login')} description={t('password_login_description')} configKey="adminPasswordLogin" value={currentValue('adminPasswordLogin') as boolean} source={config.adminPasswordLogin?.source} onChange={handleChange} onRevert={handleRevert} />
        </SettingsSection>

        <SettingsSection id="session" title={nav.section('auth', 'session')}>
          <ConfigSelectItem label={t('same_site')} description={t('same_site_description')} configKey="cookieSameSite" value={currentValue('cookieSameSite') as string} source={config.cookieSameSite?.source} options={['lax', 'strict', 'none']} onChange={handleChange} onRevert={handleRevert} />
          <ConfigTextItem label={t('frame_ancestors')} configKey="allowedFrameAncestors" value={currentValue('allowedFrameAncestors') as string} source={config.allowedFrameAncestors?.source} onChange={handleChange} onRevert={handleRevert} placeholder={t('frame_ancestors_placeholder')} />
          <ConfigTextItem label={t('parent_origin')} description={t('parent_origin_description')} configKey="parentOrigin" value={currentValue('parentOrigin') as string} source={config.parentOrigin?.source} onChange={handleChange} onRevert={handleRevert} />
        </SettingsSection>
      </div>

      <AdminSaveBar
        dirty={hasEdits}
        saving={saving}
        onSave={handleSave}
        onDiscard={() => setEdits({})}
        note={tServer('save_note')}
      />
    </div>
  );
}
