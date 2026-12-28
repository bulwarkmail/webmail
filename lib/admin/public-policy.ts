import { isRecord } from '@/lib/is-record';
import { DEFAULT_SETTINGS } from '@/stores/settings-state';
import { sanitizeOrganisationPolicy } from './organisation-policy';
import { RESTRICTION_KEYS } from './restriction-keys';
import { DEFAULT_FEATURE_GATES, DEFAULT_THEME_POLICY, type SettingRestriction, type SettingsPolicy, type SignInTheme } from './types';

/**
 * The policy a visitor who is not signed in gets. Built field by field from
 * what is read before a sign-in: the sign-in page takes the theme policy and
 * the install switch, and the mobile app, with a password sign-in, the
 * feature gates, the settings' locks and defaults and the push switch. A
 * field that is added to the policy stays signed-in only until it is listed
 * here.
 */

/**
 * The settings only the mobile app has whose value is a text. With a password
 * sign-in the app takes their defaults and locks from this answer. Its yes/no
 * and number settings need no entry (publicRestrictions, publicDefaults). From
 * bulwarkmail/native, src/stores/settings-store.ts: the keys of
 * DEFAULT_PERSISTED with a text value (or activeThemeId) that
 * isPolicySettingKey accepts and SETTINGS_KEY_MAP does not rename, in any
 * release from 0.1.88 (the first that reads the policy) to 0.1.101. A release
 * of the app that adds such a setting adds it here; none is taken out while
 * older releases are in use. The desktop app reads no policy before a sign-in.
 */
export const APP_TEXT_SETTING_KEYS = [
  'activeThemeId', 'attachmentPosition', 'calendarDefaultView', 'calendarTimeFormat', 'filesDefaultSortDir',
  'filesDefaultSortKey', 'filesDefaultViewMode', 'filesFolderLayout', 'mobileFontSize', 'openAtStart',
  'quietHoursEnd', 'quietHoursStart', 'readingPane', 'swipeMode', 'theme',
];

const SETTING_KEYS: ReadonlySet<string> = new Set([...Object.keys(DEFAULT_SETTINGS), ...APP_TEXT_SETTING_KEYS]);
/** Locks also cover things that are no setting, such as the signature. */
const RESTRICTABLE_KEYS: ReadonlySet<string> = new Set([...SETTING_KEYS, ...RESTRICTION_KEYS.map((def) => def.key)]);
const RESTRICTION_FIELDS = ['locked', 'value', 'hidden', 'allowedValues', 'min', 'max'] as const;

function pick(source: unknown, keys: Iterable<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!isRecord(source)) return out;
  for (const key of keys) {
    if (Object.hasOwn(source, key)) out[key] = source[key];
  }
  return out;
}

/** A key that can name a setting. What a plugin's lock is filed under has a dot. */
const SETTING_NAME = /^[A-Za-z][A-Za-z0-9]*$/;

/** A value that can carry nothing private. */
const isPlain = (value: unknown) => typeof value === 'boolean' || typeof value === 'number';

/**
 * Locks on known keys as they are. A key nobody listed keeps its lock too, so
 * that a new switch of the app is never silently free, but no text or list.
 */
function publicRestrictions(source: unknown): Record<string, SettingRestriction> {
  const out: Record<string, SettingRestriction> = {};
  for (const [key, restriction] of Object.entries(isRecord(source) ? source : {})) {
    if (RESTRICTABLE_KEYS.has(key)) {
      out[key] = pick(restriction, RESTRICTION_FIELDS) as SettingRestriction;
    } else if (SETTING_NAME.test(key)) {
      const { value, ...lock } = pick(restriction, ['locked', 'hidden', 'min', 'max', 'value']);
      out[key] = (isPlain(value) ? { ...lock, value } : lock) as SettingRestriction;
    }
  }
  return out;
}

/** Defaults of known keys, and the yes/no and number ones of any other. */
function publicDefaults(source: unknown): Record<string, unknown> {
  return Object.fromEntries(Object.entries(isRecord(source) ? source : {})
    .filter(([key, value]) => SETTING_KEYS.has(key) || (SETTING_NAME.test(key) && isPlain(value))));
}

export function publicPolicy(policy: SettingsPolicy, signInTheme: SignInTheme | null | undefined): SettingsPolicy {
  const { devices } = sanitizeOrganisationPolicy(policy.organisation);
  return {
    features: { ...DEFAULT_FEATURE_GATES, ...pick(policy.features, Object.keys(DEFAULT_FEATURE_GATES)) },
    restrictions: publicRestrictions(policy.restrictions),
    defaults: publicDefaults(policy.defaults),
    themePolicy: {
      ...DEFAULT_THEME_POLICY,
      ...pick(policy.themePolicy, ['disabledBuiltinThemes', 'defaultThemeId', 'defaultColorMode', 'lockColorMode']),
    },
    // The sign-in page applies its theme only when this list or the theme itself says it is forced.
    forceEnabledThemes: (policy.forceEnabledThemes ?? []).filter((id) => id.startsWith('builtin-') || id === signInTheme?.id),
    signInTheme,
    // Two switches are needed before a sign-in, with their everyone-level
    // value: the sign-in page shows the install card (#1959), and the mobile
    // app sets up push with a password sign-in. The app reads a missing
    // pushWithoutContent as not known, so it is always there.
    organisation: { devices: { ...(devices.noInstallPrompt ? { noInstallPrompt: true } : {}), pushWithoutContent: devices.pushWithoutContent } } as SettingsPolicy['organisation'],
    // Empty rather than absent: clients read these as lists and switches.
    forceEnabledPlugins: [],
    pushRelays: [],
    pushRelayUrl: '',
    pushRelayUrlLocked: false,
    defaultSidebarApps: [],
    scopes: [],
    directorySameDomainOnly: false,
    directoryHiddenLocalparts: [],
  };
}
