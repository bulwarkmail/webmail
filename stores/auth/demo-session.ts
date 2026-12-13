import { JMAPClient } from '@/lib/jmap/client';
import { useAccountStore } from '@/stores/account-store';
import { debug } from '@/lib/debug';
import { clearAllStores } from '@/lib/account-state-manager';
import type { AuthState, AuthSet, AuthGet } from './types';
import { holdClient } from './connected-clients';
import { loadIdentities } from './identities';
import { initializeFeatureStores, notifySignedIn, getClientRateLimitState } from './session-activation';

/** The demo mode's sign-in. */

/** Server URL recorded on the demo accounts; nothing is ever sent to it. */
export const DEMO_SERVER_URL = 'https://demo.example.com';

export function demoActions(set: AuthSet, get: AuthGet): Pick<AuthState, 'loginDemo'> {
  return {
    loginDemo: async () => {
      set({ isLoading: true, error: null, isRateLimited: false, rateLimitUntil: null });
      try {
        // Clear all store data before re-initializing with fresh demo data
        clearAllStores();

        const { DemoJMAPClient } = await import('@/lib/demo/demo-client');
        const { seedDemoPreferences } = await import('@/lib/demo/demo-preferences');
        // Two logins: the work account (primary, with the shared Support
        // mailbox) and a personal account with mail and contacts, so the account
        // switcher and the merged inbox have more than one source.
        const client = new DemoJMAPClient('work');
        const personal = new DemoJMAPClient('personal');
        await Promise.all([client.connect(), personal.connect()]);

        const username = client.getUsername();
        const { identities, primaryIdentity } = loadIdentities(await client.getIdentities(), username);
        initializeFeatureStores(client);

        // Register the account entries so the account switcher shows
        // names and avatars, and the unified views find both clients.
        const accountStore = useAccountStore.getState();
        const displayName = primaryIdentity?.name || 'Nora Lindqvist';
        const register = (demoClient: InstanceType<typeof DemoJMAPClient>, label: string, isDefault: boolean) => {
          const email = demoClient.getUsername();
          const id = accountStore.addAccount({
            label,
            serverUrl: DEMO_SERVER_URL,
            username: email,
            authMode: 'basic',
            rememberMe: false,
            displayName,
            email,
            lastLoginAt: Date.now(),
            isConnected: true,
            hasError: false,
            isDefault,
          });
          // The registry is typed for the real client; the unified views only
          // use the IJMAPClient surface, which the demo client implements.
          holdClient(id, demoClient as unknown as JMAPClient);
          return id;
        };
        const demoAccountId = register(client, 'Meridian Labs', true);
        register(personal, 'Personal', false);
        accountStore.setActiveAccount(demoAccountId);
        seedDemoPreferences();

        set({
          isAuthenticated: true,
          isLoading: false,
          serverUrl: 'demo.example.com',
          username,
          client,
          ...getClientRateLimitState(client),
          identities,
          primaryIdentity,
          authMode: 'basic',
          rememberMe: false,
          accessToken: null,
          tokenExpiresAt: null,
          connectionLost: false,
          error: null,
          activeAccountId: demoAccountId,
          isDemoMode: true,
        });
        notifySignedIn(get());
        return true;
      } catch (error) {
        debug.error('Demo login error:', error);
        set({
          isLoading: false,
          error: 'generic',
          isAuthenticated: false,
          isRateLimited: false,
          rateLimitUntil: null,
          client: null,
        });
        return false;
      }
    },
  };
}
