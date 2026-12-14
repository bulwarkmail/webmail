/**
 * Groups at the identity provider whose members get into the Bulwark admin
 * dashboard like a Stalwart superuser does (`adminGroups`), so admins are
 * kept where the organisation keeps its users: removing someone from the
 * group there removes them here. `stalwartAdminAccess` decides what being in
 * a group grants, as it does for `adminAccounts`.
 *
 * Membership is read from a claim (`adminGroupsClaim`, "groups" unless set)
 * of the provider's userinfo answer for the sign-in's own token
 * (lib/oauth/userinfo.ts).
 */

export const ADMIN_GROUP_MAX_LENGTH = 256;
export const ADMIN_GROUPS_MAX = 50;
export const DEFAULT_ADMIN_GROUPS_CLAIM = 'groups';

/** The most values of one claim that are looked at; a directory with more groups per user is rare. */
const CLAIM_VALUES_MAX = 2000;

export const ADMIN_GROUPS_INVALID_MESSAGE =
  `adminGroups must be a list of at most ${ADMIN_GROUPS_MAX} group names, each up to ${ADMIN_GROUP_MAX_LENGTH} characters.`;

/**
 * Check a submitted list. Returns null when it isn't a list of names;
 * otherwise the names trimmed, empty ones and duplicates dropped.
 */
export function sanitizeAdminGroups(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') return null;
    const name = item.trim();
    if (!name) continue;
    if (name.length > ADMIN_GROUP_MAX_LENGTH) return null;
    if (!out.includes(name)) out.push(name);
  }
  return out.length > ADMIN_GROUPS_MAX ? null : out;
}

/** The stored list as it applies now: a value that isn't a valid list names no group. */
export function readAdminGroups(raw: unknown): string[] {
  return sanitizeAdminGroups(raw) ?? [];
}

/** The claim to read, "groups" when none is set. */
export function readAdminGroupsClaim(raw: unknown): string {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : DEFAULT_ADMIN_GROUPS_CLAIM;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The value of `claim` in `claims`. A claim named as written wins, so a
 * namespaced one ("https://example.com/groups") is found; otherwise the name
 * is a path of dots into nested objects ("realm_access.roles", Keycloak's
 * realm roles).
 */
function claimValue(claims: Record<string, unknown>, claim: string): unknown {
  if (Object.hasOwn(claims, claim)) return claims[claim];
  let value: unknown = claims;
  for (const part of claim.split('.')) {
    if (!isRecord(value) || !Object.hasOwn(value, part)) return undefined;
    value = value[part];
  }
  return value;
}

/**
 * The groups a userinfo answer names under `claim`: the strings of a list,
 * or a single string as one group. Anything else names none.
 */
export function claimValues(claims: Record<string, unknown>, claim: string): string[] {
  const value = claimValue(claims, claim);
  const list = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  const out: string[] = [];
  for (const item of list.slice(0, CLAIM_VALUES_MAX)) {
    if (typeof item !== 'string') continue;
    const name = item.trim();
    if (name && name.length <= ADMIN_GROUP_MAX_LENGTH) out.push(name);
  }
  return out;
}

/**
 * The first admin group that `values` (what the provider reported) holds, or
 * undefined. Names match as written: providers tell "Admins" and "admins"
 * apart, and so does this.
 */
export function matchAdminGroup(groups: readonly string[], values: readonly string[]): string | undefined {
  return groups.find((group) => values.includes(group));
}
