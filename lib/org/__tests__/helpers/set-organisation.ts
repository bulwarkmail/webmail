import { DEFAULT_POLICY, type SettingsPolicy } from '@/lib/admin/types';
import { DEFAULT_ORGANISATION_POLICY, type OrganisationPolicy } from '@/lib/admin/organisation-policy';
import { usePolicyStore } from '@/stores/policy-store';

/** The policy a user got: these organisation settings, with the signature locked or not. */
export function setOrganisation(organisation: Partial<OrganisationPolicy>, locked = false) {
  const policy: SettingsPolicy = {
    ...DEFAULT_POLICY,
    restrictions: locked ? { signature: { locked: true } } : {},
    organisation: { ...DEFAULT_ORGANISATION_POLICY, ...organisation },
  };
  usePolicyStore.setState({ policy, rawPolicy: policy, subject: null });
}
