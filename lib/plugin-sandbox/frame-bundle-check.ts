// What a frame on the plugin origin checks before it runs a bundle
// (protocol.ts, FRAME_BUNDLE_SIGNATURE_PREFIX): the server's signature for a
// privileged frame, against the key the server wrote into the frame's own
// document (BUNDLE_KEY_META), not one the host page names.
//
// The key names its algorithm, and only a signature of that algorithm counts:
// with the hybrid key (`mldsa65-ed25519`) an Ed25519 signature alone is
// refused, and an algorithm this version doesn't know refuses everything. A
// hybrid frame signature covers a statement (bundle-statement.ts) that must
// name this plugin, its version and the hash of this code.
// The verifier (lib/pqc/signature.ts) loads only here and only when a bundle
// is checked; it uses the browser's ML-DSA where there is one and
// @noble/post-quantum where there is none.
//
// While an update rolls out over several instances, the frame's document, its
// code and the signatures the page fetched can come from different versions.
// The frame then refuses with a message that says so, instead of running.
//
// A build that pins its signing keys (pinned-signing-keys.ts) runs a bundle
// only under a pinned key, whatever key the document names.

import { ALG_ED25519, ALG_MLDSA65_ED25519, SIGNATURE_CONTEXTS } from '@/lib/pqc/ids';
import { fromBase64, utf8 } from '@/lib/pqc/bytes';
import { FRAME_BUNDLE_SIGNATURE_PREFIX, type BundleSignature } from './protocol';
import { parseStatement, sha256Hex } from './bundle-statement';
import { frameKeyPinned, framePinnedSigningKeys } from './pinned-signing-keys';

const NONE_GIVEN = 'A frame on the plugin origin only runs a bundle the server signed for it, and none was given';
const MIXED_VERSIONS = 'This plugin frame and the server it came from are of different Bulwark versions, as while an update rolls out. Reload the page once the update is done';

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

/** The plugin the page says it is starting. */
export interface FramePlugin {
  id: string;
  version: string;
  /** The page's build pins its signing keys (pinned-signing-keys.ts). */
  signingKeysPinned?: boolean;
}

/** Throws unless one of `signatures` is the server's over `code` for a privileged frame, under the document's key. */
export async function assertBundleSigned(code: string, signatures: BundleSignature[] | undefined, metaContent: string | null | undefined, plugin: FramePlugin): Promise<void> {
  const key = frameKey(metaContent);
  // A raw key without its algorithm: a document of an older version.
  if (!key && metaContent && /^[A-Za-z0-9+/]+=*$/.test(metaContent)) throw new Error(MIXED_VERSIONS);
  if (!key || !signatures?.length) throw new Error(NONE_GIVEN);
  if (key.alg !== ALG_MLDSA65_ED25519 && key.alg !== ALG_ED25519) {
    throw new Error(`This frame does not know the signature algorithm "${key.alg.slice(0, 40)}" its server uses`);
  }
  const pin = framePinnedSigningKeys(plugin.signingKeysPinned === true);
  if (pin && !frameKeyPinned(key.alg, key.publicKey, pin)) {
    throw new Error('The server signs plugins with a key this webmail does not pin');
  }
  const given = signatures.find((s) => s && s.alg === key.alg);
  if (typeof given?.signature !== 'string') {
    // Only an Ed25519 signature for a hybrid key: the page got it from an instance of an older version.
    if (key.alg === ALG_MLDSA65_ED25519 && signatures.some((s) => s?.alg === ALG_ED25519)) throw new Error(MIXED_VERSIONS);
    throw new Error(NONE_GIVEN);
  }
  let signed: boolean;
  try {
    const signature = fromBase64(given.signature);
    const { verifyComposite, verifyEd25519Strict } = await import('@/lib/pqc/signature');
    if (key.alg === ALG_MLDSA65_ED25519) {
      const statement = parseStatement(given.statement);
      signed = !!statement
        && statement.id === plugin.id
        && statement.version === plugin.version
        && statement.bundleHash === (await sha256Hex(code))
        && (await verifyComposite(key.publicKey, utf8(given.statement!), signature, SIGNATURE_CONTEXTS.privilegedFrameBundle));
    } else {
      signed = await verifyEd25519Strict(key.publicKey, utf8(FRAME_BUNDLE_SIGNATURE_PREFIX + code), signature);
    }
  } catch {
    signed = false;
  }
  if (!signed) throw new Error('The plugin bundle is not the one the server signed for a privileged frame');
}
