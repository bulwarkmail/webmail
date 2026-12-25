'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Info, Upload } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { SettingItem, SettingsSection, ToggleSwitch } from '@/components/settings/settings-section';
import { AdminLink } from '@/components/admin/admin-link';
import { MAX_DOMAINS, parseDomainList } from '@/lib/admin/organisation-policy';
import { toUnicodeDomain } from '@/lib/idn';
import { apiFetch } from '@/lib/browser-navigation';
import { EXTERNAL_MAIL_WARNING_PLUGIN_ID } from '@/lib/plugin-sandbox/host-features';
import { InheritNote } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';

/** The first release of the plugin core took over from that steps back on its own. */
export const PLUGIN_STEPS_BACK_FROM = '1.6.0';

function older(version: string, than: string): boolean {
  const a = version.split(/[-+]/)[0].split('.').map(Number);
  const b = than.split(/[-+]/)[0].split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) < (b[i] || 0);
  return false;
}

type InstalledPlugin = { version: string };

/** The External Mail Warning plugin when the admin installed it, else null. */
function useInstalledPlugin(): InstalledPlugin | null {
  const [plugin, setPlugin] = useState<InstalledPlugin | null>(null);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiFetch('/api/admin/plugins');
        const list = res.ok ? ((await res.json()) as Array<{ id: string; version?: string }>) : [];
        const found = Array.isArray(list) ? list.find((p) => p.id === EXTERNAL_MAIL_WARNING_PLUGIN_ID) : undefined;
        if (!cancelled) setPlugin(found ? { version: found.version ?? '' } : null);
      } catch {
        if (!cancelled) setPlugin(null);
      }
    })();
    return () => { cancelled = true; };
  }, []);
  return plugin;
}

/**
 * Organisation > Security > External mail: the "External" sender label,
 * the confirm before sending outside, which domains are internal, and the
 * hand-over from the External Mail Warning plugin.
 */
