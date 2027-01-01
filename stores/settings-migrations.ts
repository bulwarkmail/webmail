import { isDensity } from '@/lib/density';
import { readTableColumns } from '@/lib/table-columns';
import { normalizeNotificationMutes } from '@/lib/notification-mutes';
import { sanitizeLoginChoices } from '@/lib/login-choices';
import { DEFAULT_EVENT_LENGTH, isEventLength } from '@/lib/calendar-event-length';
import { isMapsProvider } from '@/lib/event-links';
import { sanitizeSortLevels } from '@/lib/message-list-order';
import { isSearchDefaultScope } from '@/lib/search-default-scope';
import { sanitizeFavoriteFolderNames, sanitizeFavoriteFolders } from '@/lib/favorite-folders';
import { sanitizeCustomFolders } from '@/lib/custom-unified';
import { sanitizeSavedSearches } from '@/lib/jmap/search-utils';
import { sanitizeDismissedByLogin } from '@/lib/contacts/not-duplicates';
import {
  DEFAULT_SETTINGS,
  GERMAN_ATTACHMENT_KEYWORDS_1672,
  booleanRecord,
  isSendDelaySeconds,
  isWritingLanguage,
  type SettingsState,
} from './settings-state';
import { sameSettingValue } from './policy-keywords';
import { legacyExplicitSettings } from './settings-policy';
import { isRecord } from '@/lib/is-record';

// An old export can contain only keys that a migration renames or drops.
// Recognise them before migration without adding them to the current defaults.
export const LEGACY_SETTING_KEYS: ReadonlySet<string> = new Set([
  'animationsEnabled',
  'plainLanguage',
  'autoSaveDraftInterval',
  'attachmentPosition',
]);

/**
 * Versioned migration for persisted settings. Exported for tests. Mutates and
 * returns the persisted record so each bump only needs to handle its own delta.
 */
export function migrateSettings(persisted: unknown, version: number): SettingsState {
  // Upgrades start at 1.10.0, which stored version 7. An older copy starts
  // over from the defaults.
  if (version < 7) return {} as SettingsState;
  const state = persisted as Record<string, unknown>;
  if (!isSendDelaySeconds(state.sendDelaySeconds)) {
    state.sendDelaySeconds = 0;
  }
  // Plain wording became the only wording: the switch is gone.
  delete state.plainLanguage;
  // Never read: drafts save 2 s after the last change.
  delete state.autoSaveDraftInterval;
  // Per-account maps: anything else (a synced or hand-edited copy) becomes
  // an empty one, so per-account readers never see another shape.
  if (!isRecord(state.allMailFolderIds)) {
    state.allMailFolderIds = {};
  }
  if (!isRecord(state.preferredIdentityIds)) {
    state.preferredIdentityIds = {};
  }
  // Before the v8 step: a beep or a tinted list from before
  // explicitSettings existed was the default then, and must not be
  // taken as chosen below.
  migrateNotificationSoundDefault(state);
  migrateTintListRowsDefault(state);
  migrateCalendarTasksDefault(state);
  migrateAttachmentKeywordsDefault(state);
  migrateUndoSendDefault(state);
  migrateTrustedSendersBookDefault(state);
  migrateFocusOutlineDefault(state);
  if (version < 18) migrateUnifiedCrossAccountDefault(state);
  migrateConfirmBulkDeleteDefault(state);
  // v15: attachments always sit under the header; the setting is gone.
  dropAttachmentPosition(state);
  // v8: admin policy defaults (#1248) skip settings the user chose.
  // Earlier builds did not record that, so a setting that differs from
  // the build default is taken as chosen.
  if (version < 8 || !Array.isArray(state.explicitSettings)) {
    state.explicitSettings = legacyExplicitSettings(state);
  }
  // v17: an admin may set the tags new users start with (#1612). A tag
  // list stored before is the user's, even the untouched seven.
  if (version < 17) {
    if (Array.isArray(state.emailKeywords)) {
      state.explicitSettings = [...new Set([...(state.explicitSettings as string[]), 'emailKeywords'])];
    }
    state.emailKeywordsChoiceTracked = true;
  }
  migrateAnimationsSetting(state);
  return state as unknown as SettingsState;
}

