'use client';

import { useTranslations } from 'next-intl';
import { SettingItem, SettingsSection } from '@/components/settings/settings-section';
import { InheritNote } from '../org-page';
import type { OrgPolicyDraft } from '../use-org-policy-draft';
import type { SettingRestriction } from '@/lib/admin/types';
import { useAdminNavText } from '@/components/admin/admin-nav-text';
import { docsLinkClass } from '@/components/admin/docs-link';
import { noteClass } from '@/components/admin/config-items';

const KEY = 'vacationBlockCalendar';
const DOCS_URL = 'https://bulwarkmail.org/docs/guides/organisation/out-of-office';

type Choice = 'users' | 'always' | 'never';

function choiceOf(r: SettingRestriction | undefined): Choice {
  if (r?.locked !== true) return 'users';
  return r.value === false ? 'never' : 'always';
}

const LABEL_KEYS: Record<Choice, string> = {
  users: 'choice_users',
  always: 'choice_always',
  never: 'choice_never',
};

/**
 * Organisation > Calendars > Out-of-office: whether an out-of-office reply
 * with dates puts a busy event in the user's calendar. Users choose by
 * default (on); a lock pins it on or off (restriction vacationBlockCalendar,
 * with its value).
 */
export function OutOfOfficeCalendarSection({ draft }: { draft: OrgPolicyDraft }) {
  const t = useTranslations('admin.org.out_of_office');
  const nav = useAdminNavText();
  const { value, own, everyone } = draft.restriction(KEY);
  const choice = choiceOf(value);
  const set = (next: Choice) => draft.setRestriction(KEY, next === 'users' ? undefined : { locked: true, value: next === 'always' });

  return (
    <SettingsSection
      id="out-of-office"
      title={nav.section('org-calendars', 'out-of-office')}
      description={t('description')}
    >
      <SettingItem
        label={t('label')}
        description={t('label_hint')}
      >
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <select
            id="org-ooo-block"
            aria-label={t('label')}
            value={choice}
            onChange={(e) => set(e.target.value as Choice)}
            className="h-9 w-full max-w-xs rounded-md border border-input bg-background px-2 text-sm text-foreground sm:w-72"
          >
            {(Object.keys(LABEL_KEYS) as Choice[]).map((c) => <option key={c} value={c}>{t(LABEL_KEYS[c])}</option>)}
          </select>
          <InheritNote
            draft={draft}
            own={own}
            everyone={t(LABEL_KEYS[choiceOf(everyone)])}
            onReset={() => draft.setRestriction(KEY, undefined)}
          />
        </div>
      </SettingItem>
      <div className={`space-y-1 ${noteClass}`} data-testid="org-ooo-notes">
        <p>
          {t('note')}{' '}
          <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className={docsLinkClass}>
            {t('docs')}
          </a>
        </p>
      </div>
    </SettingsSection>
  );
}
