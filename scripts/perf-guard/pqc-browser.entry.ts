/**
 * What pqc-browser.spec.ts loads into the page, bundled by esbuild: lib/pqc
 * with both implementations reachable, a privileged frame's bundle check, the
 * window handover of this build and
 * of the build before X-Wing, and app lock's vault and its Web Lock.
 */

import { loadXWing, nativeXWing, nobleXWing } from '@/lib/pqc/xwing';
import { sealerFor } from '@/lib/pqc/seal';
import { compositeForKnownAnswers, loadCompositeHalves, nativeEd25519, nativeMlDsa65, nobleEd25519, nobleMlDsa65 } from '@/lib/pqc/signature';
import * as popout from '@/lib/popout/sealed';
import * as popoutBefore from './fixtures/sealed-before-xwing';
import * as vault from '@/lib/app-lock/vault';
import { preloadSealing } from '@/lib/app-lock/sealing-code';
import { withVaultLock, withVaultLockIfFree } from '@/lib/app-lock/vault-lock';
import { importLockKey } from '@/lib/app-lock/crypto';
import { assertBundleSigned } from '@/lib/plugin-sandbox/frame-bundle-check';

declare global {
  interface Window {
    pqc: typeof api;
  }
}

const api = {
  loadXWing,
  loadCompositeHalves,
  kems: { native: nativeXWing, noble: nobleXWing },
  sealers: { native: sealerFor(nativeXWing), noble: sealerFor(nobleXWing) },
  halves: {
    native: { mldsa: nativeMlDsa65, ed25519: nativeEd25519 },
    noble: { mldsa: nobleMlDsa65, ed25519: nobleEd25519 },
  },
  compositeForKnownAnswers,
  /** What a privileged frame runs before a bundle (frame-bundle-check.ts). */
  frameCheck: assertBundleSigned,
  popout,
  popoutBefore,
  appLock: { vault, preloadSealing, withVaultLock, withVaultLockIfFree, importLockKey },
  hex(text: string): Uint8Array {
    return Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));
  },
  toHex(bytes: Uint8Array): string {
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  },
  b64(text: string): Uint8Array {
    return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
  },
};

window.pqc = api;
