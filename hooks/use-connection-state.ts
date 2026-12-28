"use client";

import { useBrowserOnline } from "@/hooks/use-browser-online";
import { serverKey, useOfflineStore } from "@/lib/offline/state";
import { keptCopyUsable } from "@/lib/offline/availability";
import { useAuthStore } from "@/stores/auth-store";

export interface ConnectionState {
  /** No network, or the open account's mail server can't be reached. */
  offline: boolean;
  /**
   * Changes to messages still work: online, or the account keeps its mail on this
   * device and the change waits for the connection. Folders, rules and sharing
   * always need the server.
   */
  canChangeMail: boolean;
}

/** What the menus go by to grey out what can't work without a connection. */
export function useConnectionState(): ConnectionState {
  const account = useAuthStore((s) => s.activeAccountId);
  const server = useAuthStore((s) => s.serverUrl);
  const browserOnline = useBrowserOnline();
  const storeOffline = useOfflineStore((s) => s.browserOffline || (!!server && s.downServers.includes(serverKey(server))));
  const keepsMail = useOfflineStore((s) => !!account && s.enabled.includes(account));
  const offline = !browserOnline || storeOffline;
  return { offline, canChangeMail: !offline || (keepsMail && keptCopyUsable(account)) };
}
