// What a hybrid plugin signature covers: a statement naming the plugin, its
// version, its tier, everything it may reach (permissions, the network lists,
// the credentials it uses through the proxy) and the SHA-256 of its bundle,
// not the bare code. Signed under SIGNATURE_CONTEXTS.pluginBundle for the
// install and under SIGNATURE_CONTEXTS.privilegedFrameBundle for a privileged
// frame (lib/pqc/ids.ts), so one never passes as the other.
//
// A bundle copied to another plugin, given other permissions, origins, paths,
// credentials or a privileged tier in the registry, or served under another
// version then no longer matches what the client asked for. The registry
// itself is not signed: a whole older install (bundle, registry entry and
// signature files together) still verifies.
//
// Canonical form: JSON with exactly these members in this order, `tier` null
// for the default tier, each list sorted without duplicates, `credentials`
// null or the registry's object with its keys sorted at every level. A
// reader takes only text that is already canonical.

export interface BundleStatement {
  id: string;
  version: string;
  /** SHA-256 of the bundle's UTF-8 bytes, lowercase hex. */
  bundleHash: string;
  tier: string | null;
  permissions: string[];
  /** Origins for api.http.fetch(). */
  httpOrigins: string[];
  /** Same-origin /api paths for api.http.post(). */
  apiPostPaths: string[];
  /** Origins the plugin may embed (the host's frame-src). */
  frameOrigins: string[];
  /** The credentials it uses through the server proxy (no secrets), or null. */
  credentials: Record<string, unknown> | null;
}

/**
 * What a client knows about the plugin it loads, to hold a statement against.
 * No tier is the default tier; a missing list is an empty one. `frameOrigins`
 * is the server's business (the host's CSP) and is checked only when given.
 */
export interface ExpectedPlugin {
  id: string;
  version: string;
  tier?: string | null;
  permissions: readonly string[];
  httpOrigins?: readonly string[];
  apiPostPaths?: readonly string[];
  frameOrigins?: readonly string[];
  credentials?: unknown;
}

export type StatementFields = { id: string; version: string; bundleHash: string } & Partial<Omit<ExpectedPlugin, 'id' | 'version'>>;

const HASH_RE = /^[0-9a-f]{64}$/;

const sortedSet = (list: readonly unknown[] | undefined | null): string[] =>
  [...new Set((Array.isArray(list) ? list : []).filter((v): v is string => typeof v === 'string'))].sort();

/** A JSON value with object keys sorted at every level; undefined members dropped. */
function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => [key, canonicalValue((value as Record<string, unknown>)[key])]));
  }
  return value;
}

/** Credentials as a statement holds them: null, or the object with its keys sorted at every level. */
export function canonicalCredentials(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length === 0) return null;
  return canonicalValue(value) as Record<string, unknown>;
}

export function statementText(fields: StatementFields): string {
  return JSON.stringify({
    id: fields.id,
    version: fields.version,
    bundleHash: fields.bundleHash,
    tier: fields.tier ?? null,
    permissions: sortedSet(fields.permissions),
    httpOrigins: sortedSet(fields.httpOrigins),
    apiPostPaths: sortedSet(fields.apiPostPaths),
    frameOrigins: sortedSet(fields.frameOrigins),
    credentials: canonicalCredentials(fields.credentials),
  });
}

const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((p) => typeof p === 'string');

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
  if (!isStringList(s.permissions) || !isStringList(s.httpOrigins) || !isStringList(s.apiPostPaths) || !isStringList(s.frameOrigins)) return null;
  if (s.credentials !== null && (typeof s.credentials !== 'object' || Array.isArray(s.credentials))) return null;
  const statement: BundleStatement = {
    id: s.id, version: s.version, bundleHash: s.bundleHash, tier: s.tier,
    permissions: s.permissions, httpOrigins: s.httpOrigins, apiPostPaths: s.apiPostPaths, frameOrigins: s.frameOrigins,
    credentials: s.credentials ?? null,
  };
  return statementText(statement) === text ? statement : null;
}

/** Why `statement` is not the one for this plugin and these bytes, or null when it is. */
export function statementMismatch(statement: BundleStatement, expected: ExpectedPlugin, bundleHash: string): string | null {
  if (statement.id !== expected.id) return `it was signed for plugin "${statement.id.slice(0, 80)}"`;
  if (statement.version !== expected.version) return `it was signed for version ${statement.version.slice(0, 40)}, not ${expected.version.slice(0, 40)}`;
  if (statement.bundleHash !== bundleHash) return 'it was signed for other code';
  if (statement.tier !== (expected.tier ?? null)) return 'it was signed for another tier';
  // A list that is there but not a list of strings never matches: read as none it would match a
  // statement with none, while the code that enforces it may read it otherwise (a string's
  // `.includes` is a substring test).
  for (const field of ['permissions', 'httpOrigins', 'apiPostPaths', 'frameOrigins'] as const) {
    if (expected[field] !== undefined && !isStringList(expected[field])) return `its entry is damaged: ${field} is not a list`;
  }
  const same = (field: 'permissions' | 'httpOrigins' | 'apiPostPaths' | 'frameOrigins') =>
    JSON.stringify(sortedSet(statement[field])) === JSON.stringify(sortedSet(expected[field]));
  if (!same('permissions')) return 'it was signed with other permissions';
  if (!same('httpOrigins') || !same('apiPostPaths') || (expected.frameOrigins !== undefined && !same('frameOrigins'))) {
    return 'it was signed for other origins or paths';
  }
  if (JSON.stringify(canonicalCredentials(expected.credentials)) !== JSON.stringify(statement.credentials)) return 'it was signed with other credentials';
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
