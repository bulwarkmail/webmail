import { evaluateWindow, validWindow } from './access-window';
import type { AuditActor } from './types';
import type { Assignment } from './permissions';
import { adminConfigDocs } from './admin-store';
import { builtinRoles, delegatedRoleNames, matchingGrants, allowed, type AccessPolicy, type AdminIdentity, type Permission } from './permissions';
import { normalizeUrl } from './jmap-servers';
import { envFlag } from '@/lib/env-flag';

export const ACCESS_FILE = 'delegation.json';
export const delegatedPermissions = ['audit.view', 'audit.export', 'sessions.view', 'sessions.delete', 'roles.view', 'roles.export'] as const;
export type DelegatedPermission = typeof delegatedPermissions[number];
export interface Delegation {
  version: string;
  permissions: DelegatedPermission[];
  expires: number;
  via: 'group' | 'account_list';
}

export function enabled() {
  return envFlag('ADMIN_DELEGATION') === true;
}

export interface DelegationReview {
  id: string;
  reviewedAt: number;
  reviewer: AuditActor;
  reason: string;
  decisions: Array<{ assignment: Assignment; roleName: string; permissions: Permission[]; decision: 'retain' | 'revoke' }>;
}

export async function readAccess() {
  const doc = await adminConfigDocs().get(ACCESS_FILE);
  const { roles, assignments, reviews = [] }: AccessPolicy & { reviews?: DelegationReview[] } =
    doc ? JSON.parse(doc.data.toString()) : { roles: [], assignments: [] };
  return { policy: { roles, assignments }, reviews, version: doc?.version ?? null };
}

export async function getDelegation(identity: AdminIdentity, now: number, snapshot?: Awaited<ReturnType<typeof readAccess>>,
  report?: (summary: { denied: number; wouldDeny: number }, via: Delegation['via']) => Promise<void>): Promise<Delegation | undefined> {
  const { policy, version } = snapshot ?? await readAccess();
  if (!version) return;
  let denied = 0;
  let wouldDeny = 0;
  let deadline = Infinity;
  const matched = matchingGrants(policy, identity, now);
  const grants = matched.filter(grant => {
    const decision = evaluateWindow(grant.window, now);
    if (!decision.allowed) denied++;
    else if (decision.outside) wouldDeny++;
    if (decision.until !== undefined) deadline = Math.min(deadline, decision.until);
    return decision.allowed;
  });
  if (report && (denied || wouldDeny)) await report({ denied, wouldDeny }, matched.some(a => a.kind === 'idp') ? 'group' : 'account_list');
  const permissions = delegatedPermissions.filter(permission =>
    (!permission.startsWith('sessions.') || envFlag('ADMIN_SESSION_INVENTORY')) &&
    allowed(policy, grants, permission, {}));
  if (!permissions.some(permission => permission.endsWith('.view'))) return;
  // Refresh group membership at the next sign-in. Never retain a grant beyond
  // its own deadline, even when another assignment has no end date.
  const ttl = Number.parseInt(process.env.ADMIN_SESSION_TTL ?? '', 10);
  const limit = ttl > 0 ? Math.min(ttl, 300) : 300;
  const expires = grants.reduce((end, grant) => Math.min(end, grant.expires ?? end), Math.min(now + limit, deadline));
  return { version, permissions, expires, via: grants.some(a => a.kind === 'idp') ? 'group' : 'account_list' };
}

export async function activeDelegation(grant: Delegation) {
  if (!enabled() || grant.expires <= Math.floor(Date.now() / 1000)) return false;
  return grant.version === (await readAccess()).version;
}

export function duplicateRoleName(roles: unknown) {
  if (!Array.isArray(roles) || roles.length > 100) return false;
  const titles = new Set(Object.values(delegatedRoleNames).map(title => title.toLowerCase()));
  for (const role of roles) {
    if (typeof role?.name !== 'string') continue;
    const title = role.name.trim().toLowerCase();
    if (titles.has(title)) return true;
    titles.add(title);
  }
  return false;
}

export function validateAccess(input: unknown, servers: string[]): AccessPolicy | null {
  if (!input || typeof input !== 'object') return null;
  const { roles, assignments } = input as AccessPolicy;
  if (!Array.isArray(roles) || roles.length > 100 || !Array.isArray(assignments) || assignments.length > 1000) return null;
  const names = new Set(Object.keys(delegatedRoleNames));
  if (duplicateRoleName(roles)) return null;
  const permissions: readonly Permission[] = delegatedPermissions;
  for (const role of roles) {
    if (!role || typeof role.id !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(role.id) ||
        Object.hasOwn(builtinRoles, role.id) || names.has(role.id) || typeof role.name !== 'string' || !role.name.trim() || role.name.length > 100 ||
        !Array.isArray(role.permissions) || !role.permissions.length || role.permissions.length > permissions.length ||
        role.permissions.some(p => !permissions.includes(p)) ||
        (role.permissions.includes('sessions.delete') && !role.permissions.includes('sessions.view')) ||
        (role.permissions.includes('roles.export') && !role.permissions.includes('roles.view')) ||
        (role.permissions.includes('audit.export') && !role.permissions.includes('audit.view'))) return null;
    names.add(role.id);
  }
  const ids = new Set<string>();
  for (const item of assignments) {
    if (!item || typeof item.id !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(item.id) || ids.has(item.id) ||
        typeof item.issuer !== 'string' || !servers.some(server => server === item.issuer || normalizeUrl(server) === item.issuer) ||
        typeof item.principal !== 'string' || !item.principal.trim() || item.principal.length > 256 ||
        (item.window !== undefined && !validWindow(item.window)) ||
        !['account', 'idp'].includes(item.kind) || !names.has(item.role) ||
        !item.scope || typeof item.scope !== 'object' || Array.isArray(item.scope) || Object.keys(item.scope).length ||
        (item.expires !== undefined && (!Number.isSafeInteger(item.expires) || item.expires <= 0))) return null;
    ids.add(item.id);
  }
  return {
    roles: roles.map(({ id, name, permissions }) => ({ id, name: name.trim(), permissions })),
    assignments: assignments.map(({ id, issuer, principal, kind, role, expires, window }) =>
      ({ id, issuer: normalizeUrl(issuer), principal: principal.trim(), kind, role, expires, ...(window && { window }), scope: {} })),
  };
}
