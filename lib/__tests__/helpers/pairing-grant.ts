import type { PairingGrant } from '@/lib/auth/pairing-store';

/** The grant of a public OAuth client on https://mail.example.org, issued now. */
export function oauthGrant(overrides: Partial<Extract<PairingGrant, { flow: 'oauth' }>> = {}): PairingGrant {
  return {
    flow: 'oauth',
    serverUrl: 'https://mail.example.org',
    serverId: null,
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    expiresIn: 3600,
    issuedAt: Date.now(),
    tokenEndpoint: 'https://mail.example.org/auth/token',
    clientId: 'bulwark-webmail',
    confidential: false,
    trusted: true,
    ...overrides,
  };
}
