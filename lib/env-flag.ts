import { envWord, parseFlag } from '@/lib/flag-words.mjs';
import { logger } from '@/lib/logger';

// A word that is neither on nor off leaves a setting as if it were off, so
// that no value locks anybody out. These count as on instead: that only keeps
// something from being sent out, or is what the setting is without a value.
const ON_WHEN_UNKNOWN = new Set(['NO_THIRD_PARTY_TRAFFIC', 'OTEL_SDK_DISABLED', 'BULWARK_TELEMETRY_DISABLED', 'SUB_ADDRESSING_ENABLED']);

// These only go on with exactly this word. Read as on by surprise they stop a
// running server: sign-in without HTTPS, or an export instead of a start.
const ON_WORD: Record<string, string> = { COOKIE_SECURE: 'true', SHARED_STORE_EXPORT: '1' };

/** The on/off settings besides the boolean ones of the admin configuration. */
const SWITCHES = [
  'ADMIN_CONFIG_READONLY', 'ADMIN_DELEGATION', 'ADMIN_DISCOVERY_CASES', 'ADMIN_POLICY_HISTORY',
  'ADMIN_RETENTION_PREVIEW', 'ADMIN_SESSION_INVENTORY', 'BULWARK_LICENSE_SYNC', 'BULWARK_TELEMETRY',
  'BULWARK_TELEMETRY_ALLOW_PRIVATE', 'BULWARK_TELEMETRY_DISABLED', 'BULWARK_TELEMETRY_ERRORS',
  'BULWARK_UPDATE_CHECK', 'COOKIE_SECURE', 'EXTENSION_DIRECTORY_ALLOW_PRIVATE', 'OTEL_SDK_DISABLED',
  'SHARED_STORE_ALLOW_NO_PASSWORD', 'SHARED_STORE_EXPORT', 'STALWART_FREE_BUSY_SHARING', 'SUB_ADDRESSING_ENABLED',
];

const warned = new Set<string>();

/** An on/off setting from the environment: null when it is not set. An unknown word is logged once. */
export function envFlag(name: string, value: string | undefined = process.env[name]): boolean | null {
  const flag = parseFlag(value);
  const onWord = ON_WORD[name];
  if (flag === true && onWord && value !== onWord) {
    if (!warned.has(name)) {
      warned.add(name);
      logger.warn(`${name}=${JSON.stringify(String(value).slice(0, 40))} counts as off. To switch it on, write ${name}=${onWord} without quotes.`);
    }
    return false;
  }
  if (flag !== undefined) return flag;
  const counts = ON_WHEN_UNKNOWN.has(name);
  if (!warned.has(name)) {
    warned.add(name);
    const also = name === 'BULWARK_TELEMETRY_ERRORS' ? ', daily or instant' : '';
    const words = onWord ?? 'true, 1, yes or on';
    logger.warn(`${name}="${String(value).slice(0, 40)}" is not a known word and counts as ${counts ? 'on' : 'off'}. Use ${words}, or false, 0, no or off${also}.`);
  }
  return counts;
}

/**
 * At start: one line for every switch that is not written as plain true or
 * false and whose reading is worth knowing, so that nobody has to guess what
 * `"true"`, `1` or `true # comment` did.
 */
export function reportEnvSwitches(configSwitches: string[], env: Record<string, string | undefined> = process.env): void {
  for (const name of new Set([...configSwitches, ...SWITCHES])) {
    const value = env[name];
    if (value === undefined || value === '') continue;
    if (name === 'BULWARK_TELEMETRY_ERRORS' && ['daily', 'instant'].includes(envWord(value))) continue;
    const flag = envFlag(name, value);
    if (parseFlag(value) === undefined || flag === null || warned.has(name)) continue;
    // Only the exact word 1 used to switch these two on.
    const onlyOne = name === 'SHARED_STORE_EXPORT' || name === 'BULWARK_TELEMETRY_ALLOW_PRIVATE';
    const plain = flag
      ? value === 'true' && !onlyOne
      : value === envWord(value) && (name !== 'SUB_ADDRESSING_ENABLED' || value === 'false');
    if (!plain) logger.warn(`${name} is set to ${JSON.stringify(value.slice(0, 40))} and is read as ${flag ? 'on' : 'off'}.`);
  }
}
