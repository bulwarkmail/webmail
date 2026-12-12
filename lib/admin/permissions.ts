import { evaluateWindow, type AccessWindow } from './access-window';
import { isListedAdminAccount } from './admin-accounts';
import { normalizeUrl } from './jmap-servers';

export const resources = [
  'configuration', 'authentication', 'users', 'groups', 'domains', 'policies', 'devices',
  'sessions', 'plugins', 'branding', 'monitoring', 'audit', 'compliance', 'retention',
  'discovery', 'holds', 'reports', 'api', 'roles',
] as const;
export const actions = ['view', 'create', 'modify', 'delete', 'approve', 'export'] as const;
export type Resource = typeof resources[number];
export type Action = typeof actions[number];
export type Permission = `${Resource}.${Action}`;

function permissions(areas: readonly Resource[], operations: readonly Action[]): Permission[] {
  return areas.flatMap(area => operations.map(action => `${area}.${action}` as Permission));
}

const manage = ['view', 'create', 'modify', 'delete'] as const;
export const builtinRoles = {
  super: permissions(resources, actions),
  organization: permissions(['users', 'groups', 'domains', 'policies', 'devices', 'branding', 'sessions'], manage),
  domain: permissions(['users', 'groups', 'policies', 'devices', 'sessions'], manage),
  helpdesk: ['users.view', 'devices.view', 'sessions.view', 'sessions.delete'],
  security: ['authentication.view', 'devices.view', 'sessions.view', 'sessions.delete', 'monitoring.view', 'audit.view'],
  compliance: [...permissions(['compliance', 'retention', 'holds'], manage), 'discovery.view', 'reports.view', 'audit.view'],
  policy: permissions(['policies'], manage),
  plugin: permissions(['plugins'], [...manage, 'approve']),
  auditor: permissions(['monitoring', 'audit', 'reports', 'compliance'], ['view']),
} satisfies Record<string, Permission[]>;

export const delegatedRoleNames = {
  auditor: 'Read-only auditor',
  helpdesk: 'Helpdesk administrator',
  security: 'Security administrator',
};

export function roleName(policy: AccessPolicy, id: string): string {
  return Object.hasOwn(delegatedRoleNames, id)
    ? delegatedRoleNames[id as keyof typeof delegatedRoleNames]
    : policy.roles.find(role => role.id === id)?.name ?? id;
}

export interface Role {
  id: string;
  name: string;
  permissions: Permission[];
}

/** Omitted dimensions are unrestricted. A missing resource dimension never matches a restriction. */
export interface ResourceScope {
  organization?: string;
  server?: string;
  domain?: string;
  group?: string;
  department?: string;
}

export interface Assignment {
  id: string;
  role: string;
  /** Identifies the issuer of the administrator's identity, independent of the managed resource. */
  issuer: string;
  kind: 'account' | 'group' | 'idp';
  principal: string;
  scope: ResourceScope;
  expires?: number;
  window?: AccessWindow;
}

export interface AccessPolicy {
  roles: Role[];
  assignments: Assignment[];
}

/** Only server-reported identity attributes belong here. */
export interface AdminIdentity {
  issuer: string;
  account: string;
  groups: readonly string[];
  providerGroups: readonly string[];
}

export function rolePermissions(policy: AccessPolicy, id: string): readonly Permission[] {
  return Object.hasOwn(builtinRoles, id) ? builtinRoles[id as keyof typeof builtinRoles]
    : policy.roles.find(role => role.id === id)?.permissions ?? [];
}

export function containsScope(grant: ResourceScope, target: ResourceScope): boolean {
  return Object.entries(grant).every(([key, required]) => {
    const actual = target[key as keyof ResourceScope];
    if (!required || !actual) return false;
    if (key === 'server') return normalizeUrl(required) === normalizeUrl(actual);
    if (key === 'domain') return required.toLowerCase() === actual.toLowerCase();
    return required === actual;
  });
}

function matches(grant: Assignment, identity: AdminIdentity) {
  if (normalizeUrl(identity.issuer) !== normalizeUrl(grant.issuer)) return false;
  switch (grant.kind) {
    case 'account':
      return isListedAdminAccount([{ serverUrl: grant.issuer, account: grant.principal }], identity.issuer, [identity.account]);
    case 'idp': return identity.providerGroups.includes(grant.principal);
    case 'group': return identity.groups.includes(grant.principal);
    default: return false;
  }
}

export function matchingGrants(policy: AccessPolicy, identity: AdminIdentity, now: number) {
  return policy.assignments.filter(grant =>
    (grant.expires === undefined || grant.expires > now) && matches(grant, identity));
}

export function effectiveGrants(policy: AccessPolicy, identity: AdminIdentity, now: number) {
  return matchingGrants(policy, identity, now).filter(grant => evaluateWindow(grant.window, now).allowed);
}

export function allowed(policy: AccessPolicy, grants: Assignment[], permission: Permission, target: ResourceScope) {
  return grants.some(grant => containsScope(grant.scope, target) && rolePermissions(policy, grant.role).includes(permission));
}

/** The grantor must retain each permission for the entire requested period and scope. */
export function canDelegate(policy: AccessPolicy, grants: Assignment[], proposed: Assignment) {
  const available = grants.filter(grant => (!grant.window || grant.window.mode === 'report') && containsScope(grant.scope, proposed.scope) &&
    (grant.expires === undefined || (proposed.expires !== undefined && grant.expires >= proposed.expires)));
  const requested = rolePermissions(policy, proposed.role);
  return requested.length > 0 && (['roles.create', ...requested] as Permission[]).every(permission =>
    available.some(grant => rolePermissions(policy, grant.role).includes(permission)));
}
