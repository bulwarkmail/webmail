'use client';

import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { useConfigEditor } from './use-config-editor';
import { useAdminUnsavedChanges } from '@/stores/admin-unsaved-store';
import { SettingsSection, SectionNav } from '@/components/settings/settings-section';
import { AdminPageHeader } from '@/components/admin/page-header';
import { AdminBodySkeleton } from '@/components/boot-skeleton/admin-skeleton';
import { AdminSaveBar } from '@/components/admin/save-bar';
import { ConfigTextItem, ConfigToggleItem, ConfigSelectItem, ConfigNote } from '@/components/admin/config-items';
import { JmapServersSection } from './_jmap-servers-section';
import { MailProxySection } from './_mail-proxy-section';
import { Term } from '@/components/ui/term';
import type { JmapServerEntry } from '@/lib/admin/jmap-servers';
import { useAdminNavText } from '@/components/admin/admin-nav-text';

// Renderers for t.rich in the notes, styled as the notes had them.
const strong = (chunks: ReactNode) => <strong>{chunks}</strong>;
const code = (chunks: ReactNode) => <code className="text-2xs bg-muted px-1 py-0.5 rounded">{chunks}</code>;
const warningCode = (chunks: ReactNode) => <code className="text-2xs bg-amber-100 dark:bg-amber-900/50 px-1 py-0.5 rounded">{chunks}</code>;

