/**
 * Credentials between windows, sealed for the window that asked. The request
 * carries a throwaway public key, and the answer can only be opened with the
 * private key, which is not extractable and never leaves that window. So a
 * listener on the channel, such as a privileged plugin frame, hears no
 * credential go by.
 *
 * A BroadcastChannel has no way to hand over a MessagePort, and a window the
 * desktop bridge opens has no opener to send one through.
 *
 * ECDH P-256 straight into AES-256-GCM (`p256-aesgcm`). App lock rows from
 * before X-Wing open with the same construction (lib/app-lock/vault.ts).
 */

import { ALG_P256_AESGCM, type SealedBox } from '@/lib/pqc/ids';

export function canSealSessions(): boolean {
  return typeof crypto !== 'undefined' && !!crypto.subtle;
}

const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;
const AES = { name: 'AES-GCM', length: 256 } as const;

function toBase64(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < view.length; i++) binary += String.fromCharCode(view[i]);
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** `p256-aesgcm`: older windows' answers and app lock rows from before X-Wing carry no `alg`. */
export interface LegacySealedAnswer {
  alg?: typeof ALG_P256_AESGCM;
  publicKey: JsonWebKey;
  iv: string;
  data: string;
}

export type SealedAnswer = LegacySealedAnswer | SealedBox;

export interface SessionOpener {
  publicKey: JsonWebKey;
  open<T>(sealed: SealedAnswer): Promise<T>;
}

async function deriveKey(privateKey: CryptoKey, peer: JsonWebKey): Promise<CryptoKey> {
  const publicKey = await crypto.subtle.importKey('jwk', peer, ECDH, false, []);
  return crypto.subtle.deriveKey({ name: 'ECDH', public: publicKey }, privateKey, AES, false, ['encrypt', 'decrypt']);
}

function isLegacyAnswer(sealed: unknown): sealed is LegacySealedAnswer {
  if (!sealed || typeof sealed !== 'object') return false;
  const answer = sealed as Record<string, unknown>;
  // A value that names a version is never read the old way, whatever else it says.
  return answer.v === undefined && (answer.alg === undefined || answer.alg === ALG_P256_AESGCM)
    && !!answer.publicKey && typeof answer.publicKey === 'object' && typeof answer.iv === 'string' && typeof answer.data === 'string';
}

/** Opens a `p256-aesgcm` value with the P-256 private key it was sealed for. */
export async function openLegacySealed<T>(privateKey: CryptoKey, sealed: SealedAnswer): Promise<T> {
  if (!isLegacyAnswer(sealed)) throw new Error('Not a P-256 sealed value');
  const key = await deriveKey(privateKey, sealed.publicKey);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(sealed.iv) }, key, fromBase64(sealed.data));
  return JSON.parse(new TextDecoder().decode(plain)) as T;
}

/** A stored P-256 private key (app lock's from before X-Wing), ready for openLegacySealed. */
export function importLegacyPrivateKey(stored: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey('jwk', stored, ECDH, false, ['deriveKey']);
}

/** Seals with P-256: only for a window or record that knows nothing newer. */
export async function sealLegacy(requester: JsonWebKey, value: unknown): Promise<LegacySealedAnswer> {
  const pair = await crypto.subtle.generateKey(ECDH, false, ['deriveKey']);
  const key = await deriveKey(pair.privateKey, requester);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(value)));
  return { alg: ALG_P256_AESGCM, publicKey: await crypto.subtle.exportKey('jwk', pair.publicKey), iv: toBase64(iv), data: toBase64(data) };
}

/** The asking window's side: a key to send along, and what opens the answer. */
export async function createSessionOpener(): Promise<SessionOpener> {
  const pair = await crypto.subtle.generateKey(ECDH, false, ['deriveKey']);
  return {
    publicKey: await crypto.subtle.exportKey('jwk', pair.publicKey),
    open: <T>(sealed: SealedAnswer) => openLegacySealed<T>(pair.privateKey, sealed),
  };
}

/** The answering window's side. */
export async function sealFor(requester: JsonWebKey, value: unknown): Promise<SealedAnswer> {
  return sealLegacy(requester, value);
}

/** Says which credential the server refused without saying what it is. */
export async function credentialFingerprint(header: string): Promise<string> {
  return toBase64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(header)));
}
