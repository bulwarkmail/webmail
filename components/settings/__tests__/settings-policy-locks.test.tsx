import { cleanup, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QuickPanel } from '@/components/accessibility/accessibility-quick-panel-body';
import { UNLOCKABLE_SETTING_KEYS } from '@/lib/accessibility-settings';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { setNoThirdPartyTraffic } from '@/lib/third-party-mode';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { usePolicyStore } from '@/stores/policy-store';
import { adminPolicyPatch } from '@/stores/settings-policy';
import { DEFAULT_SETTINGS } from '@/stores/settings-state';
import { useSettingsStore } from '@/stores/settings-store';
import { AboutDataSettings } from '../about-data-settings';
import { AccessibilitySettings } from '../accessibility-settings';
import { CalendarSettings } from '../calendar-settings';
import { ComposingSettings } from '../composing-settings';
import { ContactsSettings } from '../contacts-settings';
import { DownloadsSettings } from '../downloads-settings';
import { GeneralSettings } from '../general-settings';
import { EmailAddressesSection } from '../identity-settings';
import { KeywordSettings } from '../keyword-settings';
import { LanguageSettings } from '../language-settings';
import { LayoutSection, MultipleAccountsSection, SidebarSection } from '../layout-settings';
import { MessageListOrderSettings } from '../message-list-order-settings';
import { MessageListSettings } from '../message-list-settings';
import { NotificationSettings } from '../notification-settings';
import { PrintingSection } from '../printing-settings';
import { PrivacySettings } from '../privacy-settings';
import { ReadingSettings } from '../reading-settings';
import { SidebarAppsSettings } from '../sidebar-apps-settings';

// #2231: every row that writes a setting follows the admin's lock or hide on
// that setting (policy.json can set either for any of them). Without it the
// user changes a value the next policy load puts back, or sees a row the
// admin took away.

vi.mock('../settings-section', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings-section')>()),
  SettingsSection: ({ children, id }: { children: ReactNode; id?: string }) => <div data-section={id}>{children}</div>,
}));
vi.mock('../free-busy-share-setting', () => ({ FreeBusyShareSetting: () => null }));
vi.mock('../addresses-section', () => ({
  AddressesSection: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock('../desktop-telemetry-settings', () => ({ DesktopTelemetrySettings: () => null }));
vi.mock('@/components/mail-transfer/mail-backup-settings', () => ({ MailBackupSettings: () => null }));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ startTour: vi.fn(), resetTourCompletion: vi.fn() }),
}));
vi.mock('@/hooks/use-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-config')>()),
  useConfig: () => ({ appName: 'Bulwark', settingsSyncEnabled: true }),
}));
vi.mock('@/hooks/use-resolved-sidebar-apps', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-resolved-sidebar-apps')>()),
  useManagedSidebarApps: () => [],
}));
// The swipe actions are offered on touch screens only.
vi.mock('@/hooks/use-media-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-media-query')>()),
  useMediaQuery: (query: string) => query === '(pointer: coarse)',
}));
vi.mock('@/lib/web-push', () => ({
  WebPushUnsupportedError: class WebPushUnsupportedError extends Error {},
  isWebPushSupported: () => true,
  isWebPushEnabled: vi.fn(async () => false),
  enableWebPush: vi.fn(async () => ({ subscriptionId: 'sub-1' })),
  disableWebPush: vi.fn(async () => undefined),
  listPushDevices: vi.fn(async () => []),
  mailAccountsWithoutPush: vi.fn(() => []),
  revokePushDevice: vi.fn(async () => undefined),
  serverSupportsEmailPush: vi.fn(() => true),
}));

/** Each row's label (the key the page translates) and the setting or settings it writes. */
type Rows = Record<string, string | readonly string[]>;

interface Page {
  name: string;
  /** What the page needs before all its rows show. */
  setup?: () => void;
  view: () => ReactNode;
  rows: Rows;
}

