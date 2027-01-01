import { useAuthStore } from "@/stores/auth-store";
import { usePolicyStore } from "@/stores/policy-store";
import { useSettingsStore } from "@/stores/settings-store";
import { resolveActiveRelayUrl } from "@/lib/push-relays";

export function usePushAccount() {
  const client = useAuthStore((state) => state.client);
  const loginId = useAuthStore((state) => state.activeAccountId);
  const username = useAuthStore((state) => state.username);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const isDemoMode = useAuthStore((state) => state.isDemoMode);
  const pushNotifyInboxOnly = useSettingsStore(
    (state) => state.pushNotifyInboxOnly,
  );
  const policyLoaded = usePolicyStore((state) => state.loaded);
  const policyPartial = usePolicyStore((state) => state.partial);
  const policySource = usePolicyStore((state) => state.source);
  const policy = usePolicyStore((state) => state.policy);
  // The public subset sent before sign-in strips pushRelays/pushRelayUrl,
  // and a failed fetch without a cached copy falls back to empty defaults:
  // neither may be read as "the organisation has no relay" (#2128).
  const policyReady = policyLoaded && !policyPartial && policySource !== "fallback";
  const userPushRelayUrl = useSettingsStore((state) => state.pushRelayUrl);
  const accountId = client?.getAccountId() ?? null;
  // Empty when no relay may be used (third-party traffic off, no own relay).
  const relayBaseUrl = resolveActiveRelayUrl(policy, userPushRelayUrl);

  return { client, loginId, username, isAuthenticated, isDemoMode, pushNotifyInboxOnly, policyReady, accountId, relayBaseUrl };
}
