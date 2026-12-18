import { configManager } from './config-manager';
import { deletePluginConfig } from './plugin-config';
import { forgetPluginForAllUsers } from '@/lib/plugin-secrets/vault';
import { revokeConnectedAccounts } from '@/lib/plugin-secrets/revoke';
import type { CredentialSpec } from '@/lib/plugin-secrets/credentials';
import { logger } from '@/lib/logger';

/**
 * Drop a deleted plugin or theme from the policy lists that refer to it by
 * id. Left behind, a later upload that reuses the id would start out forced
 * on for everyone without the admin asking for it.
 */
export async function forgetExtensionInPolicy(kind: 'plugin' | 'theme', id: string): Promise<void> {
  await configManager.ensureLoaded();
  const key = kind === 'plugin' ? 'forceEnabledPlugins' : 'forceEnabledThemes';
  // Against the stored policy, so a policy save landing at the same time
  // keeps its changes.
  await configManager.updatePolicy((policy) => {
    const list = policy[key] ?? [];
    if (!list.includes(id)) return undefined;
    return { ...policy, [key]: list.filter((x) => x !== id) };
  });
}

/**
 * Everything the server keeps about an admin plugin besides its registry
 * entry: the forced flag, its config (which can hold secrets), and the
 * accounts every user connected for it (lib/plugin-secrets/vault.ts
 * forgetPluginForAllUsers). A plugin installed later under the same id
 * starts clean. `credentials`, the removed version's: the accounts of those
 * that declare `revoke` are revoked on their servers first, best effort and
 * bounded in time (lib/plugin-secrets/revoke.ts).
 */
export async function cleanUpDeletedPlugin(id: string, removed?: { credentials?: Record<string, CredentialSpec> }): Promise<void> {
  await forgetExtensionInPolicy('plugin', id);
  await deletePluginConfig(id);
  await revokeConnectedAccounts(id, removed?.credentials);
  const accounts = await forgetPluginForAllUsers(id);
  if (accounts > 0) logger.info('Removed plugin credentials of users', { plugin: id, accounts });
}
