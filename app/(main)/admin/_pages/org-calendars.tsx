'use client';

import { OrgPage } from '@/components/admin/org/org-page';
import { useOrgPolicyDraft } from '@/components/admin/org/use-org-policy-draft';
import { ResourcesSection } from '@/components/admin/org/sections/resources-section';
import { CompanyCalendarsSection } from '@/components/admin/org/sections/company-calendars-section';
import { FreeBusySection } from '@/components/admin/org/sections/free-busy-section';
import { OutOfOfficeCalendarSection } from '@/components/admin/org/sections/out-of-office-calendar-section';

export function OrgCalendarsPage() {
  const draft = useOrgPolicyDraft('org-calendars');
  return (
    <OrgPage pageId="org-calendars" draft={draft}>
      <CompanyCalendarsSection draft={draft} />
      <ResourcesSection key={`resources-${draft.scopeId}`} draft={draft} />
      <FreeBusySection key={`free-busy-${draft.scopeId}`} draft={draft} />
      <OutOfOfficeCalendarSection draft={draft} />
    </OrgPage>
  );
}
