'use client';

import { useTranslations } from 'next-intl';
import { SettingItem, SettingsSection } from '@/components/settings/settings-section';
import { RESTRICTION_KEYS } from '@/lib/admin/restriction-keys';
import { InheritNote, RestrictionRow } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { docsLinkClass } from '@/components/admin/docs-link';
import { noteClass } from '@/components/admin/config-items';

const RECOVERY = RESTRICTION_KEYS.find((def) => def.key === 'deletedItemsRecovery')!;
const MAX_DAYS = 3650;
const DOCS_URL = 'https://bulwarkmail.org/docs/guides/organisation/recover-deleted-items';
/** Where Stalwart's admin turns archiving on, and its setting, as Stalwart shows them. */
const ARCHIVING_PATH = 'Data Retention > Archiving';
const ARCHIVING_SETTING = 'archiveDeletedItemsFor';

/** The part of the translator describeDays needs. */
type DaysT = (key: 'days_count' | 'all_kept', values?: { count: number }) => string;

function describeDays(t: DaysT, days: number): string {
  return days > 0 ? t('days_count', { count: days }) : t('all_kept');
}

/** Organisation > Sharing > Deleted items: how far back users can recover deleted mail, and whether they can. */
export function RecoverySection({ draft }: { draft: OrgPolicyDraft }) {
  const t = useTranslations('admin.org.recovery');
  const nav = useAdminNavText();
  const { value, own, everyone } = draft.orgValue('recovery', 'days');
  return (
    <SettingsSection
      id="recovery"
      title={nav.section('org-sharing', 'recovery')}
      description={t('description')}
    >
      <div className={noteClass} data-testid="org-recovery-requirements">
        {t('requirements', { path: ARCHIVING_PATH, setting: ARCHIVING_SETTING })}{' '}
        <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className={docsLinkClass}>
          {t('docs')}
        </a>
      </div>

      <SettingItem
        label={t('days')}
        description={t('days_hint')}
      >
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <div className="flex items-center gap-2">
            <input
              id="org-recovery-days"
              type="number"
              inputMode="numeric"
              min={0}
              max={MAX_DAYS}
              step={1}
              aria-label={t('days_field')}
              placeholder={t('all')}
              value={value > 0 ? value : ''}
              onChange={(e) => {
                const raw = e.target.value.trim();
                const parsed = raw === '' ? 0 : Math.round(Number(raw));
                if (!Number.isFinite(parsed)) return;
                draft.setOrgValue('recovery', 'days', Math.min(MAX_DAYS, Math.max(0, parsed)));
              }}
              className="h-9 w-28 rounded-md border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground hover:border-muted-foreground focus-visible:outline-hidden focus-visible:border-ring"
            />
            <span className="w-16 text-sm text-muted-foreground">{t('days_unit')}</span>
          </div>
          <p className="text-xs text-muted-foreground">{t('empty_hint')}</p>
          <InheritNote draft={draft} own={own} everyone={describeDays(t, everyone)} onReset={() => draft.clearOrgValue('recovery', 'days')} />
        </div>
      </SettingItem>

      <RestrictionRow draft={draft} def={RECOVERY} />
    </SettingsSection>
  );
}
