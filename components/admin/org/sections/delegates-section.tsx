'use client';

import { useTranslations } from 'next-intl';
import { SettingsSection } from '@/components/settings/settings-section';
import { RESTRICTION_KEYS } from '@/lib/admin/restriction-keys';
import { RestrictionRow } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { useSettingText } from '@/components/admin/policy/setting-text';

const DELEGATION = RESTRICTION_KEYS.find((def) => def.key === 'delegation')!;
const SHARING_RIGHTS = RESTRICTION_KEYS.find((def) => def.key === 'sharingRights')!;
/** The sharing right that allows read access. */
const READ_RIGHT = 'read';

/** Organisation > Sharing > Delegates: whether users may delegate, and which rights any share dialog offers. */
export function DelegatesSection({ draft }: { draft: OrgPolicyDraft }) {
  const t = useTranslations('admin.org.delegates');
  const nav = useAdminNavText();
  const text = useSettingText();
  const rights = draft.restriction(SHARING_RIGHTS.key).value;
  const noneTicked = Array.isArray(rights?.allowedValues) && rights.allowedValues.length === 0;
  return (
    <SettingsSection
      id="delegates"
      title={nav.section('org-sharing', 'delegates')}
      description={t('description')}
    >
      <RestrictionRow draft={draft} def={DELEGATION} />
      <RestrictionRow draft={draft} def={SHARING_RIGHTS} />
      {noneTicked && (
        <p className="text-xs text-destructive" role="status">
          {t('none_ticked', { option: text.value(SHARING_RIGHTS.key, READ_RIGHT) })}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        {t('note')}
      </p>
    </SettingsSection>
  );
}
