'use client';

import { useTranslations } from 'next-intl';
import { SettingsSection } from '@/components/settings/settings-section';
import { RESTRICTION_KEYS } from '@/lib/admin/restriction-keys';
import { RestrictionRow } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';

const DELEGATION = RESTRICTION_KEYS.find((def) => def.key === 'delegation')!;
const SHARING_RIGHTS = RESTRICTION_KEYS.find((def) => def.key === 'sharingRights')!;

/** Organisation > Sharing > Delegates: whether users may delegate, and which rights any share dialog offers. */
export function DelegatesSection({ draft }: { draft: OrgPolicyDraft }) {
  const t = useTranslations('admin.org.delegates');
  const nav = useAdminNavText();
  return (
    <SettingsSection
      id="delegates"
      title={nav.section('org-sharing', 'delegates')}
      description={t('description')}
    >
      <RestrictionRow draft={draft} def={DELEGATION} />
      <RestrictionRow draft={draft} def={SHARING_RIGHTS} />
      <p className="text-xs text-muted-foreground">
        {t('note')}
      </p>
    </SettingsSection>
  );
}
