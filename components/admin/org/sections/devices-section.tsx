'use client';

import { useTranslations } from 'next-intl';
import { AlertTriangle } from '@/components/icons';
import { SettingItem, SettingsSection, ToggleSwitch } from '@/components/settings/settings-section';
import { InheritNote } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { docsLinkClass } from '@/components/admin/docs-link';
import { warningNoteClass } from '@/components/admin/config-items';

const DOCS_URL = 'https://bulwarkmail.org/docs/guides/organisation/device-policies';

type DeviceKey = 'noDownloads' | 'noExport' | 'noPrint' | 'noInstallPrompt' | 'noNotificationPrompt' | 'pushWithoutContent' | 'watermark';

interface DeviceField {
  key: DeviceKey;
  /** Catalog keys (admin.org.devices) of the switch's name and description. */
  label: string;
  description: string;
}

export const DEVICE_FIELDS: DeviceField[] = [
  { key: 'noDownloads', label: 'no_downloads', description: 'no_downloads_description' },
  { key: 'noExport', label: 'no_export', description: 'no_export_description' },
  { key: 'noPrint', label: 'no_print', description: 'no_print_description' },
  { key: 'noInstallPrompt', label: 'no_install_prompt', description: 'no_install_prompt_description' },
  { key: 'noNotificationPrompt', label: 'no_notification_prompt', description: 'no_notification_prompt_description' },
  { key: 'pushWithoutContent', label: 'push_without_content', description: 'push_without_content_description' },
  { key: 'watermark', label: 'watermark', description: 'watermark_description' },
];

/** What the descriptions name as the app writes it. */
const FIELD_TOKENS = { eml: '.eml' };

/**
 * Organisation > Devices (enterprise pack item 13): the switches of
 * policy.json `organisation.devices`, each off by default and scoped. A
 * message's own account decides; where there is none (the install prompt,
 * Ctrl+P) the strictest account signed in decides.
 */
export function DevicesSection({ draft }: { draft: OrgPolicyDraft }) {
  const nav = useAdminNavText();
  const t = useTranslations('admin.org.devices');
  const tOrg = useTranslations('admin.org');
  return (
    <SettingsSection
      id="devices"
      title={nav.section('org-devices', 'devices')}
      description={t('description')}
    >
      <div className={warningNoteClass} data-testid="org-devices-warning">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <p>
          {t('warning')}{' '}
          <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className={docsLinkClass}>
            {t('docs_link')}
          </a>
        </p>
      </div>

      {DEVICE_FIELDS.map((field) => {
        const { value, own, everyone } = draft.orgValue('devices', field.key);
        return (
          <SettingItem key={field.key} label={t(field.label)} description={t(field.description, FIELD_TOKENS)}>
            <div className="flex flex-col items-start gap-1 sm:items-end">
              <ToggleSwitch checked={value} onChange={(v) => draft.setOrgValue('devices', field.key, v)} testId={`org-devices-${field.key}`} />
              <InheritNote draft={draft} own={own} everyone={tOrg(everyone ? 'value_on' : 'value_off')} onReset={() => draft.clearOrgValue('devices', field.key)} />
            </div>
          </SettingItem>
        );
      })}

    </SettingsSection>
  );
}