/**
 * An admin may set the tags new users start with (#1612). A server copy or
 * export from an earlier build holds the tags that account had, even the
 * untouched seven, so its list counts as chosen and no admin default
 * replaces it. A copy from before explicitSettings existed gets the list the
 * import would work out for it, plus the tags.
 */
export function migrateUntrackedKeywords(state: Record<string, unknown>): void {
  if (!Array.isArray(state.emailKeywords) || state.emailKeywordsChoiceTracked === true) return;
  const explicit = Array.isArray(state.explicitSettings)
    ? (state.explicitSettings as unknown[])
    : legacyExplicitSettings(state);
  state.explicitSettings = [...new Set([...explicit, 'emailKeywords'])];
  state.emailKeywordsChoiceTracked = true;
}

/**
 * v15: attachments always show under the message header, so the Attachment
 * position setting is gone. A stored value ('below-message', or the older
 * 'beside-sender') and its "chosen" mark are dropped, so nothing keeps it
 * around and writes it back. Imports and server copies from older builds
 * still carry it and go through this too.
 */
function dropAttachmentPosition(state: Record<string, unknown>): void {
  delete state.attachmentPosition;
  if (Array.isArray(state.explicitSettings)) {
    state.explicitSettings = (state.explicitSettings as unknown[]).filter((key) => key !== 'attachmentPosition');
  }
}

/**
 * v9: the Animations on/off switch became Reduce motion (System / On /
 * Off). Off meant "no animations"; On let the OS setting decide, which is
 * what System does now. Imports and server copies from older builds still
 * carry the old key and go through this too.
 */
function migrateAnimationsSetting(state: Record<string, unknown>): void {
  if (typeof state.animationsEnabled === 'boolean') {
    if (state.reduceMotion === undefined) state.reduceMotion = state.animationsEnabled ? 'system' : 'on';
    delete state.animationsEnabled;
  }
  if (Array.isArray(state.explicitSettings)) {
    state.explicitSettings = (state.explicitSettings as unknown[]).map((key) => (key === 'animationsEnabled' ? 'reduceMotion' : key));
  }
}

/**
 * v10: the new mail sound defaults to Involved instead of the beep. A beep
 * the user never picked was only the old default and moves to Involved; one
 * they picked stays. Imports and server copies from older builds still
 * carry the beep and go through this too.
 */
function migrateNotificationSoundDefault(state: Record<string, unknown>): void {
  if (state.notificationSoundChoice !== 'default') return;
  const chosen = Array.isArray(state.explicitSettings) && state.explicitSettings.includes('notificationSoundChoice');
  if (!chosen) state.notificationSoundChoice = 'involved';
}

/**
 * v11: list rows no longer take their first tag's color by default. A tint
 * the user never switched on was only the old default and goes; one they
 * switched on stays. Imports and server copies from older builds still
 * carry the tint and go through this too.
 */
function migrateTintListRowsDefault(state: Record<string, unknown>): void {
  if (state.tintListRowsByTag !== true) return;
  const chosen = Array.isArray(state.explicitSettings) && state.explicitSettings.includes('tintListRowsByTag');
  if (!chosen) state.tintListRowsByTag = false;
}

/**
 * v13: undo send is on by default, with 5 seconds. Off (0) that the user
 * never picked was only the old default and moves to 5; Off they picked
 * stays. Imports and server copies from older builds still carry the 0 and
 * go through this too.
 */
function migrateUndoSendDefault(state: Record<string, unknown>): void {
  if (state.sendDelaySeconds !== 0) return;
  const chosen = Array.isArray(state.explicitSettings) && state.explicitSettings.includes('sendDelaySeconds');
  if (!chosen) state.sendDelaySeconds = 5;
}

