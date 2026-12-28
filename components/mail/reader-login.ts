import type { Email } from "@/lib/jmap/types";
import { loginClientOf } from "@/lib/login-client";
import { useAuthStore } from "@/stores/auth-store";
import type { StoreGet } from "@/stores/email/types";

/**
 * The login a message in the reader is read and written through: its stamp,
 * else the login whose folder is browsed. Null when no login is named.
 */
export function readerLoginOf(get: StoreGet, email: Pick<Email, 'sourceClientAccountId'> | null | undefined): string | null {
  return email?.sourceClientAccountId ?? get().viewingAccountId ?? useAuthStore.getState().activeAccountId ?? null;
}

/**
 * Whether the reader can show `email` as `login`'s message: it still reads
 * as that login's, and that login still has its client. A login that went
 * away takes its messages with it, since through any other login their ids
 * name other messages.
 */
export function stillLoginsMessage(get: StoreGet, email: Pick<Email, 'sourceClientAccountId'> | null | undefined, login: string | null): boolean {
  if (readerLoginOf(get, email) !== login) return false;
  return login ? !!loginClientOf(login) : !!useAuthStore.getState().client;
}
