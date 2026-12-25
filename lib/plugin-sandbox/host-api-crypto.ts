// api.crypto, privileged tier only: passkey PRF secrets, the account's
// public keys and encryption at rest, and OpenPGP keys from WKD.

import type { ApiMethod, ApiMethods } from './api-method';
import { EncryptionAtRestConfig, PublicKeyInfo, PublicKeyInput, useAccountSecurityStore } from '@/stores/account-security-store';
import { wkdAllowed } from '../outgoing-hosts';
import { apiFetch } from '../browser-navigation';
import { currentStoreEpoch } from '../store-epoch';

type PRFResult = 
  | { success: true; credentialId: number[]; prfSecret: number[] }
  | { success: false; reason: 'NEEDS_USER_ACTION'; credentialId: number[] }
  | { success: false; reason: string };

/**
 * Retrieves the PRF secret for an existing credential (Authentication).
 * Must be called directly inside a user interaction handler (e.g., click event).
 */
async function doGetPRF(
    masterCredentialIdBytes: number[],
    pluginId: string,
): Promise<{ credentialId: number[]; prfSecret: number[] } | string> {
  const PRF_SALT = new TextEncoder().encode("bulwark-plugins-v1" + pluginId);
  const rpId = window.location.hostname;
  const credentialId = new Uint8Array(masterCredentialIdBytes);

  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rpId: rpId,
      allowCredentials: [{ type: "public-key", id: credentialId }],
      userVerification: "required",
      extensions: { prf: { eval: { first: PRF_SALT } } }
    }
  }) as PublicKeyCredential;

  const outputs = assertion.getClientExtensionResults();
  const prfSecret = outputs.prf?.results?.first;
  if (!prfSecret) return 'Cannot get PRF secret from credential.';

  return {
    credentialId: masterCredentialIdBytes,
    prfSecret: Array.from(new Uint8Array(prfSecret as ArrayBuffer))
  };
}

/**
 * Creates a WebAuthn passkey and attempts to extract its PRF secret (Registration).
 * If the authenticator returns the secret during creation, it completes in one step.
 * If Safari/iOS creates the key without evaluating PRF at creation time, it returns
 * `NEEDS_USER_ACTION` so UI can prompt for a second click (user gesture) before calling `doGetPRFSecret`.
 */
async function doCreatePRF(
    pluginId: string,
    name: string, 
    displayName: string,
): Promise<PRFResult> {
  const PRF_SALT = new TextEncoder().encode("bulwark-plugins-v1" + pluginId);
  const rpId = window.location.hostname;

  try {
    const credential = await navigator.credentials.create({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rp: { name: "Bulwark Webmail", id: rpId },
        user: {
          id: crypto.getRandomValues(new Uint8Array(16)),
          name: name,
          displayName: displayName
        },
        pubKeyCredParams: [
          { type: "public-key" as const, alg: -7 },   // ES256
          { type: "public-key" as const, alg: -257 }  // RS256
        ],
        authenticatorSelection: {
          residentKey: "preferred",
          userVerification: "required"
        },
        extensions: { 
          prf: { eval: { first: PRF_SALT } } 
        }
      }
    }) as PublicKeyCredential;

    const outputs = credential.getClientExtensionResults();
    const prfSecret = outputs.prf?.results?.first;
    const credentialId = Array.from(new Uint8Array(credential.rawId));

    // Case 1: PRF evaluated during creation (1-click flow for supporting platforms)
    if (prfSecret) {
      return {
        success: true,
        credentialId,
        prfSecret: Array.from(new Uint8Array(prfSecret as ArrayBuffer))
      };
    }

    // Case 2: Key created, but authenticators require a separate get() call.
    // Returning 'NEEDS_USER_ACTION' allows the UI to request a fresh user gesture.
    return {
      success: false,
      reason: 'NEEDS_USER_ACTION',
      credentialId
    };

  } catch (err: any) {
    return { 
      success: false, 
      reason: err.message || 'Error creating PRF key' 
    };
  }
}

/**
 * What `load` fetched into the account security store. The store keeps a
 * failure to itself and leaves the old value, so a value that wasn't replaced
 * is a request that failed.
 */
