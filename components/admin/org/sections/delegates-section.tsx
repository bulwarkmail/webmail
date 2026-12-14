'use client';

import { SettingsSection } from '@/components/settings/settings-section';
import { RESTRICTION_KEYS } from '@/lib/admin/restriction-keys';
import { RestrictionRow } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';

const DELEGATION = RESTRICTION_KEYS.find((def) => def.key === 'delegation')!;
const SHARING_RIGHTS = RESTRICTION_KEYS.find((def) => def.key === 'sharingRights')!;

/** Organisation > Sharing > Delegates: whether users may delegate, and which rights any share dialog offers. */
export function DelegatesSection({ draft }: { draft: OrgPolicyDraft }) {
  const nav = useAdminNavText();
  const rights = draft.restriction(SHARING_RIGHTS.key).value;
  const noneTicked = Array.isArray(rights?.allowedValues) && rights.allowedValues.length === 0;
  return (
    <SettingsSection
      id="delegates"
      title={nav.section('org-sharing', 'delegates')}
      description="Users can give a colleague access to their mail, calendars and address books in one step."
    >
      <RestrictionRow draft={draft} def={DELEGATION} />
      <RestrictionRow draft={draft} def={SHARING_RIGHTS} />
      {noneTicked && (
        <p className="text-xs text-destructive" role="status">
          With neither ticked nothing is limited, so users can give both. Tick &quot;read&quot; to allow read access only.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Both only limit what Bulwark offers: other apps can still share.
      </p>
    </SettingsSection>
  );
}
