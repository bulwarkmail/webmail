// The plugin API on the host. Each area exports a table of its methods (the
// permission each needs, whether only the privileged tier may call it, and
// its handler); this file joins them into the one method list and checks
// every call against it before the handler runs. Handlers return only
// structured-cloneable data back to the iframe.

import type { InstalledPlugin, Permission } from '../plugin-types';
import type { ApiCallContext, ApiMethods } from './api-method';
import { pluginHasPermission } from './permissions';
import { ASSISTANT_METHOD_TABLES } from './assistant';
import { ACCOUNT_METHODS } from './host-api-account';
import { APP_METHODS } from './host-api-app';
import { CALENDAR_METHODS } from './host-api-calendar';
import { CHECKER_METHODS } from './host-api-checker';
import { COMPOSE_METHODS } from './host-api-compose';
import { COMPOSER_METHODS } from './host-api-composer';
import { CONFIG_METHODS } from './host-api-config';
import { CONTACT_METHODS } from './host-api-contacts';
import { CRYPTO_METHODS } from './host-api-crypto';
import { FORWARD_METHODS } from './host-api-forward';
import { withinRate } from './host-api-input';
import { KEYSTORE_METHODS } from './host-api-keystore';
import { KEYWORD_METHODS } from './host-api-keywords';
import { MAIL_METHODS } from './host-api-mail';
import { MESSAGE_LIST_METHODS } from './host-api-message-list';
import { NETWORK_METHODS } from './host-api-network';
import { RAW_MAIL_METHODS } from './host-api-raw-mail';
import { SETTINGS_METHODS } from './host-api-settings';
import { SIEVE_METHODS } from './host-api-sieve';
import { STORAGE_METHODS } from './host-api-storage';
import { TRANSLATE_METHODS } from './host-api-translate';
import { UI_METHODS } from './host-api-ui';
import { SURFACE_METHODS } from './host-api-surfaces';

/** Every area's table. No method is in more than one (plugin-api-method-list.test.ts). */
export const API_AREAS: readonly ApiMethods[] = [
  STORAGE_METHODS,
  UI_METHODS,
  SURFACE_METHODS,
  NETWORK_METHODS,
  TRANSLATE_METHODS,
  RAW_MAIL_METHODS,
  KEYWORD_METHODS,
  MESSAGE_LIST_METHODS,
  SIEVE_METHODS,
  MAIL_METHODS,
  FORWARD_METHODS,
  COMPOSE_METHODS,
  COMPOSER_METHODS,
  CHECKER_METHODS,
  CALENDAR_METHODS,
  SETTINGS_METHODS,
  CONTACT_METHODS,
  ACCOUNT_METHODS,
  APP_METHODS,
  CONFIG_METHODS,
  CRYPTO_METHODS,
  KEYSTORE_METHODS,
  // The AI assistant's host APIs, one table per area (lib/plugin-sandbox/assistant).
  ...ASSISTANT_METHOD_TABLES,
];

/** The plugin API: every method a plugin may call. */
export const API_METHODS: ApiMethods = Object.assign({}, ...API_AREAS);

/** The permission each method needs (null: none, or checked per call). */
export const PERM_PER_METHOD: Readonly<Record<string, Permission | null>> = Object.fromEntries(
  Object.entries(API_METHODS).map(([method, spec]) => [method, spec.permission]),
);

/** Resolves an api-request method against the per-plugin permissions. */
export async function dispatchApiCall(
  plugin: InstalledPlugin,
  method: string,
  args: unknown[],
  opts?: ApiCallContext,
): Promise<unknown> {
  // The name comes from the plugin's frame: `['storage.keys']` would find the
  // same record as the string it turns into.
  const spec = typeof method === 'string' && Object.prototype.hasOwnProperty.call(API_METHODS, method)
    ? API_METHODS[method]
    : undefined;
  // Tier gate: privileged-only methods are refused for untrusted (null-origin)
  // instances even if the permission is somehow present. Defence-in-depth on
  // top of the load-time tier resolution.
  if (spec?.privileged && !opts?.privileged) {
    throw new Error(`Method "${method}" requires the privileged plugin tier`);
  }
  if (!spec) throw new Error(`Unknown API method "${method}"`);
  // Permission gate
  if (spec.permission !== null && !pluginHasPermission(plugin, spec.permission)) {
    throw new Error(`Plugin "${plugin.id}" lacks permission "${spec.permission}"`);
  }
  if (spec.rate && !withinRate(spec.rate.kind, plugin.id, spec.rate.max, spec.rate.windowMs)) {
    throw new Error(`${method}: too many calls, try again in ${spec.rate.windowMs ? 'a few minutes' : 'a minute'}`);
  }
  return spec.run(plugin, args, opts);
}