/**
 * v16: the focus outline is off by default. Normal that the user never
 * picked was only the old default and turns off; Normal they picked stays,
 * and so do Thick and Extra thick. Someone who switched on Always show focus
 * wants an outline, so theirs stays too. Imports and server copies from
 * older builds still carry the old default and go through this too.
 */
function migrateFocusOutlineDefault(state: Record<string, unknown>): void {
  if (state.focusRing !== 'normal' || state.focusAlwaysVisible === true) return;
  const chosen = Array.isArray(state.explicitSettings) && state.explicitSettings.includes('focusRing');
  if (!chosen) state.focusRing = 'off';
}

/**
 * Tasks are on by default (pim-8). Off that the user never chose was only
 * the old default and turns on; off they chose stays off. Imports and
 * server copies from older builds still carry the old default and go
 * through this too.
 */
export function migrateCalendarTasksDefault(state: Record<string, unknown>): void {
  if (state.enableCalendarTasks !== false) return;
  const chosen = Array.isArray(state.explicitSettings) && state.explicitSettings.includes('enableCalendarTasks');
  if (!chosen) state.enableCalendarTasks = true;
}

/**
 * The attachment reminder's words, stored as the built-in list from before
 * #1672 by a user who never changed them, become the current built-in list.
 * A list the user changed stays as it is. No version step of its own.
 */
export function migrateAttachmentKeywordsDefault(state: Record<string, unknown>): void {
  const chosen = Array.isArray(state.explicitSettings) && state.explicitSettings.includes('attachmentReminderKeywords');
  if (chosen) return;
  const before = DEFAULT_SETTINGS.attachmentReminderKeywords.filter((k) => !GERMAN_ATTACHMENT_KEYWORDS_1672.includes(k));
  if (sameSettingValue(state.attachmentReminderKeywords, before)) {
    state.attachmentReminderKeywords = [...DEFAULT_SETTINGS.attachmentReminderKeywords];
  }
}

/**
 * v14: trusted senders are kept in their own address book by default. Off
 * (false, the default before 2026-07) or "not decided yet" (null, the
 * default since) that the user never picked turns on; off they picked
 * stays. A choice made before explicitSettings existed (v8) was never
 * recorded for this key, so it turns on too. Imports and server copies
 * from older builds go through this as well, so an older device's copy
 * doesn't switch it back off.
 */
function migrateTrustedSendersBookDefault(state: Record<string, unknown>): void {
  if (!('trustedSendersAddressBook' in state) || state.trustedSendersAddressBook === true) return;
  const chosen = Array.isArray(state.explicitSettings) && state.explicitSettings.includes('trustedSendersAddressBook');
  if (!chosen || typeof state.trustedSendersAddressBook !== 'boolean') state.trustedSendersAddressBook = true;
}

/**
 * v18: the unified mailbox spans every signed-in login by default (#2179).
 * Off that the user never chose was only the old default and turns on; off
 * they explicitly picked stays off.
 */
export function migrateUnifiedCrossAccountDefault(state: Record<string, unknown>): void {
  if (state.unifiedCrossAccount !== false) return;
  const chosen = Array.isArray(state.explicitSettings) && state.explicitSettings.includes('unifiedCrossAccount');
  if (!chosen) state.unifiedCrossAccount = true;
}

/**
 * v19: deleting several messages doesn't ask by default, its toast has Undo.
 * On that the user never chose was only the old default and turns off; on
 * they picked stays. An admin default or lock is applied over it again.
 * Imports and server copies from older builds still carry the old default
 * and go through this too.
 */
function migrateConfirmBulkDeleteDefault(state: Record<string, unknown>): void {
  if (state.confirmBulkDelete !== true) return;
  const chosen = Array.isArray(state.explicitSettings) && state.explicitSettings.includes('confirmBulkDelete');
  if (!chosen) state.confirmBulkDelete = false;
}

