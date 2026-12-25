import { createHmac, randomUUID } from 'node:crypto';

/** What the platform signs its tokens with: BULWARK_JWT_AUTH_SECRET in the tests. */
export const SECRET = 'j'.repeat(40);

/** The platform's token that opens `mailbox`, good for a minute. */
export function mintJwt(mailbox: string) {
  const now = Math.floor(Date.now() / 1000);
  const b64url = (s: string) => Buffer.from(s).toString('base64url');
  const h = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const p = b64url(JSON.stringify({ iss: 'platform-api/webmail', iat: now, exp: now + 60, jti: randomUUID(), mailbox }));
  return `${h}.${p}.${createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url')}`;
}