const PAGES: Page[] = [
  {
    name: 'Calendar',
    setup: () => useSettingsStore.setState({ calendarLimitHours: true, calendarHideNonWorkingDays: true, enableCalendarTasks: true }),
    view: () => <CalendarSettings />,
    rows: {
      default_event_length: 'defaultEventLength',
      invitation_parsing: 'calendarInvitationParsingEnabled',
      show_time_in_month_view: 'showTimeInMonthView',
      tinted_events: 'calendarTintedEvents',
      month_timed_events: 'calendarMonthTimedEvents',
      show_week_numbers: 'showWeekNumbers',
      limit_hours: 'calendarLimitHours',
      visible_hours: ['calendarDayStartHour', 'calendarDayEndHour'],
      hide_non_working_days: 'calendarHideNonWorkingDays',
      working_days: 'calendarWorkingDays',
      calendar_free_scroll: 'calendarFreeScroll',
      hover_preview: 'calendarHoverPreview',
      show_birthday_calendar: 'showBirthdayCalendar',
      enable_tasks: 'enableCalendarTasks',
      show_tasks_on_calendar: 'showTasksOnCalendar',
      show_tasks_app: 'showTasksApp',
    },
  },
  {
    name: 'Composing',
    setup: () => {
      useSettingsStore.setState({ recipientMentionsEnabled: true, attachmentReminderEnabled: true });
      useAuthStore.setState({ client: { hasDelayedSend: () => true, supportsSubmissionExtension: (name: string) => name === 'REQUIRETLS' } } as never);
    },
    view: () => <ComposingSettings />,
    rows: {
      'recipient_mentions.label': 'recipientMentionsEnabled',
      'mention_adds_recipient.label': 'mentionAddsRecipientTo',
      'shared_sent_recipients.label': 'sharedSentRecipientSuggestions',
      'rtl_editing.label': 'rtlEditingSupport',
      'quick_reply.label': 'quickReplyEnabled',
      'reply_quote.label': 'replyQuoteDisplay',
      'signature_position.label': 'signaturePosition',
      'signature_new_mail.label': 'signatureNewMailEnabled',
      'signature_reply_forward.label': 'signatureReplyForwardEnabled',
      'signature_separator.label': 'signatureSeparatorEnabled',
      'undo_send.label': 'sendDelaySeconds',
      'attachment_reminder.label': 'attachmentReminderEnabled',
      'attachment_reminder.keywords_label': 'attachmentReminderKeywords',
      'empty_subject_warning.label': 'emptySubjectWarningEnabled',
      'placeholder_warning.label': 'placeholderWarningEnabled',
      'require_tls.label': 'requireTlsDefault',
      'archive_after_reply.label': 'archiveAfterReply',
    },
  },
  {
    name: 'Message list',
    setup: () => useSettingsStore.setState({ interfaceLayout: 'mountain-view', mvInboxType: 'unread-first', hoverActionsMode: 'floating' }),
    view: () => <MessageListSettings />,
    rows: {
      'group_conversations.label': 'disableThreading',
      'inbox_type.label': 'mvInboxType',
      'unread_section_size.label': 'mvUnreadSectionSize',
      'tint_list_rows.label': 'tintListRowsByTag',
      'show_verification_codes.label': 'showVerificationCodes',
      'hover_actions.label': 'hoverActions',
      'hover_actions.mode_label': 'hoverActionsMode',
      'hover_actions.corner_label': 'hoverActionsCorner',
      'swipe_right_action.label': 'swipeRightAction',
      'swipe_left_action.label': 'swipeLeftAction',
      'archive_mode.label': 'archiveMode',
      'confirm_bulk_delete.label': 'confirmBulkDelete',
      'permanently_delete_junk.label': 'permanentlyDeleteJunk',
      'clear_search_on_folder_change.label': 'clearSearchOnFolderChange',
    },
  },
  {
    name: 'Downloads',
    view: () => <DownloadsSettings />,
    rows: {
      'email_template.label': 'emailDownloadTemplate',
      'attachment_template.label': 'attachmentDownloadTemplate',
      'bundle_template.label': 'bundleDownloadTemplate',
      'spaces.label': 'filenameSpaceReplacement',
      'lowercase.label': 'filenameLowercase',
      'strip_diacritics.label': 'filenameStripDiacritics',
      'collapse_separators.label': 'filenameCollapseSeparators',
      'after_export.label': 'postExportAction',
    },
  },
  {
    name: 'Layout',
    view: () => <LayoutSection />,
    rows: { 'toolbar_position.label': 'toolbarPosition' },
  },
  {
    name: 'Sidebar',
    view: () => <SidebarSection />,
    rows: {
      'sidebar_account_switcher.label': 'sidebarAccountSwitcher',
      'colorful_sidebar_icons.label': 'colorfulSidebarIcons',
      'show_folder_total_count.label': 'showFolderTotalCount',
      'show_rail_account_list.label': 'showRailAccountList',
    },
  },
  {
    name: 'Multiple accounts',
    view: () => <MultipleAccountsSection />,
    rows: { 'account_marker.label': ['tintListRowsByAccount', 'showAccountDot'] },
  },
  {
    name: 'Notifications',
    setup: () => {
      useSettingsStore.setState({ emailNotificationsEnabled: true, calendarNotificationsEnabled: true });
      useAuthStore.setState({ client: { getAccountId: () => 'acct-1', supportsCalendars: () => true }, username: 'me@example.com' } as never);
    },
    view: () => <NotificationSettings />,
    rows: {
      'email.sound': 'emailNotificationSound',
      'favicon_unread_badge.label': 'faviconUnreadBadge',
      'badge_all_accounts.label': 'unreadBadgeAllAccounts',
      'calendar.sound': 'calendarNotificationSound',
      'sound_selection.choose': 'notificationSoundChoice',
      'push.relay_label': 'pushRelayUrl',
    },
  },
  {
    name: 'Reading',
    view: () => <ReadingSettings />,
    rows: {
      'mark_read_on_reply.label': 'markReadOnReply',
      'after_action.label': 'returnToListAfterAction',
      'attachment_click_action.label': 'mailAttachmentAction',
      'attachment_preview_in.label': 'attachmentPreviewIn',
      'attachment_image_previews.label': 'attachmentImagePreviewsEnabled',
      'hide_inline_image_attachments.label': 'hideInlineImageAttachments',
      'attachment_actions.label': 'attachmentActions',
    },
  },
  {
    name: 'Language and region',
    view: () => <LanguageSettings />,
    rows: {
      'date_format.label': 'dateFormat',
      'date_locale.label': 'dateLocale',
      'time_format.label': 'timeFormat',
      'time_zone.label': 'timeZone',
      'first_day.label': 'firstDayOfWeek',
    },
  },
  {
    name: 'Privacy',
    view: () => <PrivacySettings />,
    rows: {
      'request_read_receipt.label': 'requestReadReceiptDefault',
      'request_dsn.label': 'requestDsnDefault',
      'read_receipt_response.label': 'readReceiptResponse',
      'sender_favicons.label': 'senderFavicons',
      'show_avatars_in_junk.label': 'showAvatarsInJunk',
    },
  },
  {
    name: 'Accessibility',
    view: () => <AccessibilitySettings />,
    rows: {
      'compose_font.label': 'composeFontFamily',
      'compose_size.label': 'composeFontSize',
      'confirm_delete.label': 'confirmDelete',
      'confirm_archive.label': 'confirmArchive',
    },
  },
  {
    name: 'Accessibility panel',
    view: () => <QuickPanel isOpen onClose={() => {}} signedIn />,
    rows: { 'single_key_shortcuts.label': 'singleKeyShortcuts' },
  },
  {
    name: 'Contacts',
    view: () => <ContactsSettings />,
    rows: {
      group_by_letter_label: 'groupContactsByLetter',
      sort_by_last_name_label: 'sortContactsByLastName',
    },
  },
  {
    name: 'General',
    view: () => <GeneralSettings supportsCalendar />,
    rows: {
      show_on_new_devices_title: 'showOnboardingOnNewDevices',
      protocol_open_mode_label: 'protocolOpenMode',
    },
  },
  {
    name: 'Addresses',
    view: () => <EmailAddressesSection />,
    rows: { 'sub_address_delimiter.label': 'subAddressDelimiter' },
  },
  {
    name: 'Sidebar apps',
    setup: () => useSettingsStore.setState({ sidebarApps: [] } as never),
    view: () => <SidebarAppsSettings />,
    rows: { keep_loaded: 'keepAppsLoaded' },
  },
  {
    name: 'Printing',
    view: () => <PrintingSection />,
    rows: { style_label: 'printTheme' },
  },
  {
    name: 'Tags',
    view: () => <KeywordSettings />,
    rows: { 'nesting.label': 'nestedTags' },
  },
  {
    name: 'Backup',
    view: () => <AboutDataSettings />,
    rows: { 'settings_sync.label': 'settingsSyncDisabled' },
  },
  {
    name: 'Message list order',
    view: () => <MessageListOrderSettings />,
    rows: { 'scope.label': 'messageListOrderScope' },
  },
];

