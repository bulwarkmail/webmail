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
  resolve: (granted: boolean) => void;
}

const queue: ConsentRequest[] = [];
const listeners = createListeners();

export function requestConsent(
  pluginId: string,
  pluginName: string,
  permissions: Permission[],
  targets: { httpOrigins?: string[]; apiPostPaths?: string[] } = {},
  opts: { updatedTo?: string } = {},
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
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

export const subscribe = listeners.subscribe;
