import type { Permission } from '@/lib/admin/permissions';

export const labels: Partial<Record<Permission, string>> = {
  'roles.view': 'View delegated access report', 'roles.export': 'Export delegated access report',
  'audit.view': 'View audit log', 'audit.export': 'Export audit log',
  'sessions.view': 'View administrator sessions', 'sessions.delete': 'End administrator sessions',
};