const keysOf = (rows: Rows) => Object.values(rows).flatMap((keys) => (typeof keys === 'string' ? [keys] : [...keys]));

/** What a row can be changed with. */
const FIELDS = '[role="switch"], [role="radio"], select, input, textarea';

const initial = {
  account: useAccountStore.getState(),
  auth: useAuthStore.getState(),
  policy: usePolicyStore.getState(),
  settings: useSettingsStore.getState(),
};

function setPolicy(locked: readonly string[] = [], hidden: readonly string[] = [], features: Partial<typeof DEFAULT_POLICY.features> = {}) {
  const restrictions: Record<string, { locked?: boolean; hidden?: boolean }> = {};
  for (const key of locked) restrictions[key] = { ...restrictions[key], locked: true };
  for (const key of hidden) restrictions[key] = { ...restrictions[key], hidden: true };
  usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, features: { ...DEFAULT_POLICY.features, ...features }, restrictions }, loaded: true });
}

/**
 * The row of a label: the SettingItem (or the block built like one) that
 * holds the label and the controls. The attachment reminder's words have no
 * search label: their block is the one around the label's text.
 */
function row(label: string): HTMLElement {
  const text = screen.getByText(label);
  return (text.closest('[data-search-label]') ?? text.parentElement!.parentElement!) as HTMLElement;
}

