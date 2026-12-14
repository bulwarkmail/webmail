// What a hybrid plugin signature covers: a statement naming the plugin, its
// version, tier and permissions and the SHA-256 of its bundle, not the bare
// code. Signed under SIGNATURE_CONTEXTS.pluginBundle for the install and
// under SIGNATURE_CONTEXTS.privilegedFrameBundle for a privileged frame
// (lib/pqc/ids.ts), so one never passes as the other.
//
// A bundle copied to another plugin, given other permissions or a privileged
// tier in the registry, or served under another version then no longer
// matches what the client asked for. The registry itself is not signed: a
// whole older install (bundle, registry entry and signature files together)
// still verifies.
//
// Canonical form: JSON with exactly these members in this order, `tier` null
// for the default tier, `permissions` sorted without duplicates. A reader
// takes only text that is already canonical.

export interface BundleStatement {
  id: string;
  version: string;
  /** SHA-256 of the bundle's UTF-8 bytes, lowercase hex. */
  bundleHash: string;
  tier: string | null;
  permissions: string[];
}

/** What a client knows about the plugin it loads, to hold a statement against. No tier is the default tier. */
export interface ExpectedPlugin {
  id: string;
  version: string;
  tier?: string | null;
  permissions: readonly string[];
}

const HASH_RE = /^[0-9a-f]{64}$/;

export function statementText(fields: { id: string; version: string; bundleHash: string; tier?: string | null; permissions?: readonly string[] }): string {
  return JSON.stringify({
    id: fields.id,
    version: fields.version,
    bundleHash: fields.bundleHash,
    tier: fields.tier ?? null,
    permissions: [...new Set(fields.permissions ?? [])].sort(),
  });
}

/** The statement in `text`, or null unless it is well formed and canonical. */
export function parseStatement(text: unknown): BundleStatement | null {
  if (typeof text !== 'string') return null;
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return null;
  }
  const s = doc as Partial<BundleStatement> | null;
  if (!s || typeof s !== 'object') return null;
  if (typeof s.id !== 'string' || typeof s.version !== 'string' || typeof s.bundleHash !== 'string' || !HASH_RE.test(s.bundleHash)) return null;
  if (s.tier !== null && typeof s.tier !== 'string') return null;
  if (!Array.isArray(s.permissions) || !s.permissions.every((p) => typeof p === 'string')) return null;
  const statement: BundleStatement = { id: s.id, version: s.version, bundleHash: s.bundleHash, tier: s.tier, permissions: s.permissions };
  return statementText(statement) === text ? statement : null;
}

/** Why `statement` is not the one for this plugin and these bytes, or null when it is. */
export function statementMismatch(statement: BundleStatement, expected: ExpectedPlugin, bundleHash: string): string | null {
  if (statement.id !== expected.id) return `it was signed for plugin "${statement.id.slice(0, 80)}"`;
  if (statement.version !== expected.version) return `it was signed for version ${statement.version.slice(0, 40)}, not ${expected.version.slice(0, 40)}`;
  if (statement.bundleHash !== bundleHash) return 'it was signed for other code';
  if (statement.tier !== (expected.tier ?? null)) return 'it was signed for another tier';
  if (statementText({ ...statement, permissions: expected.permissions }) !== statementText(statement)) {
    return 'it was signed with other permissions';
  }
  return null;
}

/** SHA-256 as lowercase hex: WebCrypto, or @noble/hashes where the page has none (plain http, #636). */
export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const native = typeof crypto !== 'undefined' ? crypto.subtle : undefined;
  const digest = native
    ? new Uint8Array(await native.digest('SHA-256', bytes))
    : (await import('@noble/hashes/sha2.js')).sha256(bytes);
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}
