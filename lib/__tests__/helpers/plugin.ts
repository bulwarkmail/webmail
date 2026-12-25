import type { InstalledPlugin } from '@/lib/plugin-types';

/** A running plugin the user installed and granted every permission it asks for. */
export const makePlugin = (id: string, permissions: string[] = [], over: Partial<InstalledPlugin> = {}): InstalledPlugin => ({
  id, name: id, version: '1.0.0', author: 'test', description: '', type: 'hook',
  permissions, grantedPermissions: permissions, entrypoint: 'index.js',
  enabled: true, status: 'running', settings: {}, ...over,
});