function view(page: Page) {
  page.setup?.();
  render(<>{page.view()}</>);
}

beforeEach(() => {
  useSettingsStore.getState().resetToDefaults();
  useAuthStore.setState({ client: null });
  // Two connected accounts, for the rows that only show with several.
  useAccountStore.setState({
    accounts: [
      { id: 'a', email: 'a@example.org', displayName: 'A', isConnected: true },
      { id: 'b', email: 'b@example.org', displayName: 'B', isConnected: true },
    ],
    activeAccountId: 'a',
  } as never);
  setNoThirdPartyTraffic(false);
});

afterEach(() => {
  cleanup();
  useAccountStore.setState(initial.account, true);
  useAuthStore.setState(initial.auth, true);
  usePolicyStore.setState(initial.policy, true);
  useSettingsStore.setState(initial.settings, true);
  setNoThirdPartyTraffic(false);
});

describe.each(PAGES)('$name: admin locks and hides', (page) => {
  it('shows the lock on each locked row and keeps its controls inert', () => {
    setPolicy(keysOf(page.rows));
    view(page);
    for (const label of Object.keys(page.rows)) {
      const item = row(label);
      expect(within(item).queryByText('org_locked'), label).not.toBeNull();
      expect(item.querySelector('[inert]'), label).not.toBeNull();
      for (const field of item.querySelectorAll(FIELDS)) expect(field.closest('[inert]'), label).not.toBeNull();
    }
  });

  it('leaves each row editable without a lock', () => {
    setPolicy();
    view(page);
    for (const label of Object.keys(page.rows)) {
      const item = row(label);
      expect(within(item).queryByText('org_locked'), label).toBeNull();
      expect(item.querySelector('[inert]'), label).toBeNull();
    }
  });

  it('leaves out each hidden row', () => {
    setPolicy([], keysOf(page.rows));
    view(page);
    for (const label of Object.keys(page.rows)) expect(screen.queryByText(label), label).toBeNull();
  });
});

