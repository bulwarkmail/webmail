/**
 * Which implementations the tests hold to the vectors and to each other.
 *
 * Node 22 (this repo's local machines and the usual CI job) has no ML-KEM,
 * ML-DSA or X-Wing in WebCrypto, so there only noble runs. The Node 26 CI job
 * sets PQC_REQUIRE_NATIVE=1: there a missing native implementation is a
 * failure, not a skip, so the native paths can't quietly stop being tested.
 */

import { expect, it } from 'vitest';
import { loadCompositeHalves, nativeEd25519, nativeMlDsa65, nobleEd25519, nobleMlDsa65, type CompositeHalves } from '../signature';
import { loadXWing, nativeXWing, nobleXWing, type XWingKem } from '../xwing';

export const REQUIRE_NATIVE = process.env.PQC_REQUIRE_NATIVE === '1';

const loadedHalves = await loadCompositeHalves();
export const NATIVE_XWING = (await loadXWing()).implementation === 'native';
export const NATIVE_MLDSA = loadedHalves.mldsa.implementation === 'native';
export const NATIVE_ED25519 = loadedHalves.ed25519.implementation === 'native';

export const KEMS: XWingKem[] = [nobleXWing, ...(NATIVE_XWING ? [nativeXWing] : [])];

/** Every mix of native and noble halves the runtime has. */
export const HALVES: Array<{ name: string; halves: CompositeHalves }> = [
  { name: 'noble ML-DSA + noble Ed25519', halves: { mldsa: nobleMlDsa65, ed25519: nobleEd25519 } },
  ...(NATIVE_ED25519 ? [{ name: 'noble ML-DSA + native Ed25519', halves: { mldsa: nobleMlDsa65, ed25519: nativeEd25519 } }] : []),
  ...(NATIVE_MLDSA ? [{ name: 'native ML-DSA + noble Ed25519', halves: { mldsa: nativeMlDsa65, ed25519: nobleEd25519 } }] : []),
  ...(NATIVE_MLDSA && NATIVE_ED25519 ? [{ name: 'native ML-DSA + native Ed25519', halves: { mldsa: nativeMlDsa65, ed25519: nativeEd25519 } }] : []),
];

/** Fails the run where native was required and isn't there. */
export function nativeRequirement(): void {
  it('has the native implementations where they are required', () => {
    if (!REQUIRE_NATIVE) return;
    expect({ xwing: NATIVE_XWING, mldsa: NATIVE_MLDSA, ed25519: NATIVE_ED25519 }).toEqual({ xwing: true, mldsa: true, ed25519: true });
  });
}

export function hex(text: string): Uint8Array {
  return Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));
}

export function b64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
