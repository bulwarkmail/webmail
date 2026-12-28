// Plugin signing keys pinned into the client build.
//
// By default the browser takes the keys it checks plugin bundles with from
// the server (/api/plugin-signing-pubkey), and the server signs bundles with
// keys it keeps itself (lib/admin/plugin-signing.ts). Whoever can replace
// those keys, the bundles and the plugin registry (write access to the admin
// data directory or the shared store) can then replace a privileged plugin,
// which holds the user's private keys, without the browser noticing.
//
// NEXT_PUBLIC_PLUGIN_SIGNING_KEYS pins the keys at build time instead. It is
// a list of the base64 public keys the key document gives (its Ed25519
// `publicKey` and the `publicKey` of each entry in `keys`), separated by
// commas or whitespace; list the old and the new keys while rotating. With a
// pin, the browser uses the server's key document only when the keys it
// would verify with are pinned (keyDocumentProblem):
//   - a server that lists a hybrid key must list a pinned one;
//   - a server without one must have a pinned Ed25519 key, and is refused
//     when the pin holds a hybrid key (no falling back to Ed25519 alone);
//   - a server with no key document (it signs nothing) is refused.
// Otherwise no managed plugin starts. A frame on the plugin origin checks
// the key the server wrote into its document against the pin too, and the
// loader skips copies of managed bundles in IndexedDB, which may predate the
// pin. A pin with no valid key refuses everything. Unset or blank, nothing
// changes.
//
// What a pin helps against: somebody who can change the bundles, the plugin
// registry or the key document, but can't use the signing keys or an admin
// account. The server signs whatever an admin installs with its own key, so a
// pin doesn't stop an admin account. It doesn't stop anybody who can read the
// signing keys either, which by default lie in the admin config directory or
// the shared store: keep both outside with PLUGIN_SIGNING_KEY_FILE and
// PLUGIN_SIGNING_PQ_KEY_FILE. And it is as safe as the JavaScript that
// carries it.

import { equalBytes } from '@/lib/pqc/bytes';
import { ALG_ED25519, ALG_MLDSA65_ED25519 } from '@/lib/pqc/ids';

const ED25519_PUBLIC_KEY_BYTES = 32;
/** ML-DSA-65 (1952 bytes) and Ed25519, as lib/pqc/signature.ts COMPOSITE_PUBLIC_KEY_BYTES. */
const HYBRID_PUBLIC_KEY_BYTES = 1952 + ED25519_PUBLIC_KEY_BYTES;

export interface PinnedSigningKeys {
  ed25519: Uint8Array[];
  hybrid: Uint8Array[];
}

/** The keys the browser would verify with, as bundle-signing.ts reads them from the key document. */
export interface ServerSigningKeys {
  ed25519: Uint8Array | null;
  hybrid: Uint8Array | null;
  hybridRequired: boolean;
}

function decodeKey(value: string): Uint8Array | null {
  try {
    const bin = atob(value);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

/**
 * The keys of a NEXT_PUBLIC_PLUGIN_SIGNING_KEYS value, or `null` when it is
 * unset or blank (no pin). Entries that are not a base64 Ed25519 or hybrid
 * public key are left out with an error in the console, so a pin can end up
 * with no keys.
 */
export function parsePinnedSigningKeys(value: string | undefined): PinnedSigningKeys | null {
  const entries = (value ?? '').split(/[\s,]+/).filter(Boolean);
  if (entries.length === 0) return null;
  const keys: PinnedSigningKeys = { ed25519: [], hybrid: [] };
  for (const entry of entries) {
    const key = decodeKey(entry);
    if (key?.length === ED25519_PUBLIC_KEY_BYTES) keys.ed25519.push(key);
    else if (key?.length === HYBRID_PUBLIC_KEY_BYTES) keys.hybrid.push(key);
    else console.error(`[plugin-signing] NEXT_PUBLIC_PLUGIN_SIGNING_KEYS: "${entry.slice(0, 60)}" is not a base64 plugin signing public key; ignoring it`);
  }
  return keys;
}

let parsedFrom: string | undefined;
let parsed: PinnedSigningKeys | null = null;

/** The value inlined at build time, read on every call because tests stub it; undefined where the build inlined none. */
function builtInValue(): string | undefined {
  try {
    return process.env.NEXT_PUBLIC_PLUGIN_SIGNING_KEYS;
  } catch {
    // No `process` in the browser.
    return undefined;
  }
}

/** The pinned keys of this build, or `null` when it pins none. */
export function pinnedSigningKeys(): PinnedSigningKeys | null {
  const value = builtInValue();
  if (value !== parsedFrom) {
    parsedFrom = value;
    parsed = parsePinnedSigningKeys(value);
  }
  return parsed;
}

const among = (key: Uint8Array | null, keys: Uint8Array[]) => !!key && keys.some((pinned) => equalBytes(pinned, key));

/** Why the browser may not verify with `keys` under `pin`, or null when it may. */
export function keyDocumentProblem(keys: ServerSigningKeys | null, pin: PinnedSigningKeys): string | null {
  if (!keys) return 'the server signs nothing, and this webmail pins its plugin signing keys';
  if (keys.hybridRequired) return among(keys.hybrid, pin.hybrid) ? null : 'the server signs plugins with a key this webmail does not pin';
  if (pin.hybrid.length > 0) return 'the server signs plugins with Ed25519 alone, and this webmail pins a hybrid key';
  return among(keys.ed25519, pin.ed25519) ? null : 'the server signs plugins with a key this webmail does not pin';
}

/**
 * The pin as a frame on the plugin origin has it, or null when the build pins
 * none. The sandbox build always inlines a value, an empty one without a pin
 * (scripts/build-plugin-sandbox.mjs). A frame that has none can't tell
 * whether there is a pin, and one without a pin under a page that has one
 * comes from another build: both refuse instead of running unchecked.
 * `pagePins` is the page's word, which can only make the check stricter.
 */
export function framePinnedSigningKeys(pagePins: boolean): PinnedSigningKeys | null {
  if (builtInValue() === undefined) throw new Error('This plugin frame was built without the setting for pinned signing keys, so it runs nothing');
  const pin = pinnedSigningKeys();
  if (!pin && pagePins) throw new Error('This webmail pins its plugin signing keys, but its plugin frames were built without them. Build both with the same NEXT_PUBLIC_PLUGIN_SIGNING_KEYS');
  return pin;
}

/** Whether a frame may verify with the key the server wrote into its document, under `pin`. */
export function frameKeyPinned(alg: string, publicKey: Uint8Array, pin: PinnedSigningKeys): boolean {
  if (pin.hybrid.length > 0) return alg === ALG_MLDSA65_ED25519 && among(publicKey, pin.hybrid);
  return alg === ALG_ED25519 && among(publicKey, pin.ed25519);
}
