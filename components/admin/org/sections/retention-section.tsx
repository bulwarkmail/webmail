'use client';

import { useTranslations } from 'next-intl';
import { SettingItem, SettingsSection } from '@/components/settings/settings-section';
import { InheritNote } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { docsLinkClass } from '@/components/admin/docs-link';
import { noteClass } from '@/components/admin/config-items';

const MAX_DAYS = 3650;
const DOCS_URL = 'https://bulwarkmail.org/docs/guides/organisation/announcements#how-long-trash-and-junk-keep-mail';
/** Where Stalwart's admin sets it, as Stalwart shows it. */
const TRASH_SETTING = 'Data Retention > Trash';

/** The part of the translator describeDays needs. */
type DaysT = (key: 'days_count' | 'no_line', values?: { count: number }) => string;

function describeDays(t: DaysT, days: number): string {
  return days > 0 ? t('days_count', { count: days }) : t('no_line');
}

function DaysInput({ id, label, value, onChange }: { id: string; label: string; value: number; onChange: (days: number) => void }) {
  const t = useTranslations('admin.org.retention');
  const tAdminCommon = useTranslations('admin.common');
  return (
    <div className="flex items-center gap-2">
      <input
        id={id}
        data-testid={id}
        type="number"
        inputMode="numeric"
        min={0}
        max={MAX_DAYS}
        step={1}
        aria-label={t('days_field', { label })}
        placeholder={tAdminCommon('off')}
        value={value > 0 ? value : ''}
        onChange={(e) => {
          const raw = e.target.value.trim();
          const parsed = raw === '' ? 0 : Math.round(Number(raw));
          if (!Number.isFinite(parsed)) return;
          onChange(Math.min(MAX_DAYS, Math.max(0, parsed)));
        }}
        className="h-9 w-28 rounded-md border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground hover:border-muted-foreground focus-visible:outline-hidden focus-visible:border-ring"
      />
      <span className="w-16 text-sm text-muted-foreground">{t('days_unit')}</span>
    </div>
  );
}

/**
 * Organisation > Notices > Trash and Junk (enterprise pack item 12): the
 * days the mail server keeps mail there, as the admin set them in the
 * server, for one quiet line in those folders. Bulwark can't read the
 * server's value as a normal user, so the admin types it.
 */
export function RetentionSection({ draft }: { draft: OrgPolicyDraft }) {
  const t = useTranslations('admin.org.retention');
  const nav = useAdminNavText();
  const trash = draft.orgValue('retention', 'trashDays');
  const junk = draft.orgValue('retention', 'junkDays');
  return (
    <SettingsSection
      id="retention"
      title={nav.section('org-notices', 'retention')}
      description={t('description')}
    >
      <div className={noteClass} data-testid="org-retention-stalwart">
        {t('stalwart_note', { setting: TRASH_SETTING })}{' '}
        <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className={docsLinkClass}>
          {t('docs')}
        </a>
      </div>

      <SettingItem label={t('trash')} description={t('trash_hint')}>
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <DaysInput id="org-retention-trash" label={t('trash')} value={trash.value} onChange={(d) => draft.setOrgValue('retention', 'trashDays', d)} />
          <InheritNote draft={draft} own={trash.own} everyone={describeDays(t, trash.everyone)} onReset={() => draft.clearOrgValue('retention', 'trashDays')} />
        </div>
      </SettingItem>
      <SettingItem label={t('junk')} description={t('junk_hint')}>
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <DaysInput id="org-retention-junk" label={t('junk')} value={junk.value} onChange={(d) => draft.setOrgValue('retention', 'junkDays', d)} />
          <InheritNote draft={draft} own={junk.own} everyone={describeDays(t, junk.everyone)} onReset={() => draft.clearOrgValue('retention', 'junkDays')} />
        </div>
      </SettingItem>
    </SettingsSection>
  );
}
