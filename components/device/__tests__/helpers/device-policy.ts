import { DEFAULT_ORGANISATION_POLICY, type OrganisationPolicy } from '@/lib/admin/organisation-policy';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { usePolicyStore } from '@/stores/policy-store';

/** The organisation's device rules, the rest of the policy at its defaults. */
export function setDevices(devices: Partial<OrganisationPolicy['devices']>) {
  const policy = { ...DEFAULT_POLICY, organisation: { ...DEFAULT_ORGANISATION_POLICY, devices: { ...DEFAULT_ORGANISATION_POLICY.devices, ...devices } } };
  usePolicyStore.setState({ policy, rawPolicy: policy, subject: null, loaded: true });
}
