import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { loginFingerprint } from './login-fingerprint';

/**
 * The account a notification is for, or null. A cookie slot goes to whoever
 * signs in next, so a day-old notification has to still mean the same login.
 */
export async function loginOfNotification({ slot, login }: { slot?: number; login?: string }): Promise<AccountEntry | null> {
  const entry = useAccountStore.getState().accounts.find((account) => account.cookieSlot === slot);
  if (!entry || !login) return null;
  return (await loginFingerprint(entry.serverUrl, entry.username)) === login ? entry : null;
}
