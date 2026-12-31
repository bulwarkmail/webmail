import { isDensity } from '@/lib/density';
import type { SettingsPolicy, SettingRestriction } from '@/lib/admin/types';
import { isEventLength } from '@/lib/calendar-event-length';
import { isMapsProvider } from '@/lib/event-links';
import { isSearchDefaultScope } from '@/lib/search-default-scope';
import { UNLOCKABLE_SETTING_KEYS, isAllowedAccessibilityValue, toastDurationAtLeast } from '@/lib/accessibility-settings';
import { isValidSubAddressDelimiter } from '@/lib/sub-addressing';
import { isValidKeywordDefinitionId, MAX_KEYWORD_LABEL_LENGTH } from '@/lib/keyword-nesting';
import { isHoverEntryList } from '@/lib/hover-actions';
import { usePolicyStore } from './policy-store';
import {
  ALL_ATTACHMENT_ACTIONS,
  ATTACHMENT_PREVIEW_IN,
  DEFAULT_SETTINGS,
  DEVICE_LOCAL_SETTING_KEYS,
  MESSAGE_DOUBLE_CLICK,
  MONTH_TIMED_EVENT_STYLES,
  builtInDefault,
  isReplyQuoteDisplay,
  isSendDelaySeconds,
  type AttachmentPreviewIn,
  type MessageDoubleClick,
  type MonthTimedEventStyle,
  type SettingsState,
  type SidebarApp,
} from './settings-state';
import { KEYWORD_PALETTE, type KeywordDefinition } from './settings-keywords';
import { parseHttpUrl } from '@/lib/http-url';
import { isRecord } from '@/lib/is-record';

// What an admin policy may set, and the values it and other clients may put
// into the settings.

const ATTACHMENT_ACTION_IDS: readonly unknown[] = ALL_ATTACHMENT_ACTIONS.map((action) => action.id);

/**
 * The list settings a policy may set too (#1564, #1672), each with the check
 * its entries must pass (the ones the settings pages and lib/settings-schema
 * hold them to). Every list also has each entry once. The tag list has its
 * own check (policyKeywordList). Other lists and maps (folder icons,
 * per-account maps) stay the user's own.
 */
const POLICY_LIST_SETTINGS: Record<string, (value: unknown[]) => boolean> = {
  // Known entries only: the app's actions and where the team and plugin
  // buttons go (lib/hover-actions). An empty list is a choice too.
  hoverActions: isHoverEntryList,
  attachmentActions: (value) => value.every((entry) => ATTACHMENT_ACTION_IDS.includes(entry)),
  // Up to 50 lowercase words, each at most 40 characters on one line.
  attachmentReminderKeywords: (value) => value.length <= 50 && value.every((word) =>
    typeof word === 'string' && word.length >= 1 && word.length <= 40
    && word === word.trim() && word === word.toLowerCase() && !/\p{Cc}/u.test(word)),
  // Days as Date.getDay() numbers, at least one.
  calendarWorkingDays: (value) => value.length >= 1 && value.every((day) =>
    typeof day === 'number' && Number.isInteger(day) && day >= 0 && day <= 6),
};

/** Settings a policy may give a default but never lock (#1612). */
const POLICY_DEFAULT_ONLY_KEYS = new Set<string>(['emailKeywords']);

/** The most tags a `defaults.emailKeywords` list may hold. */
const MAX_POLICY_KEYWORDS = 50;

/**
 * A `defaults.emailKeywords` value (#1612), reduced to the id, label and
 * colour of each tag, or null when it isn't one: at most 50 tags, each with
 * a valid label id (unique without case, as servers fold keywords), a name
 * and a palette colour. An empty list is valid.
 */
function policyKeywordList(value: unknown): KeywordDefinition[] | null {
  if (!Array.isArray(value) || value.length > MAX_POLICY_KEYWORDS) return null;
  const seen = new Set<string>();
  const out: KeywordDefinition[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    const { id, label, color } = entry;
    if (typeof id !== 'string' || !isValidKeywordDefinitionId(id) || seen.has(id.toLowerCase())) return null;
    if (typeof label !== 'string' || label.trim().length === 0 || label.length > MAX_KEYWORD_LABEL_LENGTH) return null;
    if (typeof color !== 'string' || !Object.hasOwn(KEYWORD_PALETTE, color)) return null;
    seen.add(id.toLowerCase());
    out.push({ id, label: label.trim(), color });
  }
  return out;
}

