import { MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';

/**
 * The cookie slots of the accounts a support session set aside. Their
 * sign-ins stay in those slots (lib/impersonation/restore.ts), but the page's
 * account list no longer names them, so the slots are noted here for an
 * account added meanwhile to take another one. Numbers only, nothing about
 * the accounts. They count while the list holds an impersonated account.
 */
const PARKED_SLOTS_KEY = 'impersonation-parked-slots';

export function noteParkedSlots(slots: number[]): void {
  try {
    if (slots.length > 0) localStorage.setItem(PARKED_SLOTS_KEY, JSON.stringify(slots));
    else localStorage.removeItem(PARKED_SLOTS_KEY);
  } catch {
    /* no storage: the account list isn't kept across the handoff's reload either */
  }
}

export function readParkedSlots(): number[] {
  try {
    const slots: unknown = JSON.parse(localStorage.getItem(PARKED_SLOTS_KEY) ?? '[]');
    if (!Array.isArray(slots)) return [];
    return slots.filter((slot): slot is number => Number.isInteger(slot) && slot >= 0 && slot < MAX_ACCOUNT_SLOTS);
  } catch {
    return [];
  }
}
