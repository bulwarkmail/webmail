/**
 * What the organisation says about a login's tags: the policy of that login's
 * own domain and groups, not the active one's.
 */

import type { SettingsPolicy } from '@/lib/admin/types';
import { isRecord } from '@/lib/is-record';
import { accountSubjectPending, subjectForAccount } from '@/lib/org/account-subjects';
import { useAuthStore } from '@/stores/auth-store';
import { policyKeywordList } from '@/stores/policy-keywords';
import { isPolicyAnswered, usePolicyStore } from '@/stores/policy-store';
import type { KeywordDefinition } from '@/stores/settings-keywords';

type PolicyState = ReturnType<typeof usePolicyStore.getState>;

export interface TagPolicy {
  /** Whether people have tags of their own; else everyone sees the admin's. */
  allowed: boolean;
  /** Whether that is known for this login. Until then nothing of its account is read or written. */
  settled: boolean;
  /** The admin's own list, also what people start with; null for none. */
  adminTags: KeywordDefinition[] | null;
}

// One list per value: a new one each time would draw every tag again.
const lists = new Map<string, KeywordDefinition[] | null>();

function adminTagsOf(policy: Partial<SettingsPolicy> | undefined): KeywordDefinition[] | null {
  const source = isRecord(policy?.defaults) ? policy.defaults.emailKeywords : undefined;
  if (source === undefined) return null;
  const key = JSON.stringify(source);
  let list = lists.get(key);
  if (list === undefined) {
    if (lists.size > 20) lists.clear();
    list = policyKeywordList(source);
    lists.set(key, list);
  }
  return list;
}

// The policy of the logins that aren't active, worked out once per policy and groups.
const others = new Map<string, { raw: unknown; subject: unknown; policy: SettingsPolicy }>();

function policyOf(login: string, state: PolicyState): SettingsPolicy {
  const subject = subjectForAccount(login);
  if (subject === state.subject) return state.policy;
  const known = others.get(login);
  if (known && known.raw === state.rawPolicy && JSON.stringify(known.subject) === JSON.stringify(subject)) return known.policy;
  const policy = state.resolveFor(subject);
  others.set(login, { raw: state.rawPolicy, subject, policy });
  return policy;
}

export function tagPolicy(loginId?: string | null, state: PolicyState = usePolicyStore.getState()): TagPolicy {
  const other = loginId && loginId !== useAuthStore.getState().activeAccountId ? loginId : null;
  const policy = other ? policyOf(other, state) : state.policy;
  const allowed = policy === state.policy
    ? state.isFeatureEnabled('customKeywordsEnabled') && !state.isSettingLocked('emailKeywords')
    : (state.demoFeatureOverrides.customKeywordsEnabled ?? policy.features.customKeywordsEnabled) !== false && policy.restrictions.emailKeywords?.locked !== true;
  const isPending = (state.rawPolicy?.scopes ?? []).length > 0 && (other ? accountSubjectPending(other) : state.subjectPending);
  return { allowed, settled: isPolicyAnswered(state) && !isPending, adminTags: adminTagsOf(policy) };
}
