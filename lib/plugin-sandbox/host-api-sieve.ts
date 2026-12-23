// api.sieve: the account's active Sieve script, for delivery-time
// classification.

import { WRITE_RATES, type ApiMethods } from './api-method';
import { useAuthStore } from '@/stores/auth-store';
import { useFilterStore } from '@/stores/filter-store';
import { requireClient } from './host-api-input';

async function doSieveGetActiveScript(): Promise<{ id: string; name: string; content: string } | null> {
  const client = requireClient();
  if (!client.supportsSieve()) return null;
  const scripts = await client.getSieveScripts();
  const active = scripts.find((s) => s.isActive);
  if (!active) return null;
  const content = await client.getSieveScriptContent(active.blobId);
  return { id: active.id, name: active.name, content };
}

/**
 * Re-generate and re-upload the account's active Sieve script through the
 * filter store, which runs the filterHooks.onSieveScriptGenerate transform -
 * the supported way for a plugin to install/update its managed section
 * (e.g. the inbox-category classifier) without clobbering user filters.
 */
async function doSieveRegenerate(): Promise<void> {
  const client = requireClient();
  if (!client.supportsSieve()) throw new Error('Sieve is not supported by this server');
  const filterStore = useFilterStore.getState();
  // Sync from the server first: a background plugin may call this before the
  // filters settings page has ever populated the store.
  await filterStore.fetchFilters(client);
  await useFilterStore.getState().saveFilters(client);
}

export const SIEVE_METHODS: ApiMethods = {
  'sieve.isSupported': {
    permission: 'filters:read',
    run: () => {
      const { client } = useAuthStore.getState();
      return !!client?.supportsSieve();
    },
  },
  'sieve.getActiveScript': { permission: 'filters:read', run: () => doSieveGetActiveScript() },
  'sieve.validateScript': {
    permission: 'filters:write',
    rate: WRITE_RATES.sieve,
    run: (_plugin, args) => {
      if (typeof args[0] !== 'string') throw new Error('sieve.validateScript: content must be a string');
      return requireClient().validateSieveScript(args[0]);
    },
  },
  'sieve.regenerate': { permission: 'filters:write', rate: WRITE_RATES.sieve, run: async () => { await doSieveRegenerate(); } },
};