// A row that writes two settings is held by a lock or hide on either one.
const SHARED_ROWS = PAGES.flatMap((page) =>
  Object.entries(page.rows).flatMap(([label, keys]) =>
    (typeof keys === 'string' ? [] : keys.map((key) => ({ page, label, key })))));

describe.each(SHARED_ROWS)('$label with only $key restricted', ({ page, label, key }) => {
  it('is locked', () => {
    setPolicy([key]);
    view(page);
    expect(within(row(label)).queryByText('org_locked')).not.toBeNull();
  });

  it('is left out', () => {
    setPolicy([], [key]);
    view(page);
    expect(screen.queryByText(label)).toBeNull();
  });
});

describe('Require secure delivery by default (#2265)', () => {
  it('is left out where the mail server has no REQUIRETLS', () => {
    setPolicy();
    useAuthStore.setState({ client: { hasDelayedSend: () => true, supportsSubmissionExtension: () => false } } as never);
    render(<ComposingSettings />);
    expect(screen.queryByText('placeholder_warning.label')).not.toBeNull();
    expect(screen.queryByText('require_tls.label')).toBeNull();
  });
});

describe('Message list order scope', () => {
  it('is locked along with the order', () => {
    setPolicy(['messageListOrder']);
    render(<MessageListOrderSettings />);
    const item = row('scope.label');
    expect(within(item).queryByText('org_locked')).not.toBeNull();
    expect(item.querySelector('[role="switch"]')?.closest('[inert]')).not.toBeNull();
  });
});

const pageNamed = (name: string) => PAGES.find((page) => page.name === name)!;

/**
 * The sections the admin can empty by hiding each of their rows, with all
 * their rows. A page's first section holds the page's title and stays.
 */