async function fetchedFromStore<K extends 'publicKeys' | 'encryptionConfig'>(key: K, load: 'fetchPublicKeys' | 'fetchCryptoInfo', failed: string) {
  const epoch = currentStoreEpoch();
  const before = useAccountSecurityStore.getState();
  await before[load]();
  const after = useAccountSecurityStore.getState();
  if (currentStoreEpoch() !== epoch) throw new Error(`${failed}: the account changed`);
  if (after[key] === before[key]) throw new Error(after.error ? `${failed}: ${after.error}` : failed);
  return after[key];
}

function getPublicKeys(): Promise<PublicKeyInfo[]> {
  return fetchedFromStore('publicKeys', 'fetchPublicKeys', 'The public keys could not be loaded');
}
async function doCreatePublicKey(input: PublicKeyInput): Promise<string> {
  const store = useAccountSecurityStore.getState();
  return await store.createPublicKey(input);
}
async function doRemovePublicKey(keyId: string): Promise<void> {
  const store = useAccountSecurityStore.getState();
  return await store.removePublicKey(keyId);
}
function doGetEncryptionAtRest(): Promise<EncryptionAtRestConfig> {
  return fetchedFromStore('encryptionConfig', 'fetchCryptoInfo', 'The encryption settings could not be loaded');
}
async function doSetEncryptionAtRest(config: EncryptionAtRestConfig): Promise<void> {
  const store = useAccountSecurityStore.getState();
  return await store.updateEncryptionAtRest(config);
}

// ----doGetPublicKeyFromWKD----------

// (RFC 6186 / z-base-32 spec)
const ZBASE32_ALPHABET = 'ybndrfg8ejkmcpqxot1uwisza345h769';

function zBase32Encode(buffer: Uint8Array): string {
  let bits = 0;
  let value = 0;
  const output: string[] = [];

  for (let i = 0; i < buffer.length; i++) {
    // Shift existing bits left by 8 and append the new byte
    value = (value << 8) | buffer[i];
    bits += 8;

    // Extract all complete 5-bit chunks from MSB to LSB
    while (bits >= 5) {
      bits -= 5;
      output.push(ZBASE32_ALPHABET[(value >>> bits) & 31]);
    }

    // Keep only the remaining unread bits (< 5) to prevent 32-bit integer overflow
    value &= (1 << bits) - 1;
  }

  // Handle remaining trailing bits (1 to 4 bits left)
  if (bits > 0) {
    // Left-pad with zeros to complete the final 5-bit character
    output.push(ZBASE32_ALPHABET[(value << (5 - bits)) & 31]);
  }

  return output.join('');
}

/**
 * Generates the WKD hash (SHA-1 in z-base-32) from the local-part.
 * RFC 9292: Lowercase in UTF-8 before hashing.
 */
export async function getWkdHash(localPart: string): Promise<string> {
  // NFC normalization + lowercasing
  const normalizedLocal = localPart.normalize('NFC').toLowerCase();

  // Explicit TextEncoder usage to guarantee UTF-8 bytes. WebCrypto, not
  // Node's crypto: importing that pulled a ~330 KB polyfill into the client.
  const utf8Bytes = new TextEncoder().encode(normalizedLocal);
  const sha1 = await crypto.subtle.digest('SHA-1', utf8Bytes);

  return zBase32Encode(new Uint8Array(sha1));
}

/**
 * Validates OpenPGP key format (Binary mandatory for WKD, ASCII tolerated).
 */
function isValidPgpKey(data: ArrayBuffer): { isValid: boolean, type: 'ARMORED' | 'BINARY' } {
  const bytes = new Uint8Array(data);
  if (bytes.length < 5) return { isValid: false, type: 'BINARY' };

  // Safe ASCII-Armored detection against binary decoding errors
  const textHead = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 200));
  if (textHead.includes('-----BEGIN PGP PUBLIC KEY BLOCK-----')) return { isValid: true, type: 'ARMORED' };

  // Binary validation (RFC 4880 + RFC 9580)
  const firstByte = bytes[0];
  if ((firstByte & 0x80) === 0) return { isValid: false, type: 'BINARY' }; // Bit 7 must always be 1

  const isOldFormat = (firstByte & 0x40) === 0;
  const tag = isOldFormat ? (firstByte >> 2) & 0x0f : firstByte & 0x3f;

  // Tag 6 = Public-Key Packet, Tag 14 = Public-Subkey Packet
  return { isValid: tag === 6 || tag === 14, type: 'BINARY' };
}