/**
 * A policy value as it is applied: a tag list without the fields it can't
 * set, the attachment reminder's words trimmed and in lowercase (they match
 * without case, and policy.json is written by hand).
 */
function policyValueFor(key: string, value: unknown): unknown {
  if (key === 'emailKeywords') return policyKeywordList(value) ?? value;
  if (key === 'attachmentReminderKeywords' && Array.isArray(value)) {
    return value.map((word) => (typeof word === 'string' ? word.trim().toLowerCase() : word));
  }
  // "Users choose" in a domain or group: its users start with the built-in
  // value, not with Everyone's.
  if (key === 'writingLanguage' && value === '') return builtInDefault(key);
  return value;
}

/** Same tag: id, name and colour. */
function sameKeywordEntry(a: unknown, b: unknown): boolean {
  return isRecord(a) && isRecord(b) && a.id === b.id && a.label === b.label && a.color === b.color;
}

/** Equal values, lists compared entry by entry (tags by id, name and colour). */
export function sameSettingValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length
    && a.every((entry, i) => entry === b[i] || sameKeywordEntry(entry, b[i]));
}

/**
 * Settings an admin policy may set (#1248): plain values (boolean, number,
 * string), the lists in POLICY_LIST_SETTINGS, and the tag list.
 */
function isPolicySettingKey(key: string): boolean {
  if (key === 'explicitSettings' || key === 'emailKeywordsChoiceTracked' || !Object.hasOwn(DEFAULT_SETTINGS, key)) return false;
  if (Object.hasOwn(POLICY_LIST_SETTINGS, key) || key === 'emailKeywords') return true;
  const type = typeof builtInDefault(key);
  return type === 'boolean' || type === 'number' || type === 'string';
}

/**
 * policy.json is written by hand, so a value only applies when it has the
 * build default's type, passes the checks an import makes, and stays within
 * the restriction's allowed values and bounds.
 */
function isAllowedPolicyValue(key: string, value: unknown, restriction?: SettingRestriction): boolean {
  if (!isPolicySettingKey(key)) return false;
  if (key === 'emailKeywords') return policyKeywordList(value) !== null;
  if (Object.hasOwn(POLICY_LIST_SETTINGS, key)) {
    return Array.isArray(value) && POLICY_LIST_SETTINGS[key](value) && new Set(value).size === value.length;
  }
  if (typeof value !== typeof builtInDefault(key)) return false;
  if (typeof value === 'number' && !Number.isFinite(value)) return false;
  if (key === 'sendDelaySeconds' && !isSendDelaySeconds(value)) return false;
  if (key === 'subAddressDelimiter' && !isValidSubAddressDelimiter(value as string)) return false;
  if (key === 'messageListOrderScope' && value !== 'inbox' && value !== 'all') return false;
  if (key === 'searchDefaultScope' && !isSearchDefaultScope(value)) return false;
  if (key === 'replyQuoteDisplay' && !isReplyQuoteDisplay(value)) return false;
  if (key === 'messageDoubleClick' && !MESSAGE_DOUBLE_CLICK.includes(value as MessageDoubleClick)) return false;
  if (key === 'attachmentPreviewIn' && !ATTACHMENT_PREVIEW_IN.includes(value as AttachmentPreviewIn)) return false;
  if (key === 'density' && !isDensity(value)) return false;
  if (key === 'calendarMonthTimedEvents' && !MONTH_TIMED_EVENT_STYLES.includes(value as MonthTimedEventStyle)) return false;
  if (key === 'defaultEventLength' && !isEventLength(value)) return false;
  if (key === 'mapsProvider' && !isMapsProvider(value)) return false;
  if (!isAllowedAccessibilityValue(key, value)) return false;
  if (restriction && typeof restriction === 'object') {
    if (Array.isArray(restriction.allowedValues) && !restriction.allowedValues.includes(value)) return false;
    // 0 keeps toasts until they're closed, which meets any minimum.
    if (key === 'toastDuration' && typeof restriction.min === 'number') {
      return toastDurationAtLeast(value as number, restriction.min);
    }
    if (typeof value === 'number') {
      if (typeof restriction.min === 'number' && value < restriction.min) return false;
      if (typeof restriction.max === 'number' && value > restriction.max) return false;
    }
  }
  return true;
}

