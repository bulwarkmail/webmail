/**
 * Fan-out of live push state changes to whatever is on screen.
 *
 * The push bindings (lib/push-bindings.ts) live at the app level, so the
 * calendar, contacts and files pages get changes too, not only the mail view
 * (#1349). Each surface subscribes here while it is mounted and picks out the
 * data types it shows.
 */

import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { StateChange } from '@/lib/jmap/core/protocol';
import type { PushRole } from '@/lib/push-bindings';
import { createListeners } from '@/lib/listeners';

export type PushStateListener = (change: StateChange, client: IJMAPClient, role: PushRole) => void;

const listeners = createListeners<Parameters<PushStateListener>>();

/** Subscribes to every login's push changes; returns the unsubscribe. */
export const subscribePushStateChanges = listeners.subscribe;

export const emitPushStateChange = listeners.notify;

/** Whether a change touches any of the given data types, in any account. */
export function changesAnyType(change: StateChange, types: readonly string[]): boolean {
  return Object.values(change.changed).some((c) => !!c && types.some((t) => t in c));
}
