'use client';

import { useTranslations } from 'next-intl';
import { SettingItem, SettingsSection, ToggleSwitch } from '@/components/settings/settings-section';
import { InheritNote } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { docsLinkClass } from '@/components/admin/docs-link';
import { TEAM_NOTES_FOLDER_NAME } from '@/lib/team-mailboxes/hidden-folders';

const DOCS_URL = 'https://bulwarkmail.org/docs/guides/organisation/team-mailboxes';

/**
 * Organisation > Team mailboxes: one switch, `organisation.teamMailboxes.enabled`,
 * off by default and scoped like every other section. In a group scope it
 * applies to that group's mailbox only (lib/team-mailboxes/policy.ts).
 */
export function TeamMailboxesSection({ draft }: { draft: OrgPolicyDraft }) {
  const nav = useAdminNavText();
  const t = useTranslations('admin.org.team_mailboxes');
  const tOrg = useTranslations('admin.org');
  const { value, own, everyone } = draft.orgValue('teamMailboxes', 'enabled');
  return (
    <SettingsSection
      id="team-mailboxes"
      title={nav.section('org-team-mailboxes', 'team-mailboxes')}
      description={t('description', { first: 'info@', second: 'support@' })}
    >
      <SettingItem
        label={t('enabled')}
        description={t('enabled_description', { folder: TEAM_NOTES_FOLDER_NAME })}
      >
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <ToggleSwitch checked={value} onChange={(v) => draft.setOrgValue('teamMailboxes', 'enabled', v)} testId="org-team-mailboxes-enabled" />
          <InheritNote draft={draft} own={own} everyone={tOrg(everyone ? 'value_on' : 'value_off')} onReset={() => draft.clearOrgValue('teamMailboxes', 'enabled')} />
        </div>
      </SettingItem>
      <p className="pt-2 text-xs text-muted-foreground">
        {t('note', { folder: TEAM_NOTES_FOLDER_NAME })}{' '}
        <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className={docsLinkClass}>
          {t('docs_link')}
        </a>
      </p>
    </SettingsSection>
  );
}