/** The built-in default of a setting, before any admin policy. */
export function builtInSettingDefault(key: string): unknown {
  return key === 'theme' ? 'system' : builtInDefault(key);
}

/** A sidebar app list from elsewhere, or null when it isn't one: http(s) links only. */
export function syncedSidebarApps(value: unknown): SidebarApp[] | null {
  if (!Array.isArray(value)) return null;
  const apps: SidebarApp[] = [];
  for (const raw of value) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id || typeof raw.name !== 'string' || typeof raw.url !== 'string') return null;
    if (!parseHttpUrl(raw.url)) return null;
    apps.push({
      id: raw.id,
      name: raw.name,
      url: raw.url,
      icon: typeof raw.icon === 'string' && raw.icon ? raw.icon : 'Globe',
      openMode: raw.openMode === 'inline' ? 'inline' : 'tab',
      showOnMobile: raw.showOnMobile !== false,
    });
  }
  return apps;
}

/**
 * A value another client (the mobile app) keeps in the account's metadata
 * for `key`, as this browser would store it, or undefined when it can't use
 * it: the wrong type, or one the admin policy doesn't allow here. The values
 * the settings pages offer are checked by the caller (lib/settings-schema,
 * kept out of the first script); `checked` says it did for this setting.
 */
export function acceptMetadataSettingValue(key: string, value: unknown, checked: boolean): unknown {
  if (key === 'theme') return value === 'light' || value === 'dark' || value === 'system' ? value : undefined;
  if (!Object.hasOwn(DEFAULT_SETTINGS, key) || key === 'explicitSettings' || DEVICE_LOCAL_SETTING_KEYS.has(key)) return undefined;
  if (key === 'sidebarApps') return syncedSidebarApps(value) ?? undefined;
  if (isPolicySettingKey(key)) {
    const restriction = usePolicyStore.getState().policy.restrictions?.[key];
    return isAllowedPolicyValue(key, value, restriction) ? value : undefined;
  }
  return checked ? value : undefined;
}

/**
 * A policy.json written for builds before Reduce motion (v9) presets or
 * locks `animationsEnabled`; it now means the same `reduceMotion` value.
 */
function withLegacyPolicyKeys<T>(record: Record<string, T>): Record<string, T> {
  if (!Object.hasOwn(record, 'animationsEnabled') || Object.hasOwn(record, 'reduceMotion')) return record;
  const { animationsEnabled: legacy, ...rest } = record as Record<string, unknown>;
  const toMotion = (v: unknown) => (v === false ? 'on' : v === true ? 'system' : v);
  const mapped = isRecord(legacy)
    ? { ...legacy, ...(Object.hasOwn(legacy, 'value') ? { value: toMotion(legacy.value) } : {}) }
    : toMotion(legacy);
  return { ...rest, reduceMotion: mapped } as Record<string, T>;
}

/**
 * Local state and server blobs from before #1248 carry no explicitSettings.
 * There, a value that differs from the build default can only have come from
 * the user, so it counts as their choice. One that matches it is taken as
 * never chosen and picks up the operator's default.
 */
export function legacyExplicitSettings(source: Record<string, unknown>): string[] {
  return Object.keys(source).filter(
    (key) => isPolicySettingKey(key) && !sameSettingValue(source[key], builtInDefault(key)),
  );
}

const warnedDefaults = new Set<string>();

/**
 * Say once per key why a policy default had no effect (#1564): policy.json
 * is written by hand, and a skipped key otherwise just looks ignored.
 */
function warnSkippedDefault(key: string): void {
  if (warnedDefaults.has(key)) return;
  warnedDefaults.add(key);
  console.warn(`[policy] defaults.${key} skipped: not a setting a policy may set, or a value it can't take`);
}

/**
 * What the admin policy changes in `state` (#1248): each `policy.defaults`
 * value for a setting the user has not chosen, then each locked
 * restriction's value (`value`, or the default when it has none) whatever
 * the user chose. Exported for tests.
 */
