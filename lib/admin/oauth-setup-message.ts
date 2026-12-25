import { STALWART_SCOPE_FULL } from '@/lib/oauth/scopes';

/** The answer of a successful POST /api/admin/oauth/setup, as far as the page reads it. */
export interface OAuthSetupResult {
  action?: string;
  issuerUrl?: string;
  origin?: string;
  redirectUriCount?: number;
  mobileClient?: string;
  mobileClientId?: string;
  mobileRedirectUri?: string;
  stalwartScopes?: unknown;
  fullAccessRequested?: boolean;
  revokeOnSignOutTurnedOff?: boolean;
  postLogoutRedirectUri?: string;
}

/** `t` of the admin.auth namespace. */
export type Translate = (key: string, values?: Record<string, string | number>) => string;

/** What the admin page says after "Set up with Stalwart" worked. */
export function oauthSetupSuccessMessage(data: OAuthSetupResult, t: Translate): string {
  const mobile = data.mobileClient === 'created' || data.mobileClient === 'updated'
    ? t('done_mobile', { status: data.mobileClient, id: data.mobileClientId ?? '', uri: data.mobileRedirectUri ?? '' })
    : data.mobileClient === 'failed'
      ? t('done_mobile_failed', { id: data.mobileClientId ?? '' })
      : '';
  const scopes: string[] = Array.isArray(data.stalwartScopes) ? data.stalwartScopes : [];
  const limited = data.fullAccessRequested && scopes.length > 0 && !scopes.includes(STALWART_SCOPE_FULL)
    ? t('done_limited')
    : '';
  const logout = data.postLogoutRedirectUri
    ? t('done_logout', { uri: data.postLogoutRedirectUri })
    : '';
  const consent = data.revokeOnSignOutTurnedOff
    ? t('done_consent')
    : '';
  // Sessions from before hold tokens of the old client set-up (another
  // client, secret or scopes). Stalwart refuses to renew them with
  // invalid_grant, which otherwise looks like something broke (#1611).
  const signInAgain = t('done_sign_in_again');
  const client = t('done_client', {
    action: data.action ?? '',
    issuer: data.issuerUrl ?? '',
    count: data.redirectUriCount ?? 0,
    origin: data.origin ?? '',
  });
  return [client, mobile, limited, logout, consent, signInAgain].filter(Boolean).join(' ');
}
