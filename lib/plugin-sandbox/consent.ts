// Queue for plugin permission-consent requests.
//
// On first enable the plugin store posts a ConsentRequest here; the
// `PluginConsentDialog` component renders the head and resolves the promise
// when the user accepts or rejects. The store persists the granted set in
// `plugin.grantedPermissions` so future enables don't re-prompt.

import type { Permission } from '../plugin-types';
import { generateUUID } from '../uuid';
import { createListeners } from '../listeners';

export interface ConsentRequest {
  id: string;
  pluginId: string;
  pluginName: string;
  permissions: Permission[];
  /** Where the plugin may send data, shown under http:fetch / http:post. */
  httpOrigins?: string[];
  apiPostPaths?: string[];
  /** An update to this version asks for these on top of what the user allowed before. */
  updatedTo?: string;
  resolve: (granted: boolean | null) => void;
}

const queue: ConsentRequest[] = [];
const listeners = createListeners();

/** Resolves to the user's answer, or null when the question was closed without one (cancelConsents): a no, but not one to remember. */
export function requestConsent(
  pluginId: string,
  pluginName: string,
  permissions: Permission[],
  targets: { httpOrigins?: string[]; apiPostPaths?: string[] } = {},
  opts: { updatedTo?: string } = {},
): Promise<boolean | null> {
  return new Promise<boolean | null>((resolve) => {
    queue.push({ id: generateUUID(), pluginId, pluginName, permissions, ...targets, ...(opts.updatedTo ? { updatedTo: opts.updatedTo } : {}), resolve });
    listeners.notify();
  });
}

export function head(): ConsentRequest | null {
  return queue[0] ?? null;
}

export function resolveHead(granted: boolean): void {
  const entry = queue.shift();
  if (!entry) return;
  try { entry.resolve(granted); } catch { /* ignore */ }
  listeners.notify();
}

/** Close every question unanswered: the account it was asked in is no longer the active one. */
export function cancelConsents(): void {
  const open = queue.splice(0);
  if (open.length === 0) return;
  for (const entry of open) {
    try { entry.resolve(null); } catch { /* ignore */ }
  }
  listeners.notify();
}

export const subscribe = listeners.subscribe;
