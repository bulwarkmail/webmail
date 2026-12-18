'use client';

import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { ListFilterChip, ListFilterRow } from '@/components/email/list-filter-chip';
import { TEAM_LIST_FILTERS, UNIFIED_TEAM_FILTER_KEY, toggleTeamListFilter, useTeamListFilter, type TeamListFilterKey } from '@/lib/team-mailboxes/list-filter';
import { useTeamOf, useUnifiedHasTeam } from './use-team';

const LABEL_KEY: Record<TeamListFilterKey, string> = {
  open: 'filter_open',
  mine: 'filter_mine',
  mentions: 'filter_mentions',
  notes: 'filter_notes',
};

/**
 * Open, Assigned to me, Mentions me and With notes, as chips above the list
 * of a team mailbox's folder (or a unified mailbox that includes a team
 * mailbox). One at a time: a chip is pressed while its filter is on and shows
 * a cross; a click on it again shows everything. `onChange` loads the list
 * again.
 */
export function TeamListFilters({ unified = false, loginId, accountId, onChange, className }: {
  /** True when rendering for a unified / cross-account mailbox view. */
  unified?: boolean;
  /** The login the folder is read through. */
  loginId: string | null | undefined;
  /** The folder's JMAP account (its owner); undefined for the user's own folders. */
  accountId: string | null | undefined;
  onChange: () => void;
  className?: string;
}) {
  const t = useTranslations('team_mailboxes');
  const tPlugin = useTranslations('plugin_list');
  const context = useTeamOf(!unified && loginId && accountId ? { sourceClientAccountId: loginId, sourceAccountId: accountId } : null);
  const unifiedHasTeam = useUnifiedHasTeam(unified);
  const active = useTeamListFilter((s) => s.active);
  const scopeKey = unified ? (unifiedHasTeam ? UNIFIED_TEAM_FILTER_KEY : null) : (context?.ref.key ?? null);
  const on = active && scopeKey && active.teamKey === scopeKey ? active.key : null;

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const seen = useRef({ scopeKey, on });
  useEffect(() => {
    const prev = seen.current;
    seen.current = { scopeKey, on };
    if (prev.scopeKey === scopeKey && prev.on !== on) {
      onChangeRef.current();
    }
  }, [scopeKey, on]);

  if (!scopeKey) return null;
  return (
    <ListFilterRow label={t('filter_label')} testId="team-list-filters" className={className}>
      {TEAM_LIST_FILTERS.map((key) => {
        const pressed = on === key;
        const label = t(LABEL_KEY[key]);
        return (
          <ListFilterChip
            key={key}
            label={label}
            pressed={pressed}
            title={pressed ? tPlugin('remove_filter', { label }) : undefined}
            onClick={() => toggleTeamListFilter(scopeKey, key)}
            data={{ 'data-team-filter': key }}
          />
        );
      })}
    </ListFilterRow>
  );
}
