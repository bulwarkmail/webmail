import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useAuthStore } from "@/stores/auth-store";

/** A signed-in login and its JMAP client. */
export interface AccountClient {
  localAccountId: string;
  client: IJMAPClient;
}

/**
 * The connected logins whose client offers a capability (calendars,
 * contacts), in the accounts' order, each with its client.
 */
export function connectedAccountClients(
  accounts: ReadonlyArray<{ id: string; isConnected: boolean }>,
  supports: (client: IJMAPClient) => boolean,
): AccountClient[] {
  const getClientForAccount = useAuthStore.getState().getClientForAccount;
  const pairs: AccountClient[] = [];
  for (const account of accounts) {
    if (!account.isConnected) continue;
    const client = getClientForAccount(account.id);
    if (!client || !supports(client)) continue;
    pairs.push({ localAccountId: account.id, client });
  }
  return pairs;
}
