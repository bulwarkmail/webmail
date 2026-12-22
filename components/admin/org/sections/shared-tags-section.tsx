'use client';

import { useTranslations } from 'next-intl';
import { SettingsSection } from '@/components/settings/settings-section';
import { restrictionKeysForPage } from '@/lib/admin/restriction-keys';
import { RestrictionRow } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';

/**
 * Organisation feature 6: shared tags in group mailboxes. The tags live in
 * the group's Inbox on the mail server (JMAP Metadata), so the only
 * thing to set here is who may change them.
 */
export function SharedTagsSection({ draft }: { draft: OrgPolicyDraft }) {
  const t = useTranslations('admin.org.shared_tags');
  const nav = useAdminNavText();
  return (
    <SettingsSection
      id="shared-tags"
      title={nav.section('org-sharing', 'shared-tags')}
      description={t('description')}
    >
      <div data-testid="org-shared-tags-section">
        {restrictionKeysForPage('org-sharing')
          .filter((def) => def.key === 'sharedTags')
          .map((def) => <RestrictionRow key={def.key} draft={draft} def={def} />)}
      </div>
    </SettingsSection>
  );
}
