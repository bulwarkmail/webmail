import { isDensity } from '@/lib/density';
import { normalizeNotificationMutes } from '@/lib/notification-mutes';
import { settingsHooks } from '@/lib/plugin-hooks';
import { sanitizeLoginChoices } from '@/lib/login-choices';
import { isEventLength } from '@/lib/calendar-event-length';
import { isMapsProvider } from '@/lib/event-links';
import { normalizeFilesSettings } from '@/lib/files-settings';
import { sanitizeSortLevels } from '@/lib/message-list-order';
import { hoverEntriesFrom } from '@/lib/hover-actions';
import { isSearchDefaultScope } from '@/lib/search-default-scope';
import { isUnreadSectionSize } from '@/lib/unread-first';
import { sanitizeSignatureDetails } from '@/lib/org-signature';
import { sanitizeFavoriteFolderNames, sanitizeFavoriteFolders } from '@/lib/favorite-folders';
import { ACCESSIBILITY_KEYS, isAllowedAccessibilityValue } from '@/lib/accessibility-settings';
import { isValidSubAddressDelimiter } from '@/lib/sub-addressing';
import { NEVER_CHANGED, SETTINGS_STAMPS_FIELD, localChangeWins, readStamps } from '@/lib/settings-sync-stamps';
import { PLUGIN_SYNC_FIELD } from '@/lib/plugin-sync';
import { exportPluginSync, importPluginSync } from '@/lib/plugin-sandbox/synced-prefs';
import { sanitizeCustomFolders } from "@/lib/custom-unified";
import { sanitizeSavedSearches } from '@/lib/jmap/search-utils';
import {
  mergeDismissedPairs,
  sameDismissedPairs,
  sanitizeDismissedByLogin,
  type DismissedDuplicatePairs,
  type DismissedDuplicatesByLogin,
} from '@/lib/contacts/not-duplicates';
import { syncedThemePick, useThemeStore } from './theme-store';
import { useLocaleStore } from './locale-store';
import {
  CROSS_ACCOUNT_VIEW_KEYS,
  DEFAULT_SETTINGS,
  DEVICE_LOCAL_SETTING_KEYS,
  EMPTY_FOLDER_ACTION,
  PER_ACCOUNT_MAP_KEYS,
  booleanRecord,
  isReplyQuoteDisplay,
  isSendDelaySeconds,
  isWritingLanguage,
  type GetSettings,
  type SetSettings,
  type SettingsActionDeps,
  type SettingsState,
} from './settings-state';
import { ownSettings } from './settings-layer';
import { LEGACY_SETTING_KEYS, migrateImportedSettings } from './settings-migrations';
import { legacyExplicitSettings, syncedSidebarApps } from './settings-policy';
import { FALLBACK_KEYWORD_COLOR } from './settings-keywords';
import { getLocalStamps, readThemePick, saveLocalStamps, syncBridges, syncedAccountId, withUnstampedWrites } from './settings-sync';
import { isRecord } from '@/lib/is-record';

type ImportOptions = Parameters<SettingsState['importSettings']>[1];
type SettingsBlobActions = Pick<SettingsState, 'exportSettings' | 'importSettings'>;

// The settings blob: what an export file and a push to the server carry,
// and how one is taken in.

const SKIP = Symbol('skip');

/** What a settings file carries from the other stores (buildExport). */
const CROSS_STORE_KEYS = new Set([
  'theme', 'themeChosen', 'activeThemeId', 'themeChoiceMade', 'customTokens',
  'locale', 'calendarView',
  'templates', 'deletedTemplateIds',
  'icalSubscriptions', 'deletedSubscriptionIds',
]);

function isSettingsFileKey(key: string): boolean {
  return Object.hasOwn(DEFAULT_SETTINGS, key) || CROSS_STORE_KEYS.has(key) || LEGACY_SETTING_KEYS.has(key);
}

/** The values a setting takes; null for any of its default's type. */
const CHECKED_VALUES = new Map<string, readonly unknown[] | null>([
  ['emailDownloadTemplate', null],
  ['attachmentDownloadTemplate', null],
  ['bundleDownloadTemplate', null],
  ['filenameSpaceReplacement', ['keep', 'underscore', 'dash']],
  ['filenameLowercase', null],
  ['filenameStripDiacritics', null],
  ['filenameCollapseSeparators', null],
  ['postExportAction', ['keep', 'archive', 'trash']],
  ['emptyFolderAction', EMPTY_FOLDER_ACTION],
  ['trustedSendersAddressBook', null],
]);

