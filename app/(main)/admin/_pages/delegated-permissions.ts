import type { Permission, delegatedRoleNames } from '@/lib/admin/permissions';

/**
 * The permissions a delegated role can hold, in the order the pages list
 * them, with the catalog keys of their names (admin.delegation).
 */
const names: Partial<Record<Permission, string>> = {
  'roles.view': 'permission_roles_view', 'roles.export': 'permission_roles_export',
  'audit.view': 'permission_audit_view', 'audit.export': 'permission_audit_export',
  'sessions.view': 'permission_sessions_view', 'sessions.delete': 'permission_sessions_delete',
};

export const delegablePermissions = Object.keys(names) as Permission[];

export function isDelegable(permission: string): boolean {
  return Object.hasOwn(names, permission);
}

/** `t` of the admin.delegation namespace. */
export type Translate = (key: string, values?: Record<string, string | number>) => string;

/** A permission's name, or the permission itself when the pages have none for it. */
export function permissionName(t: Translate, permission: string): string {
  const key = isDelegable(permission) ? names[permission as Permission] : undefined;
  return key ? t(key) : permission;
}

/** The catalog keys of the built-in roles' names (delegatedRoleNames says them in English for the API). */
const roleNames: Record<keyof typeof delegatedRoleNames, string> = {
  auditor: 'role_auditor', helpdesk: 'role_helpdesk', security: 'role_security',
};

/** A role's name: a built-in role's in the user's language, else `custom`, the name it was given. */
export function roleTitle(t: Translate, id: string, custom: string): string {
  return Object.hasOwn(roleNames, id) ? t(roleNames[id as keyof typeof roleNames]) : custom;
}
