import type { Permission } from '@/lib/admin/permissions';

export const labels: Partial<Record<Permission, string>> = {
  'audit.view': 'View audit log', 'audit.export': 'Export audit log',
  'sessions.view': 'View administrator sessions', 'sessions.delete': 'End administrator sessions',
};