function isKnownValue(key: string, value: unknown): boolean {
  const allowed = CHECKED_VALUES.get(key);
  if (allowed === undefined) return true;
  return allowed ? allowed.includes(value) : typeof value === typeof DEFAULT_SETTINGS[key as keyof typeof DEFAULT_SETTINGS];
}

/** Lists whose entries are all text. */
const TEXT_LISTS = new Set(['trustedSenders', 'attachmentReminderKeywords', 'hiddenCompanyCalendars', 'attachmentActions']);

/** The entries of a blob's list this build can use: one it can't doesn't cost the others. */
function usableEntries(key: string, list: unknown[]): unknown[] {
  if (TEXT_LISTS.has(key)) return list.filter((entry) => typeof entry === 'string');
  if (key === 'sidebarApps') return list.flatMap((entry) => syncedSidebarApps([entry]) ?? []);
  if (key === 'emailKeywords') {
    return list
      .filter((entry) => isRecord(entry) && typeof entry.id === 'string' && entry.id !== '' && typeof entry.label === 'string')
      .map((entry) => (isRecord(entry) && typeof entry.color !== 'string' ? { ...entry, color: FALLBACK_KEYWORD_COLOR } : entry));
  }
  return list;
}

/**
 * A blob's value for one setting as this build keeps it, or SKIP when it
 * can't take it and the current value stays.
 */
function importedValue(key: string, value: unknown): unknown {
  if (key === 'subAddressDelimiter' && !isValidSubAddressDelimiter(value as string)) return SKIP;
  if (key === 'sendDelaySeconds' && !isSendDelaySeconds(value)) return 0;
  // An enum the page doesn't know (an older or newer export, a
  // hand-edited file) keeps the current value.
  if (!isAllowedAccessibilityValue(key, value)) return SKIP;
  if (key === 'defaultEventLength' && !isEventLength(value)) return SKIP;
  if (key === 'mapsProvider' && !isMapsProvider(value)) return SKIP;
  if (key === 'density' && !isDensity(value)) return SKIP;
  // Validity of the zone id itself is checked at use time
  // (lib/timezone resolveTimeZone falls back to the browser zone),
  // so only reject non-strings here.
  if (key === 'timeZone' && typeof value !== 'string') return SKIP;
  // Ignore a legacy global allMailFolderIds (string[] | null) or any
  // non-record value - this build keys it per account.
  if (key === 'allMailFolderIds' && !isRecord(value)) return SKIP;
  // Per-account map (accountId -> identityId); ignore any legacy
  // global/non-record value rather than corrupting the map.
  if (key === 'preferredIdentityIds' && !isRecord(value)) return SKIP;
  if (key === 'proofreadingPlugins' || key === 'proofreadingNoticeSeen') return booleanRecord(value);
  if (key === 'emailKeywordsMoved') {
    return isRecord(value) ? Object.fromEntries(Object.entries(value).filter(([id, mark]) => id !== '__proto__' && (mark === true || (typeof mark === 'string' && mark !== '')))) : SKIP;
  }
  if (key === 'writingLanguage' && !isWritingLanguage(value)) return SKIP;
  if ((key === 'hiddenSharedMailAccounts' || key === 'sharedMailAccountOrder' || key === 'unifiedExcludedSharedAccounts' || key === 'replyOnlyIdentities' || key === 'signatureSources') && !isRecord(value)) return SKIP;
  if (key === 'calendarVisibility') return isRecord(value) ? sanitizeLoginChoices(value) : SKIP;
  if (key === 'customUnifiedFolders') return sanitizeCustomFolders(value);
  if (key === 'birthdayAddressBooks') return isRecord(value) ? sanitizeLoginChoices(value) : SKIP;
  if (key === 'savedSearches') return sanitizeSavedSearches(value);
  if (key === 'dismissedContactDuplicates') return isRecord(value) ? sanitizeDismissedByLogin(value) : SKIP;
  if (key === 'favoriteFolders') return isRecord(value) ? sanitizeFavoriteFolders(value) : SKIP;
  if (key === 'favoriteFolderNames') return isRecord(value) ? sanitizeFavoriteFolderNames(value) : SKIP;
  if (key === 'signatureDetails') return sanitizeSignatureDetails(value);
  if (key === 'notificationMutes') return normalizeNotificationMutes(value);
  if (key === 'filesSettings') return normalizeFilesSettings(value);
  // The list order is sent to the server as a sort array, so an
  // unknown criterion from a newer/older client must never get
  // through (an unsupportedSort refusal empties the folder).
  if (key === 'messageListOrder') return sanitizeSortLevels(value);
  if (key === 'messageListOrderScope' && value !== 'inbox' && value !== 'all') return SKIP;
  // The hover buttons: entries this build can place, each once (#2136).
  if (key === 'hoverActions') return hoverEntriesFrom(value) ?? SKIP;
  if (key === 'mvUnreadSectionSize' && !isUnreadSectionSize(value)) return SKIP;
  if (key === 'replyQuoteDisplay' && !isReplyQuoteDisplay(value)) return SKIP;
  if (key === 'searchDefaultScope' && !isSearchDefaultScope(value)) return SKIP;
  if (!isKnownValue(key, value)) return SKIP;
  if (Array.isArray(DEFAULT_SETTINGS[key as keyof typeof DEFAULT_SETTINGS])) {
    return Array.isArray(value) ? usableEntries(key, value) : SKIP;
  }
  // Anything but a real true must not turn on deleting junk for good.
  if (key === 'permanentlyDeleteJunk' && typeof value !== 'boolean') return SKIP;
  return value;
}