const SECTIONS: { page: string; section: string; rows: Rows }[] = [
  {
    page: 'Message list',
    section: 'actions',
    rows: {
      'hover_actions.label': 'hoverActions',
      'hover_actions.mode_label': 'hoverActionsMode',
      'hover_actions.corner_label': 'hoverActionsCorner',
      'swipe_right_action.label': 'swipeRightAction',
      'swipe_left_action.label': 'swipeLeftAction',
    },
  },
  {
    page: 'Message list',
    section: 'delete',
    rows: {
      'delete_action.label': 'deleteAction',
      'empty_folder_action.label': 'emptyFolderAction',
      'archive_mode.label': 'archiveMode',
      'confirm_bulk_delete.label': 'confirmBulkDelete',
      'permanently_delete_junk.label': 'permanentlyDeleteJunk',
    },
  },
  {
    page: 'Message list',
    section: 'loading',
    rows: {
      'emails_per_page.label': 'emailsPerPage',
      'search_default_scope.label': 'searchDefaultScope',
      'clear_search_on_folder_change.label': 'clearSearchOnFolderChange',
    },
  },
  { page: 'Downloads', section: 'downloads', rows: pageNamed('Downloads').rows },
  { page: 'Sidebar', section: 'sidebar', rows: pageNamed('Sidebar').rows },
  {
    page: 'Multiple accounts',
    section: 'accounts',
    rows: { 'unified_mailbox.label': 'enableUnifiedMailbox', 'account_marker.label': ['tintListRowsByAccount', 'showAccountDot'] },
  },
  {
    page: 'Notifications',
    section: 'mail',
    rows: {
      'email.enabled': 'emailNotificationsEnabled',
      'email.sound': 'emailNotificationSound',
      'email.inbox_only': 'pushNotifyInboxOnly',
      'favicon_unread_badge.label': 'faviconUnreadBadge',
      'badge_all_accounts.label': 'unreadBadgeAllAccounts',
    },
  },
  {
    page: 'Notifications',
    section: 'calendar',
    rows: { 'calendar.enabled': 'calendarNotificationsEnabled', 'calendar.sound': 'calendarNotificationSound' },
  },
  {
    page: 'Reading',
    section: 'attachments',
    rows: {
      'attachment_click_action.label': 'mailAttachmentAction',
      'attachment_preview_in.label': 'attachmentPreviewIn',
      'attachment_image_previews.label': 'attachmentImagePreviewsEnabled',
      'hide_inline_image_attachments.label': 'hideInlineImageAttachments',
      'attachment_actions.label': 'attachmentActions',
    },
  },
  {
    page: 'Privacy',
    section: 'receipts',
    rows: {
      'request_read_receipt.label': 'requestReadReceiptDefault',
      'request_dsn.label': 'requestDsnDefault',
      'read_receipt_response.label': 'readReceiptResponse',
    },
  },
];

describe.each(SECTIONS)('$page: section $section', ({ page: name, section, rows }) => {
  const page = pageNamed(name);
  const drawn = () => document.querySelector<HTMLElement>(`[data-section="${section}"]`);

  it('is left out with each of its rows hidden', () => {
    setPolicy([], keysOf(rows));
    view(page);
    expect(drawn()).toBeNull();
  });

  it.each(Object.entries(rows))('stays while %s is not hidden', (label, keys) => {
    const own: readonly string[] = typeof keys === 'string' ? [keys] : keys;
    setPolicy([], keysOf(rows).filter((key) => !own.includes(key)));
    view(page);
    const holder = drawn();
    expect(holder).not.toBeNull();
    expect(within(holder!).queryByText(label)).not.toBeNull();
  });
});

// Without the hover settings, Quick actions holds only the swipe rows of a touch screen.
describe('Message list: section actions without the hover settings', () => {
  it('is left out with both swipe rows hidden', () => {
    setPolicy([], ['swipeRightAction', 'swipeLeftAction'], { hoverActionsConfigEnabled: false });
    view(pageNamed('Message list'));
    expect(document.querySelector('[data-section="actions"]')).toBeNull();
  });
});

/** A value of the same kind as `value` that differs from it. */
function otherThan(value: unknown): unknown {
  if (typeof value === 'boolean') return !value;
  if (typeof value === 'number') return value + 1;
  if (typeof value === 'string') return `${value}-other`;
  if (Array.isArray(value)) return value.length > 0 ? [] : ['other'];
  throw new Error(`no other value for ${String(value)}`);
}

// The guards above only matter if a lock does hold these settings: a locked
// value in policy.json replaces whatever the user had.
describe.each([...new Set(PAGES.flatMap((page) => keysOf(page.rows)))])('%s', (key) => {
  it('takes the value a lock sets', () => {
    expect(UNLOCKABLE_SETTING_KEYS.has(key)).toBe(false);
    const value = (DEFAULT_SETTINGS as Record<string, unknown>)[key];
    const state = { ...DEFAULT_SETTINGS, [key]: otherThan(value) } as Record<string, unknown>;
    expect(adminPolicyPatch(state, { restrictions: { [key]: { locked: true, value } } })).toEqual({ [key]: value });
  });
});
