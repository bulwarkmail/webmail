import { SLOT_SIGN_INS_KEY, slotHolders } from '@/lib/auth/slot-sign-ins';
import { onAccountRemoved } from '@/stores/account-store';

function holds(list: string | null, accountId: string): boolean {
  try {
    return !!slotHolders(JSON.parse(list ?? '[]'))?.some((entry) => entry.id === accountId);
  } catch {
    return false;
  }
}

/** Calls `listener` when `accountId` signs out, in this window or in another one of this browser. */
export function onAccountSignedOut(accountId: string, listener: () => void): () => void {
  const stop = onAccountRemoved((id) => { if (id === accountId) listener(); });
  // The record of sign-ins, not the account list: a window that never knew the account writes that one without it.
  const onStorage = (event: StorageEvent) => {
    if (event.key === SLOT_SIGN_INS_KEY && holds(event.oldValue, accountId) && !holds(event.newValue, accountId)) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    stop();
    window.removeEventListener('storage', onStorage);
  };
}
