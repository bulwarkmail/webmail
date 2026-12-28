import type { NextRequest } from 'next/server';
import { configManager } from '@/lib/admin/config-manager';
import { resolveTrustedJmapUrl } from '@/lib/admin/jmap-servers';
import { readSlotAccount, SLOT_ACCOUNT_HEADER, SLOT_HEADER, type SlotAccount } from '@/lib/auth/slot-account';
import { normalizeJmapServerUrl } from '@/lib/auth/verify-jmap-auth';
import { withoutTrailingSlashes } from '@/lib/http-url';
import { readStalwartAuthContextFromStore, type StalwartAuthContext } from '@/lib/stalwart/auth-context';
import { configuredJmapServers, configuredJmapServerUrl } from '@/lib/stalwart/upstream';

/** As the sign-in stores it. */
function normalized(serverUrl: string): string {
  try {
    return withoutTrailingSlashes(normalizeJmapServerUrl(serverUrl));
  } catch {
    return withoutTrailingSlashes(serverUrl);
  }
}

/** Whether the account the page means is the one signed in to the slot: another tab may have given the slot away. */
export function isSlotAccount(
  login: Pick<StalwartAuthContext, 'serverUrl' | 'username' | 'accountName'>,
  { serverUrl, username }: SlotAccount,
): boolean {
  const server = resolveTrustedJmapUrl(serverUrl, configuredJmapServerUrl(), configuredJmapServers()) ?? serverUrl;
  const name = username.toLowerCase();
  return normalized(server) === normalized(login.serverUrl)
    && (name === login.username.toLowerCase() || name === login.accountName?.toLowerCase());
}

/**
 * Whether a request names a cookie slot and an account, and the slot holds a sign-in of
 * another one. An empty slot is the route's to answer. The account is compared when the
 * window names one.
 */
export async function slotHoldsAnotherAccount(request: NextRequest): Promise<boolean> {
  const account = readSlotAccount(request.headers.get(SLOT_ACCOUNT_HEADER));
  const slot = request.headers.get(SLOT_HEADER);
  if (!account || !slot || !/^\d+$/.test(slot)) return false;
  const login = readStalwartAuthContextFromStore(request.cookies as never, Number(slot));
  if (!login) return false;
  await configManager.ensureLoaded();
  return !isSlotAccount(login, account);
}
