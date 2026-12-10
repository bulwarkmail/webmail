/** Byte helpers for lib/pqc. WebCrypto takes ArrayBuffer-backed views only. */

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

const CANONICAL_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/**
 * Canonical standard base64 only (RFC 4648 section 4): padding present, no whitespace or other
 * characters, and no stray bits in the last character, so every byte string has exactly one
 * text. Throws on anything else, where `atob` would have taken it.
 */
export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  if (typeof text !== 'string' || !CANONICAL_BASE64.test(text)) throw new TypeError('Expected canonical base64');
  const binary = atob(text);
  // Unused bits in the last character must be zero: re-encoding gives the same text.
  if (btoa(binary) !== text) throw new TypeError('Expected canonical base64');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function utf8(text: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>;
}

/** A copy WebCrypto accepts whatever the view's buffer is. */
export function buffer(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(bytes);
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function subtle(): SubtleCrypto {
  const value = typeof crypto !== 'undefined' ? crypto.subtle : undefined;
  if (!value) throw new Error('This page has no WebCrypto (crypto.subtle)');
  return value;
}
