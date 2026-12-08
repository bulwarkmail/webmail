/**
 * The server refused an identity's signature (Identity/set answers
 * invalidProperties on htmlSignature or textSignature). Stalwart refuses one
 * over its size limit: 2047 bytes up to 1.2.1, `maxSignatureSize` from 1.2.2
 * (100 KB by default, set by the admin). No server tells a client its
 * limit, so the editor learns it from this refusal (#2032).
 */
export class SignatureRefusedError extends Error {
  constructor(description?: string) {
    super(description || 'The server refused the signature');
    this.name = 'SignatureRefusedError';
  }
}

/** Throws SignatureRefusedError when a SetError is about a signature field. */
export function throwIfSignatureRefused(error: { type?: string; properties?: unknown; description?: string } | undefined): void {
  if (error?.type !== 'invalidProperties' || !Array.isArray(error.properties)) return;
  if (error.properties.some((p) => p === 'htmlSignature' || p === 'textSignature')) {
    throw new SignatureRefusedError(error.description);
  }
}
