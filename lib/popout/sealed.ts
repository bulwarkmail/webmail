/**
 * Credentials between windows, sealed for the window that asked. The request
 * carries throwaway public keys, and the answer can only be opened with the
 * matching private key, which never leaves that window. So a listener on the
 * channel, such as a privileged plugin frame, hears no credential go by.
 *
 * A BroadcastChannel has no way to hand over a MessagePort, and a window the
 * desktop bridge opens has no opener to send one through.
 *
 * Two schemes, because a window opened before a deploy and one opened after it
 * must still understand each other:
 *
 * - X-Wing (lib/pqc/seal.ts, purpose `bulwark-popout-seal-v2`), post-quantum
 *   hybrid. The request offers its key as an extra JWK member, `offers`, of the
 *   P-256 key: JWK readers ignore members they don't know (RFC 7517 §4), so an
 *   older answering window still reads the P-256 key and answers with it.
 * - ECDH P-256 straight into AES-256-GCM (`p256-aesgcm`), for older windows
 *   only: the answer when no X-Wing key is offered, and what an older answering
 *   window sends back. Also how app lock rows from before X-Wing open
 *   (lib/app-lock/vault.ts).
 *
 * A listener could strip `offers` from a request; it can't make a request the
 * real window opens, and a listener on the channel is same-origin code already.
 * lib/pqc loads only when a window asks or answers, never at boot.
 */

import { fromBase64 as fromCanonicalBase64 } from '@/lib/pqc/bytes';
import { ALG_P256_AESGCM, ALG_XWING, isKnownSealFormat, type SealedBox, type SealKeyOffer } from '@/lib/pqc/ids';

export function canSealSessions(): boolean {
  return typeof crypto !== 'undefined' && !!crypto.subtle;
}

const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;
const AES = { name: 'AES-GCM', length: 256 } as const;
const PURPOSE = 'bulwark-popout-seal-v2';
const XWING_PUBLIC_KEY_BYTES = 1216;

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

/** The asking window's P-256 key, with its X-Wing key offered next to it. */
export type SessionRequestKey = JsonWebKey & { offers?: SealKeyOffer[] };

export interface SessionOpener {
  publicKey: SessionRequestKey;
  open<T>(sealed: SealedAnswer): Promise<T>;
}

function loadPqc() {
  return import('@/lib/pqc/seal');
}

async function deriveKey(privateKey: CryptoKey, peer: JsonWebKey): Promise<CryptoKey> {
  const publicKey = await crypto.subtle.importKey('jwk', peer, ECDH, false, []);
  return crypto.subtle.deriveKey({ name: 'ECDH', public: publicKey }, privateKey, AES, false, ['encrypt', 'decrypt']);
}

/** A `p256-aesgcm` value: no version named, and no algorithm or that one. */
export function isLegacySealedAnswer(sealed: unknown): sealed is LegacySealedAnswer {
  if (!sealed || typeof sealed !== 'object') return false;
  const answer = sealed as Record<string, unknown>;
  // A value that names a version is never read the old way, whatever else it says.
  return answer.v === undefined && (answer.alg === undefined || answer.alg === ALG_P256_AESGCM)
    && !!answer.publicKey && typeof answer.publicKey === 'object' && typeof answer.iv === 'string' && typeof answer.data === 'string';
}

/** Opens a `p256-aesgcm` value with the P-256 private key it was sealed for. */
export async function openLegacySealed<T>(privateKey: CryptoKey, sealed: SealedAnswer): Promise<T> {
  if (!isLegacySealedAnswer(sealed)) throw new Error('Not a P-256 sealed value');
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

/** The X-Wing key a request offers, or null. A malformed offer counts as none. */
function offeredXWing(requester: SessionRequestKey): Uint8Array | null {
  const offers = Array.isArray(requester.offers) ? requester.offers : [];
  const offer = offers.find((entry) => entry && entry.alg === ALG_XWING && typeof entry.publicKey === 'string');
  if (!offer) return null;
  try {
    const key = fromCanonicalBase64(offer.publicKey);
    return key.length === XWING_PUBLIC_KEY_BYTES ? key : null;
  } catch {
    return null;
  }
}

/**
 * The asking window's side: keys to send along, and what opens the answer. The
 * X-Wing key is left out only when lib/pqc can't load here; the answer then
 * comes back sealed with P-256.
 */
export async function createSessionOpener(): Promise<SessionOpener> {
  const [pair, recipient] = await Promise.all([
    crypto.subtle.generateKey(ECDH, false, ['deriveKey']),
    loadPqc().then((pqc) => pqc.createRecipient()).catch(() => null),
  ]);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const publicKey: SessionRequestKey = recipient
    ? { ...jwk, offers: [{ alg: ALG_XWING, publicKey: toBase64(recipient.publicKey) }] }
    : jwk;
  return {
    publicKey,
    async open<T>(sealed: SealedAnswer): Promise<T> {
      if (isKnownSealFormat(sealed)) {
        if (!recipient) throw new Error('No X-Wing key was offered');
        const pqc = await loadPqc();
        return pqc.openJson<T>(recipient, sealed as SealedBox, PURPOSE);
      }
      // An answering window from before X-Wing.
      return openLegacySealed<T>(pair.privateKey, sealed);
    },
  };
}

/**
 * The answering window's side: X-Wing when the request offers it, P-256 for an older window. Also
 * P-256 when lib/pqc can't load here (a chunk gone with a deploy) or the offered key isn't one X-Wing
 * takes: the asking window takes a P-256 answer from an older window anyway, so refusing would only
 * leave it without credentials. Null when neither key seals (a request with a malformed P-256 key
 * and no X-Wing key that works): that window gets no answer, as a stranger's request wouldn't.
 */
export async function sealFor(requester: SessionRequestKey, value: unknown): Promise<SealedAnswer | null> {
  const xwing = offeredXWing(requester);
  if (xwing) {
    // A key the asking window sent that X-Wing refuses only hurts that window: it gets P-256.
    const sealed = await loadPqc().then((pqc) => pqc.sealJson(xwing, PURPOSE, value)).catch(() => null);
    if (sealed) return sealed;
  }
  const { offers: _offers, ...jwk } = requester;
  return sealLegacy(jwk, value).catch(() => null);
}

/** Says which credential the server refused without saying what it is. */
export async function credentialFingerprint(header: string): Promise<string> {
  return toBase64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(header)));
}
