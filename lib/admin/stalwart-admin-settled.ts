"use client";

import { useSyncExternalStore } from "react";

// Whether the question "may one of the signed-in accounts open the admin
// console" has been answered on this page (hooks/use-stalwart-admin.ts): a
// login said "admin", or every login asked so far has answered. Until then
// "not an admin" only means nobody has said so yet. Shared by every caller.
let settled = false;
let pending = 0;
const listeners = new Set<() => void>();

function settle(): void {
  if (settled) return;
  settled = true;
  for (const listener of listeners) listener();
}

/** A login is being asked. */
export function stalwartAdminAsked(): void {
  pending += 1;
}

/** A login answered, or its request failed; `admin` when it said yes. */
export function stalwartAdminAnswered(admin: boolean): void {
  pending = Math.max(0, pending - 1);
  if (admin || pending === 0) settle();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** Whether useStalwartAdmin's answer is in yet. */
export function useStalwartAdminSettled(): boolean {
  return useSyncExternalStore(subscribe, () => settled, () => false);
}

/** For tests. */
export function resetStalwartAdminSettled(): void {
  settled = false;
  pending = 0;
}
