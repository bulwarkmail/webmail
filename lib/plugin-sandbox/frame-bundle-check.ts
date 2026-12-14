// What a frame on the plugin origin checks before it runs a bundle
// (protocol.ts, FRAME_BUNDLE_SIGNATURE_PREFIX): the server's signature for a
// privileged frame, against the key the server wrote into the frame's own
// document (BUNDLE_KEY_META), not one the host page names.
//
// The key names its algorithm, and only a signature of that algorithm counts:
// with the hybrid key (`mldsa65-ed25519`) an Ed25519 signature alone is
// refused, and an algorithm this version doesn't know refuses everything.
// The verifier (lib/pqc/signature.ts) loads only here and only when a bundle
// is checked; it uses the browser's ML-DSA where there is one and
// @noble/post-quantum where there is none.

import { ALG_ED25519, ALG_MLDSA65_ED25519, SIGNATURE_CONTEXTS } from '@/lib/pqc/ids';
import { fromBase64, utf8 } from '@/lib/pqc/bytes';
import { FRAME_BUNDLE_SIGNATURE_PREFIX, type BundleSignature } from './protocol';

const NONE_GIVEN = 'A frame on the plugin origin only runs a bundle the server signed for it, and none was given';

function frameKey(metaContent: string | null | undefined): { alg: string; publicKey: Uint8Array } | null {
  if (!metaContent) return null;
  try {
    const { alg, publicKey } = JSON.parse(metaContent) as { alg?: unknown; publicKey?: unknown };
    if (typeof alg !== 'string' || typeof publicKey !== 'string') return null;
    return { alg, publicKey: fromBase64(publicKey) };
  } catch {
    return null;
  }
}

/** Throws unless one of `signatures` is the server's over `code` for a privileged frame, under the document's key. */
export async function assertBundleSigned(code: string, signatures: BundleSignature[] | undefined, metaContent: string | null | undefined): Promise<void> {
  const key = frameKey(metaContent);
  if (!key || !signatures?.length) throw new Error(NONE_GIVEN);
  if (key.alg !== ALG_MLDSA65_ED25519 && key.alg !== ALG_ED25519) {
    throw new Error(`This frame does not know the signature algorithm "${key.alg.slice(0, 40)}" its server uses`);
  }
  const given = signatures.find((s) => s && s.alg === key.alg)?.signature;
  if (typeof given !== 'string') throw new Error(NONE_GIVEN);
  let signed: boolean;
  try {
    const signature = fromBase64(given);
    const { verifyComposite, verifyEd25519Strict } = await import('@/lib/pqc/signature');
    signed = key.alg === ALG_MLDSA65_ED25519
      ? await verifyComposite(key.publicKey, utf8(code), signature, SIGNATURE_CONTEXTS.privilegedFrameBundle)
      : await verifyEd25519Strict(key.publicKey, utf8(FRAME_BUNDLE_SIGNATURE_PREFIX + code), signature);
  } catch {
    signed = false;
  }
  if (!signed) throw new Error('The plugin bundle is not the one the server signed for a privileged frame');
}