export function createSettingsBlobActions(set: SetSettings, get: GetSettings, deps: SettingsActionDeps): SettingsBlobActions {
  const { applyAdminPolicyPatch, applyVisualSettings } = deps;

  const buildExport = (opts?: { forSync?: boolean; subscriptionOwner?: string }): string => {
    const state = ownSettings(get());
    const { templateSyncBridge, calendarSubscriptionSyncBridge, calendarViewSyncBridge } = syncBridges();
    const accountId = opts?.forSync ? syncedAccountId() : undefined;
    const templateSync = templateSyncBridge?.getSyncedState({ accountId });
    const subscriptionSync = calendarSubscriptionSyncBridge?.getSyncedState();
    const settings = {
      fontSize: state.fontSize,
      density: state.density,
      interfaceLayout: state.interfaceLayout,
      mvInboxType: state.mvInboxType,
      mvUnreadSectionSize: state.mvUnreadSectionSize,
      mvUnreadSectionCollapsed: state.mvUnreadSectionCollapsed,
      mvEverythingElseCollapsed: state.mvEverythingElseCollapsed,
      messageListOrder: state.messageListOrder,
      messageListOrderScope: state.messageListOrderScope,
      dateFormat: state.dateFormat,
      dateLocale: state.dateLocale,
      timeFormat: state.timeFormat,
      firstDayOfWeek: state.firstDayOfWeek,
      timeZone: state.timeZone,
      markAsReadDelay: state.markAsReadDelay,
      markReadOnReply: state.markReadOnReply,
      deleteAction: state.deleteAction,
      emptyFolderAction: state.emptyFolderAction,
      returnToListAfterAction: state.returnToListAfterAction,
      messageDoubleClick: state.messageDoubleClick,
      confirmBulkDelete: state.confirmBulkDelete,
      permanentlyDeleteJunk: state.permanentlyDeleteJunk,
      clearSearchOnFolderChange: state.clearSearchOnFolderChange,
      searchDefaultScope: state.searchDefaultScope,
      showPreview: state.showPreview,
      showVerificationCodes: state.showVerificationCodes,
      showAttachmentChips: state.showAttachmentChips,
      showTagChips: state.showTagChips,
      groupListByDate: state.groupListByDate,
      mailLayout: state.mailLayout,
      listColumns: state.listColumns,
      emailsPerPage: state.emailsPerPage,
      externalContentPolicy: state.externalContentPolicy,
      messageSpacing: state.messageSpacing,
      plainTextFont: state.plainTextFont,
      printTheme: state.printTheme,
      mailAttachmentAction: state.mailAttachmentAction,
      attachmentPreviewIn: state.attachmentPreviewIn,
      archiveMode: state.archiveMode,
      hoverActions: state.hoverActions,
      hoverActionsMode: state.hoverActionsMode,
      hoverActionsCorner: state.hoverActionsCorner,
      swipeRightAction: state.swipeRightAction,
      swipeLeftAction: state.swipeLeftAction,
      disableThreading: state.disableThreading,
      desktopClicks: state.desktopClicks,
      trustedSenders: state.trustedSenders,
      trustedSendersAddressBook: state.trustedSendersAddressBook,
      sendConfirmation: state.sendConfirmation,
      quickReplyEnabled: state.quickReplyEnabled,
      replyUnderMessage: state.replyUnderMessage,
      defaultReplyMode: state.defaultReplyMode,
      autoSelectReplyIdentity: state.autoSelectReplyIdentity,
      replyIdentityMatch: state.replyIdentityMatch,
      plainTextMode: state.plainTextMode,
      proofreading: state.proofreading,
      proofreadingPlugins: state.proofreadingPlugins,
      proofreadingNoticeSeen: state.proofreadingNoticeSeen,
      writingLanguage: state.writingLanguage,
      rtlEditingSupport: state.rtlEditingSupport,
      subAddressDelimiter: state.subAddressDelimiter,
      sendDelaySeconds: state.sendDelaySeconds,
      signaturePosition: state.signaturePosition,
      replyQuoteDisplay: state.replyQuoteDisplay,
      signatureNewMailEnabled: state.signatureNewMailEnabled,
      signatureReplyForwardEnabled: state.signatureReplyForwardEnabled,
      signatureSeparatorEnabled: state.signatureSeparatorEnabled,
      signatureDetails: state.signatureDetails,
      requestReadReceiptDefault: state.requestReadReceiptDefault,
      requestDsnDefault: state.requestDsnDefault,
      requireTlsDefault: state.requireTlsDefault,
      archiveAfterReply: state.archiveAfterReply,
      readReceiptResponse: state.readReceiptResponse,
      sessionTimeout: state.sessionTimeout,
      emailNotificationsEnabled: state.emailNotificationsEnabled,
      emailNotificationSound: state.emailNotificationSound,
      notificationSoundChoice: state.notificationSoundChoice,
      pushNotifyInboxOnly: state.pushNotifyInboxOnly,
      notificationMutes: state.notificationMutes,
      pushRelayUrl: state.pushRelayUrl,
      protocolOpenMode: state.protocolOpenMode,
      startApp: state.startApp,
      calendarNotificationsEnabled: state.calendarNotificationsEnabled,
      calendarNotificationSound: state.calendarNotificationSound,
      calendarInvitationParsingEnabled: state.calendarInvitationParsingEnabled,
      enableCalendarTasks: state.enableCalendarTasks,
      showTasksOnCalendar: state.showTasksOnCalendar,
      showTasksApp: state.showTasksApp,
      taskSortOrder: state.taskSortOrder,
      showBirthdayCalendar: state.showBirthdayCalendar,
      birthdayAddressBooks: state.birthdayAddressBooks,
      hideUnsubscribedCalendars: state.hideUnsubscribedCalendars,
      birthdayCalendarColor: state.birthdayCalendarColor,
      sharedCollectionDefaults: state.sharedCollectionDefaults,
      sharedCalendarColors: state.sharedCalendarColors,
      calendarVisibility: state.calendarVisibility,
      groupContactsByLetter: state.groupContactsByLetter,
      sortContactsByLastName: state.sortContactsByLastName,
      showContactsDirectory: state.showContactsDirectory,
      filesSettings: state.filesSettings,
      showTimeInMonthView: state.showTimeInMonthView,
      calendarTintedEvents: state.calendarTintedEvents,
      calendarMonthTimedEvents: state.calendarMonthTimedEvents,
      showWeekNumbers: state.showWeekNumbers,
      calendarFreeScroll: state.calendarFreeScroll,
      calendarHoverPreview: state.calendarHoverPreview,
      mapsProvider: state.mapsProvider,
      defaultEventLength: state.defaultEventLength,
      calendarLimitHours: state.calendarLimitHours,
      calendarDayStartHour: state.calendarDayStartHour,
      calendarDayEndHour: state.calendarDayEndHour,
      calendarHideNonWorkingDays: state.calendarHideNonWorkingDays,
      calendarNarrowWeekAllDays: state.calendarNarrowWeekAllDays,
      calendarWorkingDays: state.calendarWorkingDays,
      vacationBlockCalendar: state.vacationBlockCalendar,
      vacationCalendarBlocks: state.vacationCalendarBlocks,
      hiddenCompanyCalendars: state.hiddenCompanyCalendars,
      toolbarPosition: state.toolbarPosition,
      hideAccountSwitcher: state.hideAccountSwitcher,
      sidebarAccountSwitcher: state.sidebarAccountSwitcher,
      showRailAccountList: state.showRailAccountList,
      showAdvancedSettings: state.showAdvancedSettings,
      // proInterface is intentionally omitted - it's a per-device choice
      // (see DEVICE_LOCAL_SETTING_KEYS) and must not be synced.
      enableUnifiedMailbox: state.enableUnifiedMailbox,
      includeGroupInUnified: state.includeGroupInUnified,
      unifiedCrossAccount: state.unifiedCrossAccount,
      allMailFolderIds: state.allMailFolderIds,
      preferredIdentityIds: state.preferredIdentityIds,
      signatureSources: state.signatureSources,
      replyOnlyIdentities: state.replyOnlyIdentities,
      enableCrossUnreadView: state.enableCrossUnreadView,
      enableCrossStarredView: state.enableCrossStarredView,
      enableCrossAllView: state.enableCrossAllView,
      senderFavicons: state.senderFavicons,
      showAvatarsInJunk: state.showAvatarsInJunk,
      faviconUnreadBadge: state.faviconUnreadBadge,
      unreadBadgeAllAccounts: state.unreadBadgeAllAccounts,
      colorfulSidebarIcons: state.colorfulSidebarIcons,
      tintListRowsByTag: state.tintListRowsByTag,
      tintListRowsByAccount: state.tintListRowsByAccount,
      showAccountDot: state.showAccountDot,
      showFolderTotalCount: state.showFolderTotalCount,
      hideUnsubscribedFolders: state.hideUnsubscribedFolders,
      showSharedMailAccounts: state.showSharedMailAccounts,
      compactSharedMailboxes: state.compactSharedMailboxes,
      hiddenSharedMailAccounts: state.hiddenSharedMailAccounts,
      sharedMailAccountOrder: state.sharedMailAccountOrder,
      unifiedExcludedSharedAccounts: state.unifiedExcludedSharedAccounts,
      folderIcons: state.folderIcons,
      folderCountModes: state.folderCountModes,
      // Search text can be private. Only the sync target's entry goes to its server.
      customUnifiedFolders: accountId
        ? { [accountId]: state.customUnifiedFolders?.[accountId] ?? [] }
        : state.customUnifiedFolders,
      savedSearches: accountId
        ? { [accountId]: state.savedSearches[accountId] ?? [] }
        : state.savedSearches,
      ...(accountId
        ? (Object.keys(state.dismissedContactDuplicates[accountId] ?? {}).length > 0
          ? { dismissedContactDuplicates: { [accountId]: state.dismissedContactDuplicates[accountId] } }
          : {})
        : { dismissedContactDuplicates: state.dismissedContactDuplicates }),
      favoriteFolders: state.favoriteFolders,
      favoriteFolderNames: state.favoriteFolderNames,
      emailKeywords: state.emailKeywords,
      nestedTags: state.nestedTags,
      emailKeywordsChoiceTracked: state.emailKeywordsChoiceTracked,
      emailKeywordsMoved: state.emailKeywordsMoved,
      attachmentReminderEnabled: state.attachmentReminderEnabled,
      attachmentReminderKeywords: state.attachmentReminderKeywords,
      emptySubjectWarningEnabled: state.emptySubjectWarningEnabled,
      placeholderWarningEnabled: state.placeholderWarningEnabled,
      recipientMentionsEnabled: state.recipientMentionsEnabled,
      mentionAddsRecipientTo: state.mentionAddsRecipientTo,
      sharedSentRecipientSuggestions: state.sharedSentRecipientSuggestions,
      collectRecipientAddresses: state.collectRecipientAddresses,
      hideInlineImageAttachments: state.hideInlineImageAttachments,
      alwaysCollapseQuotes: state.alwaysCollapseQuotes,
      showConversationInReader: state.showConversationInReader,
      attachmentImagePreviewsEnabled: state.attachmentImagePreviewsEnabled,
      attachmentActions: state.attachmentActions,
      emailDownloadTemplate: state.emailDownloadTemplate,
      attachmentDownloadTemplate: state.attachmentDownloadTemplate,
      bundleDownloadTemplate: state.bundleDownloadTemplate,
      filenameSpaceReplacement: state.filenameSpaceReplacement,
      filenameLowercase: state.filenameLowercase,
      filenameStripDiacritics: state.filenameStripDiacritics,
      filenameCollapseSeparators: state.filenameCollapseSeparators,
      postExportAction: state.postExportAction,
      sidebarApps: state.sidebarApps,
      keepAppsLoaded: state.keepAppsLoaded,
      onboardingCompleted: state.onboardingCompleted,
      tourCompleted: state.tourCompleted,
      showOnboardingOnNewDevices: state.showOnboardingOnNewDevices,
      debugMode: state.debugMode,
      debugCategories: state.debugCategories,
      settingsSyncDisabled: state.settingsSyncDisabled,
      explicitSettings: state.explicitSettings,
      // When each setting last changed, so the server keeps whichever
      // device changed it last (lib/settings-sync-stamps).
      ...(opts?.forSync ? { [SETTINGS_STAMPS_FIELD]: { ...getLocalStamps().stamps } } : {}),
      emailAlwaysLightMode: state.emailAlwaysLightMode,
      showToolbarLabels: state.showToolbarLabels,
      ...Object.fromEntries(ACCESSIBILITY_KEYS.map((key) => [key, state[key]])),
      // Cross-store settings
      theme: useThemeStore.getState().theme,
      themeChosen: useThemeStore.getState().themeChosen,
      // The picked theme: activeThemeId and themeChoiceMade.
      ...syncedThemePick(),
      // A file backs up this browser's colours. They stay local during account sync.
      ...(!opts?.forSync ? { customTokens: useThemeStore.getState().customTokens } : {}),
      locale: useLocaleStore.getState().locale,
      ...(calendarViewSyncBridge ? { calendarView: calendarViewSyncBridge.get() } : {}),
      // Omitted entirely (rather than emitted empty) if the bridge has
      // not registered, so an importing device leaves its templates alone.
      // Templates the account keeps itself are left out of a sync push;
      // the flag has the stored blob drop its old copy (mergeStoredTemplates).
      // Only in a push: a settings file is for this browser's own settings.
      // Plugins' on/off, settings and synced storage, per account (#1327).
      ...(accountId ? { [PLUGIN_SYNC_FIELD]: exportPluginSync(accountId) } : {}),
      ...(templateSync && opts?.forSync && templateSync.storedInAccount
        ? { templatesInMetadata: true }
        : templateSync
          ? {
              templates: templateSync.templates,
              deletedTemplateIds: templateSync.deletedTemplateIds,
            }
          : {}),
      // Omitted entirely if the bridge has not registered, so an importing
      // device leaves its calendar subscriptions alone.
      ...(subscriptionSync
        ? {
            // A server blob carries only its own login's subscriptions:
            // feed URLs are secrets, and another login's (or an unowned
            // one's) would reappear there after that login signs out.
            icalSubscriptions: opts?.subscriptionOwner
              ? subscriptionSync.icalSubscriptions.filter(
                  (sub) => sub.owner === opts.subscriptionOwner,
                )
              : subscriptionSync.icalSubscriptions,
            deletedSubscriptionIds: subscriptionSync.deletedSubscriptionIds,
          }
        : {}),
    };
    return JSON.stringify(settings, null, 2);
  };

  const importBlob = (json: string, opts?: ImportOptions): boolean => {
    const { templateSyncBridge, calendarSubscriptionSyncBridge, calendarViewSyncBridge } = syncBridges();
    const fromServer = Boolean(opts?.serverAccountId);
    try {
      const settings = JSON.parse(json);

      // Validate settings
      if (typeof settings !== 'object' || settings === null) {
        return false;
      }

      // A file must name a current or former setting. A server copy may be empty.
      if (!fromServer && !Object.keys(settings).some(isSettingsFileKey)) {
        return false;
      }

      migrateImportedSettings(settings);

      // What the blob says the user chose.
      const blobExplicit: string[] = Array.isArray(settings.explicitSettings)
        ? settings.explicitSettings.filter((key: unknown): key is string => typeof key === 'string')
        : legacyExplicitSettings(settings);

      // A server copy doesn't replace a setting changed here after that
      // copy was written, whose push never got through (a reload inside
      // the debounce, a closed window, no connection). A later change on
      // another device still wins for that setting.
      const serverStamps = fromServer ? readStamps(settings[SETTINGS_STAMPS_FIELD]) : null;
      const local = serverStamps ? getLocalStamps() : null;
      const chosenHere = new Set(get().explicitSettings);
      const keepsLocal = (key: string) => serverStamps !== null && local !== null && localChangeWins(local, serverStamps, key, chosenHere.has(key));
      const takeOverStamp = (key: string) => {
        if (!serverStamps || !local) return;
        // A chosen setting keeps the oldest stamp too: it was set before anybody noted when.
        const at = serverStamps[key] ?? 0;
        if (at > NEVER_CHANGED || (at && blobExplicit.includes(key))) local.stamps[key] = at;
        else delete local.stamps[key];
        delete local.dirty[key];
      };

      // Apply settings, noting which keys were taken over for the
      // onSettingsImport hook.
      const imported: string[] = [];
      const put = (key: string, patch: Record<string, unknown>) => {
        set(patch as Partial<SettingsState>);
        imported.push(key);
      };
      Object.keys(settings).forEach((key) => {
        // explicitSettings is merged below, once it is known which settings were taken over.
        if (!Object.hasOwn(DEFAULT_SETTINGS, key) || key === 'explicitSettings') return;
        if (DEVICE_LOCAL_SETTING_KEYS.has(key)) return;
        if (opts?.keepCrossAccountViews && CROSS_ACCOUNT_VIEW_KEYS.has(key)) return;
        const perAccountMap = fromServer && PER_ACCOUNT_MAP_KEYS.has(key);
        if (keepsLocal(key) && !perAccountMap) return;
        const value = importedValue(key, settings[key]);
        if (value === SKIP) return;
        // Per-account maps (accountId -> value) live in every account's
        // synced settings blob, so a per-account server load must NOT
        // replace the whole map - each account's server is authoritative
        // only for its OWN entry. Merging preserves the other accounts'
        // local values; without this the last account to load clobbers
        // the map and the composer picks another account's default sender
        // (login-order dependent). File imports (no serverAccountId)
        // still replace wholesale.
        if (perAccountMap && opts?.serverAccountId) {
          const existing = (get() as unknown as Record<string, unknown>)[key];
          const merged: Record<string, unknown> = isRecord(existing) ? { ...existing } : {};
          const incoming = value as Record<string, unknown>;
          if (key === 'dismissedContactDuplicates') {
            // Per-entry merge: two browsers marking different groups both keep theirs; no write when unchanged.
            const basePairs = (merged as DismissedDuplicatesByLogin)[opts.serverAccountId];
            const incomingPairs = (incoming as DismissedDuplicatesByLogin)[opts.serverAccountId];
            const joined: DismissedDuplicatePairs = mergeDismissedPairs(basePairs, incomingPairs);
            if (sameDismissedPairs(basePairs, joined)) return;
            if (Object.keys(joined).length > 0) merged[opts.serverAccountId] = joined;
            else delete merged[opts.serverAccountId];
            put(key, { [key]: merged });
            return;
          }
          // A map changed here that the server never got keeps this
          // device's entry, and only fills one it lacks.
          const localWins = keepsLocal(key);
          if (Object.prototype.hasOwnProperty.call(incoming, opts.serverAccountId) &&
              !(localWins && Object.prototype.hasOwnProperty.call(merged, opts.serverAccountId))) {
            merged[opts.serverAccountId] = incoming[opts.serverAccountId];
          }
          if (localWins) set({ [key]: merged } as Partial<SettingsState>);
          else put(key, { [key]: merged });
          return;
        }
        put(key, { [key]: value });
      });

      // Which settings the user chose (#1248): for every setting taken
      // over from the blob, what the blob says; for the rest, what this
      // device knew. A blob from before explicitSettings existed counts a
      // value that differs from the build default as chosen.
      const takenOver = new Set(imported);
      for (const key of takenOver) takeOverStamp(key);
      set({
        explicitSettings: [
          ...new Set([
            ...get().explicitSettings.filter((key) => !takenOver.has(key)),
            ...blobExplicit.filter((key) => takenOver.has(key)),
          ]),
        ],
      });
      // A blob carries whatever defaults applied when it was written, so
      // the operator's current ones go over the settings nobody chose.
      applyAdminPolicyPatch();

      applyVisualSettings();

      // Apply cross-store settings
      // A mode this build does not know (a newer build's, or a hand-edited
      // file) leaves the theme of this browser as it is.
      const isKnownThemeMode = settings.theme === 'light' || settings.theme === 'dark' || settings.theme === 'system';
      // The mark goes with the mode, also when this browser's stay.
      const keepsTheme = [keepsLocal('theme'), keepsLocal('themeChosen')].includes(true);
      if (isKnownThemeMode && !keepsTheme) {
        // A mode the user never chose leaves room for the operator's
        // default (#1280). Blobs from before themeChosen count any mode
        // but the built-in default as chosen.
        const themeChosen = typeof settings.themeChosen === 'boolean' ? settings.themeChosen : settings.theme !== 'system';
        useThemeStore.getState().setTheme(settings.theme, { chosen: themeChosen });
        takeOverStamp('theme');
        takeOverStamp('themeChosen');
      }
      // The picked theme. A blob from before it was kept there has no
      // themeChoiceMade and leaves the theme of this browser as it is.
      const themePick = readThemePick(settings);
      const keepsPick = [keepsLocal('activeThemeId'), keepsLocal('themeChoiceMade')].includes(true);
      if (themePick && !keepsPick) {
        useThemeStore.getState().applySyncedThemePick(themePick);
        takeOverStamp('activeThemeId');
        takeOverStamp('themeChoiceMade');
      }
      if (!fromServer && isRecord(settings.customTokens)) {
        useThemeStore.getState().restoreCustomTokens(settings.customTokens);
        imported.push('customTokens');
      }
      if (settings.locale && !keepsLocal('locale')) {
        useLocaleStore.getState().setLocale(settings.locale);
        takeOverStamp('locale');
      }
      if (settings.calendarView !== undefined && calendarViewSyncBridge && !keepsLocal('calendarView')) {
        calendarViewSyncBridge.apply(settings.calendarView);
        takeOverStamp('calendarView');
      }
      if (local) saveLocalStamps(local);
      // Templates live in their own store but ride along in the synced
      // settings blob (#825). Server loads merge, because every account's
      // blob carries the full (account-agnostic) template list and a stale
      // blob must not clobber it; file imports replace wholesale like the
      // rest of the settings. Blobs from builds that predate template sync
      // have no `templates` key and leave the local store untouched.
      templateSyncBridge?.applySyncedState(
        settings.templates,
        settings.deletedTemplateIds,
        { merge: Boolean(opts?.serverAccountId), accountId: opts?.serverAccountId }
      );
      if (opts?.serverAccountId) importPluginSync(opts.serverAccountId, settings[PLUGIN_SYNC_FIELD]);
      calendarSubscriptionSyncBridge?.applySyncedState(
        settings.icalSubscriptions,
        settings.deletedSubscriptionIds,
        { merge: Boolean(opts?.serverAccountId), owner: opts?.subscriptionOwner }
      );

      // A load from the server reports itself as a sync (loadFromServer);
      // only a file import the user picked is an import.
      if (!opts?.serverAccountId) {
        if (isKnownThemeMode) imported.push('theme');
        if (themePick) imported.push('activeThemeId');
        if (settings.locale) imported.push('locale');
        if (settings.templates !== undefined) imported.push('templates');
        void settingsHooks.onSettingsImport.emit({ keys: imported });
      }

      return true;
    } catch (error) {
      console.error('Failed to import settings:', error);
      return false;
    }
  };

  return {
    exportSettings: (opts) => {
      const json = buildExport(opts);
      if (!opts?.forSync) {
        void settingsHooks.onSettingsExport.emit({ keys: Object.keys(JSON.parse(json)) });
      }
      return json;
    },

    importSettings: (json, opts) => {
      // A server copy is not a change made here: it gets no change stamp.
      return opts?.serverAccountId ? withUnstampedWrites(() => importBlob(json, opts)) : importBlob(json, opts);
    },
  };
}
