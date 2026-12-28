import type { ComponentType } from 'react';
import { useOrgPolicyDraft, useOrgScopeStore, EVERYONE } from '../../use-org-policy-draft';

type Draft = ReturnType<typeof useOrgPolicyDraft>;

/** The draft of the last render. */
export let latest: Draft | null = null;

/** A page with one section on a draft of its own, once the policy has loaded. */
export function harness(Section: ComponentType<{ draft: Draft }>) {
  return function Harness() {
    const draft = useOrgPolicyDraft('test');
    latest = draft;
    if (draft.loading) return null;
    return <Section draft={draft} />;
  };
}

/** No draft yet, and the policy for everyone picked. */
export function resetDraft() {
  latest = null;
  useOrgScopeStore.setState({ scopeId: EVERYONE });
}
