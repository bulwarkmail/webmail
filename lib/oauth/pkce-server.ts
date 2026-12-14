import { randomBytes, createHash } from 'node:crypto';

export function generateCodeVerifierServer(): string {
  return randomBytes(32).toString('base64url');
}

export function generateCodeChallengeServer(verifier: string): string {
  const hash = createHash('sha256').update(verifier).digest();
  return hash.toString('base64url');
}

export function generateStateServer(): string {
  return randomBytes(32).toString('base64url');
}