export function SettingsPage() {
  const nav = useAdminNavText();
  const t = useTranslations('admin.settings');
  const tOrg = useTranslations('admin.org');
  const { config, setEdits, loading, saving, hasEdits, reload, handleChange, currentValue, handleSave, handleRevert } = useConfigEditor({
    savedText: t('saved'),
    revertedText: (key) => t('reverted', { key }),
  });


  useAdminUnsavedChanges('settings', hasEdits);

  if (loading) {
    return (
      <div>
        <AdminPageHeader title={nav.page('settings')} description={nav.description('settings')} />
        <AdminBodySkeleton status={tOrg('loading')} />
      </div>
    );
  }

  const jmapServers = currentValue('jmapServers');

  return (
    <div>
      <AdminPageHeader title={nav.page('settings')} description={nav.description('settings')} />


      <div className="space-y-10">
        <SectionNav />

        <SettingsSection id="general" title={nav.section('settings', 'general')}>
          <ConfigTextItem label={t('app_name')} configKey="appName" value={currentValue('appName') as string} source={config.appName?.source} onChange={handleChange} onRevert={handleRevert} />
          <ConfigTextItem label={t('jmap_url')} term="jmap" configKey="jmapServerUrl" value={currentValue('jmapServerUrl') as string} source={config.jmapServerUrl?.source} onChange={handleChange} onRevert={handleRevert} placeholder="https://mail.example.com" />
          <ConfigTextItem label={t('internal_url')} description={t('internal_url_description')} configKey="jmapInternalServerUrl" value={currentValue('jmapInternalServerUrl') as string} source={config.jmapInternalServerUrl?.source} onChange={handleChange} onRevert={handleRevert} placeholder="http://stalwart:8080" advanced />
          <ConfigToggleItem label={t('custom_endpoint')} description={t('custom_endpoint_description')} configKey="allowCustomJmapEndpoint" value={currentValue('allowCustomJmapEndpoint') as boolean} source={config.allowCustomJmapEndpoint?.source} onChange={handleChange} onRevert={handleRevert} />
          {!!currentValue('allowCustomJmapEndpoint') && (
            <ConfigNote tone="warning">
              {t.rich('custom_endpoint_cors', { header: 'Access-Control-Allow-Origin', strong, term: (chunks) => <Term id="cors">{chunks}</Term>, code: warningCode })}
            </ConfigNote>
          )}
          <ConfigToggleItem label={t('stalwart_features')} description={t('stalwart_features_description')} configKey="stalwartFeaturesEnabled" value={currentValue('stalwartFeaturesEnabled') as boolean} source={config.stalwartFeaturesEnabled?.source} onChange={handleChange} onRevert={handleRevert} />
          <ConfigToggleItem label={t('demo_mode')} description={t('demo_mode_description')} configKey="demoMode" value={currentValue('demoMode') as boolean} source={config.demoMode?.source} onChange={handleChange} onRevert={handleRevert} />
          <ConfigToggleItem label={t('indexing')} description={t('indexing_description', { robots: 'noindex/nofollow' })} configKey="searchEngineIndexing" value={currentValue('searchEngineIndexing') as boolean} source={config.searchEngineIndexing?.source} onChange={handleChange} onRevert={handleRevert} />
        </SettingsSection>

        <SettingsSection id="login" title={nav.section('settings', 'login')}>
          <ConfigToggleItem label={t('desktop_browser')} description={t('desktop_browser_description')} configKey="desktopBrowserSignIn" value={currentValue('desktopBrowserSignIn') as boolean} source={config.desktopBrowserSignIn?.source} onChange={handleChange} onRevert={handleRevert} />
          <ConfigToggleItem label={t('totp')} term="two_factor" description={t('totp_description')} configKey="loginShowTotp" value={currentValue('loginShowTotp') as boolean} source={config.loginShowTotp?.source} onChange={handleChange} onRevert={handleRevert} />
          <ConfigToggleItem label={t('token_login')} term="access_token" description={t('token_login_description')} configKey="loginShowTokenLogin" value={currentValue('loginShowTokenLogin') as boolean} source={config.loginShowTokenLogin?.source} onChange={handleChange} onRevert={handleRevert} />
          <ConfigToggleItem label={t('remember_me')} description={t('remember_me_description', { variable: 'SESSION_SECRET' })} configKey="loginShowRememberMe" value={currentValue('loginShowRememberMe') as boolean} source={config.loginShowRememberMe?.source} onChange={handleChange} onRevert={handleRevert} />
          <ConfigToggleItem label={t('browser_session')} description={t('browser_session_description', { variable: 'SESSION_SECRET' })} configKey="browserSessionSignIn" value={currentValue('browserSessionSignIn') as boolean} source={config.browserSessionSignIn?.source} onChange={handleChange} onRevert={handleRevert} />
          <ConfigToggleItem label={t('heading')} description={t('heading_description')} configKey="loginShowHeading" value={currentValue('loginShowHeading') as boolean} source={config.loginShowHeading?.source} onChange={handleChange} onRevert={handleRevert} />
          <ConfigToggleItem label={t('subtitle')} description={t('subtitle_description')} configKey="loginShowSubtitle" value={currentValue('loginShowSubtitle') as boolean} source={config.loginShowSubtitle?.source} onChange={handleChange} onRevert={handleRevert} />
        </SettingsSection>

        <SettingsSection id="servers" title={nav.section('settings', 'servers')}>
          <ConfigToggleItem
            label={t('auto_pick')}
            description={t('auto_pick_description')}
            configKey="jmapServerAutoPickByDomain"
            value={currentValue('jmapServerAutoPickByDomain') as boolean}
            source={config.jmapServerAutoPickByDomain?.source}
            onChange={handleChange}
            onRevert={handleRevert}
          />
          <JmapServersSection
            value={(jmapServers as JmapServerEntry[]) ?? []}
            source={config.jmapServers?.source}
            onChange={(next) => handleChange('jmapServers', next)}
            onRevert={() => handleRevert('jmapServers')}
          />
          {Array.isArray(jmapServers) && (jmapServers as JmapServerEntry[]).length > 0 && (
            <ConfigNote tone="warning">
              {t.rich('servers_cors', { header: 'Access-Control-Allow-Origin', strong, code: warningCode })}
            </ConfigNote>
          )}
        </SettingsSection>

        <MailProxySection onServerChanged={() => void reload()} />

        <SettingsSection id="wopi" title={nav.section('settings', 'wopi')}>
          <ConfigTextItem label={t('wopi_client')} configKey="wopiClientUrl" value={currentValue('wopiClientUrl') as string} source={config.wopiClientUrl?.source} onChange={handleChange} onRevert={handleRevert} placeholder="https://office.example.com" />
          <ConfigTextItem label={t('wopi_host')} configKey="wopiHostUrl" value={currentValue('wopiHostUrl') as string} source={config.wopiHostUrl?.source} onChange={handleChange} onRevert={handleRevert} placeholder="http://webmail:3000" />
          <ConfigTextItem label={t('wopi_formats')} configKey="wopiNewFileFormats" value={currentValue('wopiNewFileFormats') as string} source={config.wopiNewFileFormats?.source} onChange={handleChange} onRevert={handleRevert} placeholder={t('wopi_formats_placeholder')} />
          <ConfigTextItem label={t('wopi_templates')} configKey="wopiTemplateDir" value={currentValue('wopiTemplateDir') as string} source={config.wopiTemplateDir?.source} onChange={handleChange} onRevert={handleRevert} placeholder="/data/templates" />
          <ConfigNote>
            {t('wopi_note')}
          </ConfigNote>
          <ConfigNote>
            {t.rich('wopi_new_note', { example: 'docx,xlsx,pptx', file: 'new.<ext>', folder: 'document-templates/new/<locale>', code })}
          </ConfigNote>
        </SettingsSection>

        <SettingsSection id="scheduling" title={nav.section('settings', 'scheduling')}>
          <ConfigToggleItem label={t('polls')} description={t('polls_description')} configKey="meetingPollsEnabled" value={currentValue('meetingPollsEnabled') as boolean} source={config.meetingPollsEnabled?.source} onChange={handleChange} onRevert={handleRevert} />
          <ConfigToggleItem label={t('booking')} description={t('booking_description')} configKey="bookingPagesEnabled" value={currentValue('bookingPagesEnabled') as boolean} source={config.bookingPagesEnabled?.source} onChange={handleChange} onRevert={handleRevert} />
          <ConfigNote>
            {t('scheduling_note')}
          </ConfigNote>
        </SettingsSection>

        <SettingsSection id="bimi" title={nav.section('settings', 'bimi')}>
          <ConfigToggleItem label={t('bimi_certificate')} description={t('bimi_certificate_description')} configKey="bimiRequireCertificate" value={currentValue('bimiRequireCertificate') as boolean} source={config.bimiRequireCertificate?.source} onChange={handleChange} onRevert={handleRevert} />
        </SettingsSection>

        <SettingsSection id="sender-check" title={nav.section('settings', 'sender-check')}>
          <ConfigTextItem label={t('trusted_servers')} description={t('trusted_servers_description', { header: 'Authentication-Results', host: 'mx.google.com' })} configKey="trustedAuthservIds" value={currentValue('trustedAuthservIds') as string} source={config.trustedAuthservIds?.source} onChange={handleChange} onRevert={handleRevert} placeholder="mx.google.com, gateway.example.com" mono />
          <ConfigNote>
            {t.rich('trusted_servers_note', { header: 'Authentication-Results', field: 'remote_ip', code })}
          </ConfigNote>
          <ConfigToggleItem label={t('spam_headers')} description={t('spam_headers_description')} configKey="stalwartSpamHeaders" value={currentValue('stalwartSpamHeaders') as boolean} source={config.stalwartSpamHeaders?.source} onChange={handleChange} onRevert={handleRevert} />
        </SettingsSection>

        <SettingsSection id="logging" title={nav.section('settings', 'logging')}>
          <ConfigSelectItem label={t('log_format')} configKey="logFormat" value={currentValue('logFormat') as string} source={config.logFormat?.source} options={['text', 'json']} onChange={handleChange} onRevert={handleRevert} />
          <ConfigSelectItem label={t('log_level')} configKey="logLevel" value={currentValue('logLevel') as string} source={config.logLevel?.source} options={['error', 'warn', 'info', 'debug']} onChange={handleChange} onRevert={handleRevert} />
        </SettingsSection>

        <SettingsSection id="sync" title={nav.section('settings', 'sync')}>
          <ConfigToggleItem label={t('enabled')} description={t('sync_description', { variable: 'SESSION_SECRET' })} configKey="settingsSyncEnabled" value={currentValue('settingsSyncEnabled') as boolean} source={config.settingsSyncEnabled?.source} onChange={handleChange} onRevert={handleRevert} />
        </SettingsSection>
      </div>

      <AdminSaveBar
        dirty={hasEdits}
        saving={saving}
        onSave={handleSave}
        onDiscard={() => setEdits({})}
        note={t('save_note')}
      />
    </div>
  );
}
