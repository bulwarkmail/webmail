'use client';

import { useState } from 'react';
import { SettingItem, SettingsSection } from '@/components/settings/settings-section';
import { isValidEmail } from '@/lib/validation';
import { InheritNote } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { docsLinkClass } from '@/components/admin/docs-link';
import { noteClass } from '@/components/admin/config-items';

const DOCS_URL = 'https://bulwarkmail.org/docs/guides/organisation/find-a-time';

/**
 * Organisation > Calendars > Free/busy sharing: a group that every user's
 * default calendar shares its free/busy with, applied by Bulwark at sign-in
 * (organisation.calendars.freeBusyGroup, '' is off).
 */
export function FreeBusySection({ draft }: { draft: OrgPolicyDraft }) {
  const nav = useAdminNavText();
  const { value, own, everyone } = draft.orgValue('calendars', 'freeBusyGroup');
  const [text, setText] = useState(value);
  // The field follows the scope picked in the scope bar and a discard. Set
  // while rendering, not in an effect: an effect left over from the first
  // render could run after the first keystroke and put the stored value back.
  const [shownValue, setShownValue] = useState(value);
  if (value !== shownValue) {
    setShownValue(value);
    setText(value);
  }
  const trimmed = text.trim().toLowerCase();
  const invalid = trimmed !== '' && !isValidEmail(trimmed);

  return (
    <SettingsSection
      id="free-busy"
      title={nav.section('org-calendars', 'free-busy')}
      description="Shares each user's busy times, not their events, with a group, so people can find a free time when they invite others."
    >
      <SettingItem
        label="Share free/busy with"
        description="A group everyone is in. Empty turns it off."
      >
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <input
            id="org-free-busy-group"
            type="email"
            inputMode="email"
            autoComplete="off"
            spellCheck={false}
            aria-label="Share free/busy with (group address)"
            aria-invalid={invalid}
            aria-describedby={invalid ? 'org-free-busy-group-error' : undefined}
            placeholder="staff@example.com"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              const next = e.target.value.trim().toLowerCase();
              if (next === '' || isValidEmail(next)) draft.setOrgValue('calendars', 'freeBusyGroup', next);
            }}
            className="h-9 w-full max-w-xs rounded-md border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-hidden sm:w-72"
          />
          {invalid && (
            <p id="org-free-busy-group-error" className="text-xs text-destructive">Enter a group address like staff@example.com.</p>
          )}
          <InheritNote
            draft={draft}
            own={own}
            everyone={everyone || 'off'}
            onReset={() => draft.clearOrgValue('calendars', 'freeBusyGroup')}
          />
        </div>
      </SettingItem>
      <div className={`space-y-1 ${noteClass}`} data-testid="org-free-busy-notes">
        <p>
          The share is added at each sign-in, so users who never sign in to Bulwark aren&apos;t covered. Stalwart needs Allow
          Directory Queries on.{' '}
          <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className={docsLinkClass}>
            How to set it up
          </a>
        </p>
      </div>
    </SettingsSection>
  );
}
