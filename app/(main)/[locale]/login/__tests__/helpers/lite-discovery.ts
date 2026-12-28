/** What Stalwart relays for a domain whose directory is an outside OpenID provider. */
export const PROVIDER = {
  issuer: 'https://id.example.org',
  authorization_endpoint: 'https://id.example.org/authorize',
  token_endpoint: 'https://id.example.org/token',
  scopes_supported: ['openid', 'offline_access'],
};
/** What it answers for a domain it signs in itself. */
export const OWN = {
  issuer: 'https://mail.example.com',
  authorization_endpoint: 'https://mail.example.com/login',
  token_endpoint: 'https://mail.example.com/auth/token',
  scopes_supported: ['openid', 'offline_access'],
};