/**
 * A copy that comes from outside this build (an export, another device's
 * server copy) goes through the same steps as stored settings, as far as
 * they can apply without a version number.
 */
export function migrateImportedSettings(settings: Record<string, unknown>): void {
  migrateAnimationsSetting(settings);
  migrateNotificationSoundDefault(settings);
  migrateTintListRowsDefault(settings);
  migrateCalendarTasksDefault(settings);
  migrateAttachmentKeywordsDefault(settings);
  migrateUndoSendDefault(settings);
  migrateTrustedSendersBookDefault(settings);
  migrateFocusOutlineDefault(settings);
  migrateConfirmBulkDeleteDefault(settings);
  dropAttachmentPosition(settings);
  migrateUntrackedKeywords(settings);
}

/**
 * Stored settings as this build reads them, whatever an older or newer
 * build, or a synced copy, left in storage.
 */
export function normalizeStoredSettings(state: SettingsState): void {
  // Defensive: a legacy global array or any non-record value (e.g.
  // synced from an older client) is coerced to an empty map so
  // per-account consumers never see a non-record.
  if (!isRecord(state.allMailFolderIds)) {
    state.allMailFolderIds = {};
  }
  if (!isRecord(state.preferredIdentityIds)) {
    state.preferredIdentityIds = {};
  }
  state.proofreadingPlugins = booleanRecord(state.proofreadingPlugins);
  state.proofreadingNoticeSeen = booleanRecord(state.proofreadingNoticeSeen);
  if (!isWritingLanguage(state.writingLanguage)) state.writingLanguage = 'auto';
  if (!isEventLength(state.defaultEventLength)) state.defaultEventLength = DEFAULT_EVENT_LENGTH;
  if (!isMapsProvider(state.mapsProvider)) state.mapsProvider = 'google';
  if (!isRecord(state.hiddenSharedMailAccounts)) {
    state.hiddenSharedMailAccounts = {};
  }
  if (!isRecord(state.sharedMailAccountOrder)) {
    state.sharedMailAccountOrder = {};
  }
  state.favoriteFolders = sanitizeFavoriteFolders(state.favoriteFolders);
  state.favoriteFolderNames = sanitizeFavoriteFolderNames(state.favoriteFolderNames);
  state.calendarVisibility = sanitizeLoginChoices(state.calendarVisibility);
  state.customUnifiedFolders = sanitizeCustomFolders(state.customUnifiedFolders);
  state.birthdayAddressBooks = sanitizeLoginChoices(state.birthdayAddressBooks);
  state.savedSearches = sanitizeSavedSearches(state.savedSearches);
  state.dismissedContactDuplicates = sanitizeDismissedByLogin(state.dismissedContactDuplicates);
  if (!isRecord(state.unifiedExcludedSharedAccounts)) {
    state.unifiedExcludedSharedAccounts = {};
  }
  if (!isRecord(state.signatureSources)) {
    state.signatureSources = {};
  }
  if (!isRecord(state.replyOnlyIdentities)) {
    state.replyOnlyIdentities = {};
  }
  if (!Array.isArray(state.explicitSettings)) {
    state.explicitSettings = [];
  }
  // Stored before tasks were on by default; no version step of its own.
  migrateCalendarTasksDefault(state as unknown as Record<string, unknown>);
  migrateAttachmentKeywordsDefault(state as unknown as Record<string, unknown>);
  state.notificationMutes = normalizeNotificationMutes(state.notificationMutes);
  state.messageListOrder = sanitizeSortLevels(state.messageListOrder);
  if (state.messageListOrderScope !== 'inbox' && state.messageListOrderScope !== 'all') {
    state.messageListOrderScope = 'inbox';
  }
  state.tableColumns = readTableColumns(state.tableColumns);
  // Left behind by a newer build (a downgrade) or a newer synced copy.
  if (!isDensity(state.density)) state.density = 'regular';
  if (!isSearchDefaultScope(state.searchDefaultScope)) {
    state.searchDefaultScope = 'all';
  }
}
