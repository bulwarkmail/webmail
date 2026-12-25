'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { SettingItem, SettingsSection } from '@/components/settings/settings-section';
import { isValidEmail } from '@/lib/validation';
import { InheritNote } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { docsLinkClass } from '@/components/admin/docs-link';
import { noteClass } from '@/components/admin/config-items';

const DOCS_URL = 'https://bulwarkmail.org/docs/guides/organisation/find-a-time';
const EXAMPLE_GROUP = 'staff@example.com';
/** The name of the Stalwart setting, as Stalwart's admin shows it. */
const DIRECTORY_SETTING = 'Allow Directory Queries';

/**
 * Organisation > Calendars > Free/busy sharing: a group that every user's
 * default calendar shares its free/busy with, applied by Bulwark at sign-in
 * (organisation.calendars.freeBusyGroup, '' is off).
 */
export function FreeBusySection({ draft }: { draft: OrgPolicyDraft }) {
  const t = useTranslations('admin.org.free_busy');
  const tOrg = useTranslations('admin.org');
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
      description={t('description')}
    >
      <SettingItem
        label={t('group')}
        description={t('group_hint')}
      >
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <input
            id="org-free-busy-group"
            type="email"
            inputMode="email"
            autoComplete="off"
            spellCheck={false}
            aria-label={t('group_field')}
            aria-invalid={invalid}
            aria-describedby={invalid ? 'org-free-busy-group-error' : undefined}
            placeholder={EXAMPLE_GROUP}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              const next = e.target.value.trim().toLowerCase();
              if (next === '' || isValidEmail(next)) draft.setOrgValue('calendars', 'freeBusyGroup', next);
            }}
            className="h-9 w-full max-w-xs rounded-md border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-hidden sm:w-72"
          />
          {invalid && (
            <p id="org-free-busy-group-error" className="text-xs text-destructive">{t('invalid', { example: EXAMPLE_GROUP })}</p>
          )}
          <InheritNote
            draft={draft}
            own={own}
            everyone={everyone || tOrg('value_off')}
            onReset={() => draft.clearOrgValue('calendars', 'freeBusyGroup')}
          />
        </div>
      </SettingItem>
      <div className={`space-y-1 ${noteClass}`} data-testid="org-free-busy-notes">
        <p>
          {t('note', { setting: DIRECTORY_SETTING })}{' '}
          <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className={docsLinkClass}>
            {t('docs')}
          </a>
        </p>
      </div>
    </SettingsSection>
  );
}