export interface WkdResult {
  status: 'FOUND' | 'NOT_FOUND' | 'ERROR';
  rawKey?: ArrayBuffer;
  error?: string;
  type?: 'ARMORED' | 'BINARY';
}

export async function doGetPublicKeyFromWKD(email: string): Promise<WkdResult> {
  // The lookup goes to the recipient's domain: off with third-party traffic (#903).
  if (!wkdAllowed()) return { status: 'ERROR', error: 'Key lookups at other domains are off on this server' };
  const cleanEmail = email.trim();
  const atIndex = cleanEmail.lastIndexOf('@');
  
  if (atIndex <= 0 || atIndex === cleanEmail.length - 1) {
    return { status: 'ERROR', error: 'Invalid email address' };
  }

  const localPart = cleanEmail.slice(0, atIndex);
  const domain = cleanEmail.slice(atIndex + 1).toLowerCase();
  // The domain goes into a URL; anything but a host name would change where
  // the request goes (a@evil.example/x?).
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) {
    return { status: 'ERROR', error: 'Invalid email address' };
  }
  const hash = await getWkdHash(localPart);

  // The server fetches the key: key servers send no CORS headers, so the
  // browser can't read them. It builds the URL itself from these parts and
  // tries one layout per call (app/api/wkd-lookup/route.ts): the advanced
  // method, the direct one, then the direct layout on the openpgpkey
  // subdomain, a common misconfiguration tried last.
  for (const variant of [0, 1, 2]) {
    try {
      // 5-second request timeout controller
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);

      const response = await apiFetch('/api/wkd-lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domain, hash, localPart, variant }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (response.ok) {
        // Size limitation protection (e.g., max 2 MB)
        const contentLength = response.headers.get('content-length');
        if (contentLength && parseInt(contentLength, 10) > 2 * 1024 * 1024) {
          continue; 
        }

        const buffer = await response.arrayBuffer();

        const pgpKeyResult = isValidPgpKey(buffer);
        if (pgpKeyResult.isValid) {
          return { status: 'FOUND', rawKey: buffer, type: pgpKeyResult.type };
        }
      }
    } catch {
      // Network error, timeout, : move to next URL
      continue;
    }
  }

  return { status: 'NOT_FOUND' };
}

function cryptoMethod(run: ApiMethod['run']): ApiMethod {
  return { permission: 'crypto:full', privileged: true, run };
}

export const CRYPTO_METHODS: ApiMethods = {
  // The PRF salt is derived from the calling plugin's id, never from an
  // argument: otherwise one plugin could ask for another plugin's secret.
  'crypto.createWebAuthn': cryptoMethod((plugin, args) => doCreatePRF(plugin.id, args[1] as string, args[2] as string)),
  'crypto.getWebAuthn': cryptoMethod((plugin, args) => doGetPRF(args[0] as number[], plugin.id)),
  'crypto.getPublicKeys': cryptoMethod(() => getPublicKeys()),
  'crypto.createPublicKey': cryptoMethod((_plugin, args) => doCreatePublicKey(args[0] as PublicKeyInput)),
  'crypto.removePublicKey': cryptoMethod((_plugin, args) => doRemovePublicKey(args[0] as string)),
  'crypto.getEncryptionAtRest': cryptoMethod(() => doGetEncryptionAtRest()),
  'crypto.setEncryptionAtRest': cryptoMethod((_plugin, args) => doSetEncryptionAtRest(args[0] as EncryptionAtRestConfig)),
  'crypto.getPublicKeyFromWKD': cryptoMethod((_plugin, args) => doGetPublicKeyFromWKD(args[0] as string)),
};
