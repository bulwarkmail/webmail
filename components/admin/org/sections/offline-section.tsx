'use client';

import { useTranslations } from 'next-intl';
import { SettingItem, SettingsSection, ToggleSwitch } from '@/components/settings/settings-section';
import { InheritNote } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { docsLinkClass } from '@/components/admin/docs-link';

const DOCS_URL = 'https://bulwarkmail.org/docs/guides/organisation/offline-mode';

interface CapField {
  key: 'offlineMaxDays' | 'offlineMaxAttachmentMb' | 'offlineMaxTotalMb';
  /** Catalog keys (admin.org.offline) of the name, its description, the unit and an amount in it. */
  label: string;
  description: string;
  unit: string;
  amount: string;
  max: number;
}

const CAP_FIELDS: CapField[] = [
  {
    key: 'offlineMaxDays',
    label: 'max_days',
    description: 'max_days_description',
    unit: 'unit_days',
    amount: 'amount_days',
    max: 3650,
  },
  {
    key: 'offlineMaxAttachmentMb',
    label: 'max_attachment',
    description: 'max_attachment_description',
    unit: 'unit_mb',
    amount: 'amount_mb',
    max: 1024 * 1024,
  },
  {
    key: 'offlineMaxTotalMb',
    label: 'max_total',
    description: 'max_total_description',
    unit: 'unit_mb',
    amount: 'amount_mb',
    max: 1024 * 1024,
  },
];

/**
 * Organisation > Devices > Offline mode (#523): whether people may keep mail
 * on their devices, and how much (policy.json `organisation.devices`). These
 * win over what a user picks and over the desktop app's default. Nothing on
 * the server can check them, since the mail is on the device: the app holds
 * itself to them, which the text says.
 */
export function OfflineSection({ draft }: { draft: OrgPolicyDraft }) {
  const nav = useAdminNavText();
  const t = useTranslations('admin.org.offline');
  const tOrg = useTranslations('admin.org');
  const describeCap = (value: number, field: CapField) => (value > 0 ? t(field.amount, { count: value }) : t('no_limit_value'));
  const forbid = draft.orgValue('devices', 'noOffline');
  const noAttachments = draft.orgValue('devices', 'noOfflineAttachments');
  const wipeOnRefused = draft.orgValue('devices', 'wipeOnForcedSignOut');
  return (
    <SettingsSection
      id="offline"
      title={nav.section('org-devices', 'offline')}
      description={t('description')}
    >
      <SettingItem
        label={t('no_offline')}
        description={t('no_offline_description')}
      >
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <ToggleSwitch checked={forbid.value} onChange={(v) => draft.setOrgValue('devices', 'noOffline', v)} testId="org-devices-noOffline" />
          <InheritNote draft={draft} own={forbid.own} everyone={tOrg(forbid.everyone ? 'value_on' : 'value_off')} onReset={() => draft.clearOrgValue('devices', 'noOffline')} />
        </div>
      </SettingItem>
      {CAP_FIELDS.map((field) => {
        const { value, own, everyone } = draft.orgValue('devices', field.key);
        return (
          <SettingItem key={field.key} label={t(field.label)} description={t(field.description)}>
            <div className="flex flex-col items-start gap-1 sm:items-end">
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={field.max}
                  step={1}
                  data-testid={`org-devices-${field.key}`}
                  aria-label={t('field_label', { label: t(field.label), unit: t(field.unit) })}
                  placeholder={t('no_limit')}
                  value={value > 0 ? value : ''}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    const parsed = raw === '' ? 0 : Math.round(Number(raw));
                    if (!Number.isFinite(parsed)) return;
                    draft.setOrgValue('devices', field.key, Math.min(field.max, Math.max(0, parsed)));
                  }}
                  className="h-9 w-28 rounded-md border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground hover:border-muted-foreground focus-visible:outline-hidden focus-visible:border-ring"
                />
                <span className="w-16 text-sm text-muted-foreground">{t(field.unit)}</span>
              </div>
              <InheritNote draft={draft} own={own} everyone={describeCap(everyone, field)} onReset={() => draft.clearOrgValue('devices', field.key)} />
            </div>
          </SettingItem>
        );
      })}
      <SettingItem
        label={t('no_attachments')}
        description={t('no_attachments_description')}
      >
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <ToggleSwitch checked={noAttachments.value} onChange={(v) => draft.setOrgValue('devices', 'noOfflineAttachments', v)} testId="org-devices-noOfflineAttachments" />
          <InheritNote draft={draft} own={noAttachments.own} everyone={tOrg(noAttachments.everyone ? 'value_on' : 'value_off')} onReset={() => draft.clearOrgValue('devices', 'noOfflineAttachments')} />
        </div>
      </SettingItem>
      <SettingItem
        label={t('wipe_on_refused')}
        description={t('wipe_on_refused_description')}
      >
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <ToggleSwitch checked={wipeOnRefused.value} onChange={(v) => draft.setOrgValue('devices', 'wipeOnForcedSignOut', v)} testId="org-devices-wipeOnForcedSignOut" />
          <InheritNote draft={draft} own={wipeOnRefused.own} everyone={tOrg(wipeOnRefused.everyone ? 'value_on' : 'value_off')} onReset={() => draft.clearOrgValue('devices', 'wipeOnForcedSignOut')} />
        </div>
      </SettingItem>
      <p className="pt-2 text-xs text-muted-foreground">
        {t('note')}{' '}
        <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className={docsLinkClass}>
          {t('docs_link')}
        </a>
      </p>
    </SettingsSection>
  );
}