export function ExternalMailSection({ draft }: { draft: OrgPolicyDraft }) {
  const nav = useAdminNavText();
  const t = useTranslations('admin.org.external_mail');
  const tOrg = useTranslations('admin.org');
  const onOff = (v: boolean) => tOrg(v ? 'value_on' : 'value_off');
  const senderLabel = draft.orgValue('externalMail', 'senderLabel');
  const recipientWarning = draft.orgValue('externalMail', 'recipientWarning');
  const domains = draft.orgValue('externalMail', 'domains');
  const trustContacts = draft.orgValue('externalMail', 'trustContacts');
  const plugin = useInstalledPlugin();
  const anyOn = senderLabel.value || recipientWarning.value;

  // The list is typed as text and taken apart when the field is left, so a
  // half-typed domain isn't thrown away on every key. It is stored in ASCII
  // (xn--) form and shown in Unicode; entries that aren't domains are named.
  const stored = domains.value.join('\n');
  const joined = domains.value.map(toUnicodeDomain).join('\n');
  const [text, setText] = useState(joined);
  const [rejected, setRejected] = useState<string[]>([]);
  const [overLimit, setOverLimit] = useState<string[]>([]);
  // A list changed elsewhere (import, Discard, another scope) replaces the
  // text. Adjusted while rendering: an effect does it a commit late, and
  // then writes the old list over what was typed in between.
  const [textOf, setTextOf] = useState(joined);
  if (textOf !== joined) {
    setTextOf(joined);
    setText(joined);
  }
  const commitDomains = (raw: string) => {
    const parsed = parseDomainList(raw) ?? { domains: [], rejected: [], overLimit: [] };
    setRejected(parsed.rejected);
    setOverLimit(parsed.overLimit);
    if (parsed.domains.join('\n') !== stored) draft.setOrgValue('externalMail', 'domains', parsed.domains);
    else setText(joined);
  };

  const [importing, setImporting] = useState(false);
  const importFromPlugin = async () => {
    setImporting(true);
    try {
      const res = await apiFetch(`/api/admin/plugins/${EXTERNAL_MAIL_WARNING_PLUGIN_ID}/config`);
      if (!res.ok) throw new Error(String(res.status));
      const config = (await res.json()) as Record<string, unknown>;
      const parsed = parseDomainList(config.safeDomains) ?? { domains: [], rejected: [], overLimit: [] };
      const fromPlugin = parsed.domains;
      setRejected(parsed.rejected);
      const missing = fromPlugin.filter((d) => !domains.value.includes(d));
      const added = missing.slice(0, Math.max(0, MAX_DOMAINS - domains.value.length));
      setOverLimit([...missing.slice(added.length), ...parsed.overLimit]);
      if (added.length > 0) draft.setOrgValue('externalMail', 'domains', [...domains.value, ...added]);
      draft.setMessage({
        type: 'success',
        text: added.length > 0
          ? t('import_added', { count: added.length })
          : fromPlugin.length > 0 ? t('import_nothing_new') : t('import_none'),
      });
    } catch {
      draft.setMessage({ type: 'error', text: t('import_failed') });
    } finally {
      setImporting(false);
    }
  };

  const outdated = !!plugin && older(plugin.version, PLUGIN_STEPS_BACK_FROM);

  return (
    <SettingsSection
      id="external"
      title={nav.section('org-security', 'external')}
      description={t('description')}
    >
      <SettingItem label={t('sender_label')} description={t('sender_label_description')}>
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <ToggleSwitch checked={senderLabel.value} onChange={(v) => draft.setOrgValue('externalMail', 'senderLabel', v)} testId="org-external-sender-label" />
          <InheritNote draft={draft} own={senderLabel.own} everyone={onOff(senderLabel.everyone)} onReset={() => draft.clearOrgValue('externalMail', 'senderLabel')} />
        </div>
      </SettingItem>

      <SettingItem label={t('recipient_warning')} description={t('recipient_warning_description')}>
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <ToggleSwitch checked={recipientWarning.value} onChange={(v) => draft.setOrgValue('externalMail', 'recipientWarning', v)} testId="org-external-recipient-warning" />
          <InheritNote draft={draft} own={recipientWarning.own} everyone={onOff(recipientWarning.everyone)} onReset={() => draft.clearOrgValue('externalMail', 'recipientWarning')} />
        </div>
      </SettingItem>

      <SettingItem label={t('trust_contacts')} description={t('trust_contacts_description')}>
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <ToggleSwitch checked={trustContacts.value} onChange={(v) => draft.setOrgValue('externalMail', 'trustContacts', v)} testId="org-external-trust-contacts" />
          <InheritNote draft={draft} own={trustContacts.own} everyone={onOff(trustContacts.everyone)} onReset={() => draft.clearOrgValue('externalMail', 'trustContacts')} />
        </div>
      </SettingItem>

      <div className="space-y-2 py-3">
        <label htmlFor="org-external-domains" className="text-sm font-medium text-foreground">{t('domains')}</label>
        <p className="text-xs text-muted-foreground">
          {t('domains_help', { example: 'example.com', subdomain: 'eu.example.com' })}
        </p>
        <textarea
          id="org-external-domains"
          data-testid="org-external-domains"
          rows={4}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={(e) => commitDomains(e.target.value)}
          placeholder="partner.com"
          spellCheck={false}
          className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-sm text-foreground placeholder:text-muted-foreground focus:outline-hidden"
        />
        {rejected.length > 0 && (
          <p className="text-xs text-destructive" role="status" data-testid="org-external-domains-rejected">
            {t('domains_rejected', { list: rejected.join(', ') })}
          </p>
        )}
        {overLimit.length > 0 && (
          <p className="max-h-40 overflow-y-auto break-words text-xs text-destructive" role="status" data-testid="org-external-domains-over-limit">
            {t('domains_over_limit', { max: MAX_DOMAINS, list: overLimit.map(toUnicodeDomain).join(', ') })}
          </p>
        )}
        <InheritNote
          draft={draft}
          own={domains.own}
          everyone={domains.everyone.length ? domains.everyone.map(toUnicodeDomain).join(', ') : tOrg('value_none')}
          onReset={() => draft.clearOrgValue('externalMail', 'domains')}
        />
        {plugin && (
          <Button type="button" variant="outline" size="sm" onClick={() => void importFromPlugin()} disabled={importing} className="gap-1.5" data-testid="org-external-import-plugin">
            <Upload className="h-4 w-4" /> {t('import')}
          </Button>
        )}
      </div>

      {plugin && anyOn && (
        <div className="flex items-start gap-2 rounded-md border border-border bg-muted/40 p-3 text-sm" data-testid="org-external-plugin-note">
          <Info className="mt-0.5 h-4 w-4 flex-shrink-0 text-muted-foreground" />
          <div className="min-w-0 space-y-1">
            <p className="font-medium text-foreground">
              {outdated ? t('plugin_outdated_title') : t('plugin_title')}
            </p>
            <p className="text-muted-foreground">
              {outdated
                ? t('plugin_outdated', { version: plugin.version || t('version_unknown'), stepsBackFrom: PLUGIN_STEPS_BACK_FROM })
                : t('plugin_hands_over')}{' '}
              {t('plugin_import_note')}{' '}
              <AdminLink href={`/admin/plugins/${EXTERNAL_MAIL_WARNING_PLUGIN_ID}`} className="underline underline-offset-2 hover:text-foreground">{t('open_plugin')}</AdminLink>
            </p>
          </div>
        </div>
      )}
    </SettingsSection>
  );
}
