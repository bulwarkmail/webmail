import { apiFetch } from '@/lib/browser-navigation';
import { IS_LITE } from '@/lib/lite';
import { accountNamed, generateAccountId, getMaxAccounts } from '@/lib/account-utils';
import { mailServerKey } from '@/lib/offline/state';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import type { ArchiveEnvelope, ArchiveOwner, ArchivedAccount } from './account-archive';

async function request(owner: ArchiveOwner, init: RequestInit = {}): Promise<{ envelope?: ArchiveEnvelope | null; renamed?: boolean }> {
  // The archive lives on this app's server; the static Lite build has none.
  if (IS_LITE) throw new Error('disabled');
  const res = await apiFetch('/api/account-archive', {
    cache: 'no-store', ...init,
    headers: {
      'x-archive-username': owner.username, 'x-archive-server': owner.serverUrl,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error : 'storage_failed');
  return body;
}

export async function fetchArchive(owner: ArchiveOwner): Promise<ArchiveEnvelope | null> {
  return (await request(owner)).envelope ?? null;
}
/** As fetchArchive, and whether a list saved before this account got its present name on the server can't be reached. */
export async function archiveStatus(owner: ArchiveOwner): Promise<{ saved: boolean; renamed: boolean }> {
  const { envelope, renamed } = await request(owner);
  return { saved: !!envelope, renamed: renamed === true };
}
export async function putArchive(owner: ArchiveOwner, envelope: ArchiveEnvelope): Promise<void> {
  await request(owner, { method: 'PUT', body: JSON.stringify({ envelope }) });
}
export async function removeArchive(owner: ArchiveOwner): Promise<void> {
  await request(owner, { method: 'DELETE' });
}

/**
 * This browser's accounts as the archive keeps them. With `includePasswords`,
 * an account signed in here with a plain password carries it; tokens and
 * accounts not signed in carry nothing.
 */
export function collectAccounts(includePasswords = false): ArchivedAccount[] {
  const auth = useAuthStore.getState();
  return useAccountStore.getState().accounts.map(a => {
    const entry: ArchivedAccount = { username: a.username, serverUrl: a.serverUrl, label: a.label, avatarColor: a.avatarColor };
    const password = includePasswords && a.authMode === 'basic' ? auth.getClientForAccount(a.id)?.getBasicPassword() : null;
    if (password) entry.password = password;
    return entry;
  });
}

/** The account id leaves out the port and path, so it can name an account of another server on the same host. */
function sameServer(account: AccountEntry, entry: ArchivedAccount): boolean {
  return mailServerKey(account.serverUrl) === mailServerKey(entry.serverUrl);
}

/** This browser's account under the archived name, or the one that had it before it was renamed on the server. */
function accountUnderName({ username, serverUrl }: ArchivedAccount): AccountEntry | undefined {
  const { accounts, getAccountById } = useAccountStore.getState();
  return accountNamed(accounts, username, serverUrl) ?? getAccountById(generateAccountId(username, serverUrl));
}

/** This browser's account for an archived one, on the same server. */
function accountFor(entry: ArchivedAccount): AccountEntry | undefined {
  const account = accountUnderName(entry);
  return account && sameServer(account, entry) ? account : undefined;
}

/**
 * Adds the archived accounts this browser lacks, each waiting for its own
 * sign-in, and gives the ones it has their archived label and colour. One
 * whose id an account of another server has is left out (`otherServer`).
 */
export function restoreAccounts(archived: ArchivedAccount[]): { added: number; updated: number; skipped: number; otherServer: number } {
  const store = useAccountStore.getState();
  let added = 0, updated = 0, skipped = 0, otherServer = 0;
  for (const entry of archived) {
    const existing = accountUnderName(entry);
    if (existing && !sameServer(existing, entry)) { otherServer++; continue; }
    if (existing) {
      store.updateAccount(existing.id, { ...(existing.username === entry.username ? { label: entry.label } : {}), avatarColor: entry.avatarColor });
      updated++;
      continue;
    }
    if (useAccountStore.getState().accounts.length >= getMaxAccounts()) { skipped++; continue; }
    const id = store.addAccount({
      username: entry.username, serverUrl: entry.serverUrl, authMode: 'basic', rememberMe: false,
      label: entry.label, displayName: entry.label, email: entry.username, lastLoginAt: 0,
      isConnected: false, hasError: true, isDefault: false, awaitingSignIn: true,
    });
    store.updateAccount(id, { avatarColor: entry.avatarColor });
    added++;
  }
  return { added, updated, skipped, otherServer };
}

/**
 * Restores the list, then signs in one by one to the accounts saved with a
 * password that are not signed in here yet. An account whose password no
 * longer works keeps waiting for a sign-in by hand.
 *
 * A restored sign-in is remembered only when the server allows it and the
 * account doing the restore was itself signed in with "Remember me": on a
 * shared computer, restoring must not leave long-lived sessions behind.
 */
export async function restoreArchive(archived: ArchivedAccount[], rememberMeAllowed: boolean) {
  const accounts = useAccountStore.getState();
  const active = accounts.accounts.find(a => a.id === accounts.activeAccountId);
  const rememberMe = rememberMeAllowed && !!active?.rememberMe;
  const result = restoreAccounts(archived);
  let signedIn = 0, signInFailed = 0, serverTooOld = 0;
  for (const entry of archived) {
    if (!entry.password) continue;
    const account = accountFor(entry);
    if (!account || account.authMode !== 'basic' || useAuthStore.getState().getClientForAccount(account.id)) continue;
    const outcome = await useAuthStore.getState().signInRestoredAccount(account.id, entry.password, rememberMe);
    if (outcome === true) signedIn++;
    else signInFailed++;
    // Its server is too old for Bulwark: the summary says so, not only that it failed.
    if (outcome === 'server_too_old') serverTooOld++;
  }
  const waiting = archived.filter(e => accountFor(e)?.awaitingSignIn).length;
  return { ...result, signedIn, signInFailed, serverTooOld, waiting };
}