export function adminPolicyPatch(
  state: Record<string, unknown>,
  policy: Partial<Pick<SettingsPolicy, 'defaults' | 'restrictions'>>,
): Record<string, unknown> {
  const explicit = new Set(Array.isArray(state.explicitSettings) ? (state.explicitSettings as string[]) : []);
  const defaults = withLegacyPolicyKeys(isRecord(policy.defaults) ? policy.defaults : {});
  const restrictions = withLegacyPolicyKeys<SettingRestriction>(isRecord(policy.restrictions) ? policy.restrictions : {});
  const restrictionFor = (key: string) =>
    (Object.hasOwn(restrictions, key) && !POLICY_DEFAULT_ONLY_KEYS.has(key) ? restrictions[key] : undefined);
  const patch: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(defaults)) {
    if (explicit.has(key)) continue;
    const value = policyValueFor(key, raw);
    if (!isAllowedPolicyValue(key, value, restrictionFor(key))) {
      warnSkippedDefault(key);
      continue;
    }
    if (!sameSettingValue(state[key], value)) patch[key] = value;
  }
  for (const [key, restriction] of Object.entries(restrictions)) {
    if (!isRecord(restriction) || restriction.locked !== true) continue;
    if (POLICY_DEFAULT_ONLY_KEYS.has(key)) continue;
    const value = policyValueFor(key, Object.hasOwn(restriction, 'value') ? restriction.value : Object.hasOwn(defaults, key) ? defaults[key] : undefined);
    if (!isAllowedPolicyValue(key, value, restriction)) continue;
    // Text size, contrast, motion and the other reading aids can't be
    // locked: a lock on one of them works as a default the user may change.
    if (UNLOCKABLE_SETTING_KEYS.has(key) && explicit.has(key)) continue;
    if (!sameSettingValue(state[key], value)) patch[key] = value;
    else delete patch[key];
  }
  return patch;
}

/**
 * What goes back to the built-in default when a policy stops applying a
 * value: a default or lock that the previous policy had and the next one
 * doesn't (another account's scopes, or the admin removed it). Only for
 * settings the user hasn't chosen and that still hold the imposed value.
 * Exported for tests.
 */
export function adminPolicyReleasePatch(
  state: Record<string, unknown>,
  previous: Partial<Pick<SettingsPolicy, 'defaults' | 'restrictions'>>,
  next: Partial<Pick<SettingsPolicy, 'defaults' | 'restrictions'>>,
): Record<string, unknown> {
  const explicit = new Set(Array.isArray(state.explicitSettings) ? (state.explicitSettings as string[]) : []);
  const imposed = (policy: typeof previous) => {
    const out = new Map<string, unknown>();
    const defaults = withLegacyPolicyKeys(isRecord(policy.defaults) ? policy.defaults : {});
    const restrictions = withLegacyPolicyKeys<SettingRestriction>(isRecord(policy.restrictions) ? policy.restrictions : {});
    for (const [key, value] of Object.entries(defaults)) out.set(key, policyValueFor(key, value));
    for (const [key, restriction] of Object.entries(restrictions)) {
      if (!isRecord(restriction) || restriction.locked !== true || POLICY_DEFAULT_ONLY_KEYS.has(key)) continue;
      out.set(key, policyValueFor(key, Object.hasOwn(restriction, 'value') ? restriction.value : Object.hasOwn(defaults, key) ? defaults[key] : undefined));
    }
    return out;
  };
  const before = imposed(previous);
  const after = imposed(next);
  const patch: Record<string, unknown> = {};
  for (const [key, value] of before) {
    if (after.has(key) || explicit.has(key) || !isPolicySettingKey(key)) continue;
    if (sameSettingValue(state[key], value) && !sameSettingValue(value, builtInDefault(key))) patch[key] = builtInDefault(key);
  }
  return patch;
}

/**
 * What marks the tag list as the user's choice (#1612), to go into the same
 * write as the change to it. Plugins' keywords.* writes use it too.
 */
export function emailKeywordsChosenPatch(state: Pick<SettingsState, 'explicitSettings'>): Partial<SettingsState> {
  return state.explicitSettings.includes('emailKeywords')
    ? {}
    : { explicitSettings: [...state.explicitSettings, 'emailKeywords'] };
}
