import type { Email } from '@/lib/jmap/types';
import type { EmailBlobContext, StoreGet } from '@/stores/email/types';
import { resolveEmailBlobContext } from '@/stores/email/routing';
import { useAuthStore } from '@/stores/auth-store';
import { loginClientOf } from '@/lib/login-client';

/**
 * What a message is: the login it is read through, the JMAP account it is
 * in, and its id. Ids repeat across logins and across the accounts one login
 * reaches (a shared mailbox, a group), so the id alone names several
 * messages.
 */
export interface MessageIdentity {
  login: string;
  account: string;
  id: string;
}

/**
 * The identity of `email` as the reader reads it when the message is opened
 * (resolveEmailBlobContext): `source` when the view hands one in (a Pro tab,
 * a link), else its stamps, else the browsed login and folder. The login's
 * own account fills in an account the context leaves open. Null when no
 * login reaches the message.
 *
 * Read it once per opened message and keep it (useQuickReply): for an
 * unstamped row the browsed folder decides the account, and a search started
 * while the message stays open changes what that rule answers.
 */
export function messageIdentity(
  get: StoreGet | null, email: Pick<Email, 'id' | 'sourceClientAccountId' | 'sourceAccountId'>,
  source?: EmailBlobContext | null,
): MessageIdentity | null {
  const auth = useAuthStore.getState();
  const context = source ?? resolveEmailBlobContext(get, email, auth.client);
  const login = context.clientAccountId ?? email.sourceClientAccountId ?? auth.activeAccountId ?? null;
  if (!login) return null;
  const account = context.accountId ?? email.sourceAccountId ?? loginClientOf(login)?.getAccountId();
  if (!account) return null;
  return { login, account, id: email.id };
}

/**
 * The key of a message shown in a view: its identity, or, when no login
 * reaches it (a view outside any session), its id alone.
 */
export function messageKeyOf(identity: MessageIdentity | null, email: Pick<Email, 'id'>): string {
  return identity
    ? JSON.stringify([identity.login, identity.account, identity.id])
    : JSON.stringify(['', '', email.id]);
}
