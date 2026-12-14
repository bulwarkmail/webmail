'use client';

import { SettingItem, SettingsSection } from '@/components/settings/settings-section';
import { InheritNote } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { docsLinkClass } from '@/components/admin/docs-link';
import { noteClass } from '@/components/admin/config-items';

const MAX_DAYS = 3650;
const DOCS_URL = 'https://bulwarkmail.org/docs/guides/organisation/announcements#how-long-trash-and-junk-keep-mail';

function describeDays(days: number): string {
  return days > 0 ? `${days} days` : 'no line';
}

function DaysInput({ id, label, value, onChange }: { id: string; label: string; value: number; onChange: (days: number) => void }) {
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
        aria-label={`${label} (days)`}
        placeholder="Off"
        value={value > 0 ? value : ''}
        onChange={(e) => {
          const raw = e.target.value.trim();
          const parsed = raw === '' ? 0 : Math.round(Number(raw));
          if (!Number.isFinite(parsed)) return;
          onChange(Math.min(MAX_DAYS, Math.max(0, parsed)));
        }}
        className="h-9 w-28 rounded-md border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground hover:border-muted-foreground focus-visible:outline-hidden focus-visible:border-ring"
      />
      <span className="w-16 text-sm text-muted-foreground">days</span>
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
  const nav = useAdminNavText();
  const trash = draft.orgValue('retention', 'trashDays');
  const junk = draft.orgValue('retention', 'junkDays');
  return (
    <SettingsSection
      id="retention"
      title={nav.section('org-notices', 'retention')}
      description="A line in Trash and Junk that says after how many days mail there is deleted. Empty shows no line."
    >
      <div className={noteClass} data-testid="org-retention-stalwart">
        Bulwark only shows the number: enter what Stalwart&apos;s Data Retention &gt; Trash is set to (30 days by
        default).{' '}
        <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className={docsLinkClass}>
          More about this
        </a>
      </div>

      <SettingItem label="Trash keeps mail for" description="Shown in every Trash folder, shared ones included.">
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <DaysInput id="org-retention-trash" label="Trash keeps mail for" value={trash.value} onChange={(d) => draft.setOrgValue('retention', 'trashDays', d)} />
          <InheritNote draft={draft} own={trash.own} everyone={describeDays(trash.everyone)} onReset={() => draft.clearOrgValue('retention', 'trashDays')} />
        </div>
      </SettingItem>
      <SettingItem label="Junk keeps mail for" description="Shown in every Junk folder.">
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <DaysInput id="org-retention-junk" label="Junk keeps mail for" value={junk.value} onChange={(d) => draft.setOrgValue('retention', 'junkDays', d)} />
          <InheritNote draft={draft} own={junk.own} everyone={describeDays(junk.everyone)} onReset={() => draft.clearOrgValue('retention', 'junkDays')} />
        </div>
      </SettingItem>
    </SettingsSection>
  );
}
