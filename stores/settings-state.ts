import type { OwnLayout, ThemeLayout } from '@/lib/theme-layout';
import { DEFAULT_TABLE_COLUMNS, type TableColumn } from '@/lib/table-columns';
import type { Density } from '@/lib/density';
import type { SettingsPolicy } from '@/lib/admin/types';
import type { NotificationSoundChoice } from '@/lib/notification-sound';
import { EMPTY_NOTIFICATION_MUTES, type NotificationMutes } from '@/lib/notification-mutes';
import type { LoginChoices } from '@/lib/login-choices';
import { DEFAULT_EVENT_LENGTH, type EventLength } from '@/lib/calendar-event-length';
import type { MapsProvider } from '@/lib/event-links';
import type { FolderCountMode } from '@/lib/folder-counts';
import type { FolderMode } from '@/lib/folder-modes';
import { DEFAULT_FILES_SETTINGS, type FilesSettings } from '@/lib/files-settings';
import type { MessageListOrderScope, SortLevel } from '@/lib/message-list-order';
import type { TaskSortOrder } from '@/lib/task-order';
import type { SearchDefaultScope } from '@/lib/search-default-scope';
import { UNREAD_SECTION_SIZE } from '@/lib/unread-first';
import { EMPTY_SIGNATURE_DETAILS, type SignatureDetails } from '@/lib/org-signature';
import { ACCESSIBILITY_DEFAULTS, type AccessibilitySettings, type FontSize } from '@/lib/accessibility-settings';
import { DEFAULT_SUB_ADDRESS_DELIMITER } from '@/lib/sub-addressing';
import type { SavedSearch } from '@/lib/jmap/search-utils';
import type { CustomFolders } from '@/lib/custom-unified';
import type { DismissedDuplicatesByLogin } from '@/lib/contacts/not-duplicates';
import { DEFAULT_KEYWORDS, DEV_KEYWORDS, type KeywordDefinition } from './settings-keywords';

// The settings: their types, the state shape and the built-in defaults.


/**
 * Which interface layout drives the shell's geometry. `default` is the app's
 * own layout; `mountain-view` is an optional alternative arrangement of the
 * chrome (search-first top bar, flat 256px navigation rail, pill Compose,
 * docked compose window) that keeps the theme's icons, type and palette.
 */
export type InterfaceLayout = 'default' | 'mountain-view';

/** A double-click on a message in the list (#1814): the reading pane as a click, or a window of its own. */
export const MESSAGE_DOUBLE_CLICK = ['reading-pane', 'new-window'] as const;
export type MessageDoubleClick = typeof MESSAGE_DOUBLE_CLICK[number];
// Mountain View's inbox: Gmail's "Default" or "Unread first" (lib/unread-first.ts).
export type MvInboxType = 'default' | 'unread-first';
type DeleteAction = 'trash' | 'trash-and-read' | 'permanent';
/** What "Empty folder" does. `default` follows the delete action. */
export const EMPTY_FOLDER_ACTION = ['default', 'trash', 'permanent'] as const;
export type EmptyFolderAction = typeof EMPTY_FOLDER_ACTION[number];
export type ReplyMode = 'reply' | 'replyAll';
type SignaturePosition = 'above_quote' | 'below_quote';
/** Whether the quoted messages in a reply start folded behind ••• (#1800). */
export type ReplyQuoteDisplay = 'collapsed' | 'expanded';
export const isReplyQuoteDisplay = (value: unknown): value is ReplyQuoteDisplay =>
  value === 'collapsed' || value === 'expanded';
export type ReplyIdentityMatch = 'exact' | 'domain';
/** How to handle an incoming Disposition-Notification-To (read-receipt) request. */
type ReadReceiptResponse = 'ask' | 'always' | 'never';
export type MentionAddsRecipientTo = 'to' | 'cc' | 'off';
export type DateFormat = 'smart' | 'relative' | 'full';
/**
 * Regional ordering of numeric dates, independent of the `DateFormat` style.
 *   - `auto`  — follow the UI language (today's behaviour).
 *   - `iso`   — ISO 8601, `YYYY-MM-DD`.
 *   - `en-GB` — Day/Month/Year (`DD/MM/YYYY`).
 *   - `en-US` — Month/Day/Year (`MM/DD/YYYY`).
 */
export type DateLocale = 'auto' | 'iso' | 'en-GB' | 'en-US';
export type TimeFormat = '12h' | '24h';
export type FirstDayOfWeek = 0 | 1 | 6; // 0 = Sunday, 1 = Monday, 6 = Saturday
/** IANA zone id that overrides the browser's, or 'auto' to follow the browser (#755). */
type TimeZoneSetting = 'auto' | (string & {});
type ExternalContentPolicy = 'ask' | 'block' | 'allow';
type MailAttachmentAction = 'preview' | 'download';
/** Where an attachment's preview opens: over the whole window, or in the mail area with the folders beside it. */
export const ATTACHMENT_PREVIEW_IN = ['window', 'mail-area'] as const;
export type AttachmentPreviewIn = typeof ATTACHMENT_PREVIEW_IN[number];
export type ToolbarPosition = 'top' | 'below-subject' | 'header';
export type ArchiveMode = 'single' | 'year' | 'month';
export type MailLayout = 'split' | 'focus' | 'horizontal' | 'wide';
/** Lines of a stacked row: 0 is Bulwark's own row, 2 and 3 are cards. */
export type CardLines = 0 | 2 | 3;
export type IconStyle = 'outline' | 'filled';
export type KeySet = 'bulwark' | 'thunderbird';
/** Pixels: the width of the folders and of the list, and the list's height above a reading pane. */
export interface PaneSizes { folders?: number; list?: number; listHeight?: number }

/**
 * The mail layout the mail view actually uses.
 *
 * Mountain View shows the list at full width and opens a conversation in its
 * place, which is the `focus` layout. Rather than writing `focus` into the
 * user's saved `mailLayout`, the layout in force is derived: `focus` under
 * Mountain View, the saved value otherwise. Switching back to the default
 * layout therefore restores whatever the user had chosen.
 *
 * Read the layout through this (or `useEffectiveMailLayout`) wherever it
 * decides what is drawn; read `mailLayout` itself only where the saved
 * preference is being shown or edited.
 */
export function effectiveMailLayout(mailLayout: MailLayout, interfaceLayout: InterfaceLayout, simpleMode = false): MailLayout {
  // Simple mode (Settings > Accessibility) is one column: the list, then the
  // message in its place.
  return interfaceLayout === 'mountain-view' || simpleMode ? 'focus' : mailLayout;
}

/**
 * Spacing around a message body in the reader.
 * - 'auto'  : add a gutter unless the email paints its own full-bleed background
 * - 'always': always add the gutter
 * - 'edge'  : never add one (render edge-to-edge)
 */
export type MessageSpacing = 'auto' | 'always' | 'edge';

/** Font used to render text/plain email bodies. */
type PlainTextFont = 'mono' | 'sans';
type CalendarHoverPreview = 'off' | 'instant' | 'delay-500ms' | 'delay-1s' | 'delay-2s';
/**
 * How the month view draws an event with a start time (#1449): a filled bar
 * like all-day events, its time and title in the calendar colour, or a dot
 * in the calendar colour before them.
 */
export type MonthTimedEventStyle = 'bar' | 'text' | 'dot';
export const MONTH_TIMED_EVENT_STYLES: readonly MonthTimedEventStyle[] = ['bar', 'text', 'dot'];
export type SendDelaySeconds = 0 | 5 | 10 | 30 | 60;
/**
 * The undo send windows a setting may hold. The page offers Off, 5, 10 and
 * 30 seconds; 60 was offered before and stays valid for those who chose it.
 */
const SEND_DELAY_SECONDS: readonly SendDelaySeconds[] = [0, 5, 10, 30, 60];
export const isSendDelaySeconds = (value: unknown): value is SendDelaySeconds =>
  SEND_DELAY_SECONDS.includes(value as SendDelaySeconds);
/** The choices the settings pages offer: 60 only to someone who has it. */
export function undoSendOptions(current: SendDelaySeconds): SendDelaySeconds[] {
  return SEND_DELAY_SECONDS.filter((seconds) => seconds !== 60 || current === 60);
}
export type ProtocolOpenMode = 'active-session' | 'new-tab';
/** The apps Settings > General > Open at start offers (#2164). */
export const START_APPS = ['mail', 'calendar', 'contacts', 'tasks'] as const;
export type StartApp = typeof START_APPS[number];

/**
 * Settings that must never round-trip through the cross-device sync API.
 * Decided per device and kept only in the local zustand-persist storage -
 * a value already stored on the server (from a prior build) is ignored on
 * import.
 */
export const DEVICE_LOCAL_SETTING_KEYS = new Set<string>([
  // The columns fit this screen.
  'proInterface', 'tableColumns', 'themeOverrides', 'themeLayerId', 'ownLayout',
  // What only a theme sets (lib/theme-layout.ts). desktopClicks is a setting of its own (Settings > Reading).
  'cardLines', 'listHeader', 'listHeaderActions', 'quickFilter', 'topBar', 'statusBar', 'hideSingleTab', 'folderHeader', 'folderModes', 'railFolded', 'railSettingsWithApps', 'paneSizes', 'emptyPane', 'attachmentsBelow', 'iconStyle',
  // Trusts headers another account on the server can forge (Lite only).
  'stalwartSpamHeaders',
  'messageMenuIcons', 'selectionSummary', 'composeInWindow', 'composeFullArea', 'composerSendFooter', 'keySet',
]);

/**
 * Maps keyed by account id. Every account's server copy carries one, and a
 * server load takes only the loading account's entry.
 */
export const PER_ACCOUNT_MAP_KEYS = new Set<string>(['preferredIdentityIds', 'signatureSources', 'replyOnlyIdentities', 'customUnifiedFolders', 'allMailFolderIds', 'hiddenSharedMailAccounts', 'sharedMailAccountOrder', 'unifiedExcludedSharedAccounts', 'calendarVisibility', 'birthdayAddressBooks', 'savedSearches', 'favoriteFolders', 'favoriteFolderNames', 'dismissedContactDuplicates']);

/** A map of plugin id → boolean, whatever came in (sync, import, storage). */
export function booleanRecord(value: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'boolean' && k.length <= 200 && k !== '__proto__') out[k] = v;
  }
  return out;
}

export function isWritingLanguage(value: unknown): value is string {
  return value === 'auto' || (typeof value === 'string' && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8}){0,3}$/.test(value));
}

/**
 * Settings that shape views spanning every logged-in account. They are synced
 * with the active account's settings like everything else, but once a device
 * holds several logins they are that device's choice: switching to another
 * account must not turn the merged mailbox off just because that account's
 * stored settings predate it. A first login on a device still takes them from
 * the server.
 */
export const CROSS_ACCOUNT_VIEW_KEYS = new Set<string>([
  'enableUnifiedMailbox',
  'includeGroupInUnified',
  'unifiedCrossAccount',
  'enableCrossUnreadView',
  'enableCrossStarredView',
  'enableCrossAllView',
]);

export type HoverAction = 'delete' | 'star' | 'markRead' | 'archive' | 'tag' | 'spam';
/**
 * One place on a message row's hover bar (#2136): an app action, the team
 * mailbox buttons as one block ('team'), or a plugin's button
 * (`plugin:<plugin id>:<action id>`). See lib/hover-actions.ts.
 */
export type HoverEntry = HoverAction | 'team' | `plugin:${string}`;
/** Action fired by a mobile list-row swipe. 'none' disables that direction. */
export type SwipeAction = 'none' | 'archive' | 'delete' | 'markRead' | 'star' | 'spam';
type HoverActionsMode = 'inline' | 'floating';
type HoverActionsCorner = 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';

export const ALL_HOVER_ACTIONS: { id: HoverAction; labelKey: string }[] = [
  { id: 'delete', labelKey: 'delete' },
  { id: 'star', labelKey: 'star' },
  { id: 'markRead', labelKey: 'mark_read' },
  { id: 'archive', labelKey: 'archive' },
  { id: 'tag', labelKey: 'tag' },
  { id: 'spam', labelKey: 'spam' },
];

/** A button on an attachment tile above an open message. */
export type AttachmentAction = 'download' | 'saveToFiles' | 'rename' | 'copyAsFile';

export const ALL_ATTACHMENT_ACTIONS: { id: AttachmentAction; labelKey: string }[] = [
  { id: 'download', labelKey: 'download' },
  { id: 'saveToFiles', labelKey: 'save_to_files' },
  { id: 'rename', labelKey: 'rename' },
  { id: 'copyAsFile', labelKey: 'copy_as_file' },
];

export type DebugCategory = 'jmap' | 'calendar' | 'tasks' | 'auth' | 'filters' | 'email' | 'push' | 'contacts';

export const ALL_DEBUG_CATEGORIES: { id: DebugCategory; labelKey: string }[] = [
  { id: 'jmap', labelKey: 'jmap' },
  { id: 'calendar', labelKey: 'calendar' },
  { id: 'tasks', labelKey: 'tasks' },
  { id: 'auth', labelKey: 'auth' },
  { id: 'filters', labelKey: 'filters' },
  { id: 'email', labelKey: 'email' },
  { id: 'push', labelKey: 'push' },
  { id: 'contacts', labelKey: 'contacts' },
];

export interface SidebarApp {
  id: string;
  name: string;
  url: string;
  icon: string;       // Lucide icon name (e.g. 'Globe', 'Rss')
  openMode: 'tab' | 'inline'; // Open in new tab or embed inline
  showOnMobile: boolean;
}

const USING_MOCK_SERVER = process.env.NEXT_PUBLIC_DEV_MOCK_JMAP === 'true';

export interface SettingsState extends AccessibilitySettings {
  // Appearance
  fontSize: FontSize;
  density: Density;
  interfaceLayout: InterfaceLayout;
  mvInboxType: MvInboxType;
  // How many unread messages the "Unread first" section shows (#1705).
  mvUnreadSectionSize: number;
  // The folded sections of the "Unread first" inbox; per device.
  mvUnreadSectionCollapsed: boolean;
  mvEverythingElseCollapsed: boolean;
  // Message-list ordering (#718): prioritised sort levels mapped onto the JMAP
  // Email/query sort; empty = chronological. Scope: Inbox only or every folder.
  messageListOrder: SortLevel[];
  messageListOrderScope: MessageListOrderScope;

  // Language & Region
  dateFormat: DateFormat;
  dateLocale: DateLocale;
  timeFormat: TimeFormat;
  firstDayOfWeek: FirstDayOfWeek;
  timeZone: TimeZoneSetting;

  // Email Behavior
  markAsReadDelay: number; // milliseconds (0 = instant, -1 = never)
  markReadOnReply: boolean; // Replying to or forwarding a message also marks it read, whatever markAsReadDelay says (#1756)
  deleteAction: DeleteAction;
  emptyFolderAction: EmptyFolderAction; // What emptying a folder does; `default` follows deleteAction
  permanentlyDeleteJunk: boolean; // Permanently delete emails from junk/spam instead of moving to trash
  confirmBulkDelete: boolean; // Ask before moving several selected emails to Trash (permanent deletes always ask)
  messageDoubleClick: MessageDoubleClick; // What a double-click on a list row does where messages can open in their own window (#1814)
  returnToListAfterAction: boolean; // After delete / archive / move / spam / mark-unread in an open message, return to the list instead of opening the next message
  clearSearchOnFolderChange: boolean; // Reset the search query + advanced filters when switching folders, instead of re-running the search in the newly selected folder (#553 keeps it applied when this is off)
  searchDefaultScope: SearchDefaultScope; // Where a new search looks: all folders, or only the open one (#1485)
  showPreview: boolean;
  showVerificationCodes: boolean; // Offer the one-time code of a sign-in mail as a copy chip in the list and the reader
  showAttachmentChips: boolean; // Show attachment chips in the message list
  showTagChips: boolean; // Show tag badges in the message list
  groupListByDate: boolean; // Date headers (Today, Yesterday, Last week...) while the list is sorted by date
  mailLayout: MailLayout;
  listColumns: boolean; // The list as a table, under a header with a title per column (#262)
  tableColumns: TableColumn[]; // The table's columns in their order, with the widths they were given
  emailsPerPage: number;
  externalContentPolicy: ExternalContentPolicy;
  messageSpacing: MessageSpacing; // Gutter around the message body in the reader
  plainTextFont: PlainTextFont; // Font for text/plain email bodies in the reader
  printTheme: string; // A plugin print style ('<pluginId>/<id>') or 'standard' (Settings > Appearance > Printing)
  mailAttachmentAction: MailAttachmentAction;
  attachmentPreviewIn: AttachmentPreviewIn; // A phone always uses the whole window
  emailAlwaysLightMode: boolean; // Always render email content in light mode
  archiveMode: ArchiveMode; // How to organize archived emails: single folder, by year, or by year+month
  hoverActions: HoverEntry[]; // Quick actions shown on hover in mail list, and where the team and plugin buttons go
  hoverActionsMode: HoverActionsMode; // Display mode: inline (current) or floating corner
  hoverActionsCorner: HoverActionsCorner; // Corner for floating mode
  swipeRightAction: SwipeAction; // Mobile: action when a list row is swiped right
  swipeLeftAction: SwipeAction; // Mobile: action when a list row is swiped left

  // Composer
  sendConfirmation: boolean;
  quickReplyEnabled: boolean;
  replyUnderMessage: boolean; // A reply or forward docks under its message; off, it takes the reading pane like a new message
  defaultReplyMode: ReplyMode;
  autoSelectReplyIdentity: boolean;
  replyIdentityMatch: ReplyIdentityMatch; // With autoSelectReplyIdentity on: 'exact' = configured identities only, 'domain' = also same-domain catch-all addresses (rewrites From) #1000
  plainTextMode: boolean; // Send plain text only (no rich text editor)
  /**
   * Proofreading: checker plugins (compose:check) get what the user writes
   * and underline mistakes. The admin may preset or lock it; the checker
   * reads the policy itself when it runs (lib/proofreading/gate.ts).
   */
  proofreading: boolean;
  /** The user's own on/off per checker plugin id, over `proofreading`. */
  proofreadingPlugins: Record<string, boolean>;
  /** Plugin ids whose "what is sent where" notice the user has seen. */
  proofreadingNoticeSeen: Record<string, boolean>;
  /** The language the user writes in: 'auto' or a BCP 47 tag (editor lang, checkers). */
  writingLanguage: string;
  rtlEditingSupport: boolean; // Show a per-paragraph LTR/RTL direction control in the composer (Gmail-style)
  subAddressDelimiter: string; // Character separating user from tag (e.g. "user+tag@")
  sendDelaySeconds: SendDelaySeconds;
  signaturePosition: SignaturePosition; // Position of the signature relative to quoted text in replies/forwards
  replyQuoteDisplay: ReplyQuoteDisplay; // Quoted text in a reply starts folded or shown in full
  signatureNewMailEnabled: boolean; // Insert the signature automatically in new messages
  signatureReplyForwardEnabled: boolean; // Insert the signature automatically in replies and forwards
  signatureSeparatorEnabled: boolean; // Prefix the signature with the RFC 3676 "-- " delimiter
  signatureDetails: SignatureDetails; // Titles around the name, job title, department, phone, mobile for the organisation signature (lib/org-signature.ts)
  requestReadReceiptDefault: boolean; // Pre-check "request read receipt" in the composer
  requestDsnDefault: boolean; // Pre-check "delivery notification" in the composer where the server takes DSN (#1883)
  requireTlsDefault: boolean; // Deliver every message over TLS only (REQUIRETLS), where the server takes it (#2265)
  archiveAfterReply: boolean; // Archive an Inbox message once a reply to it or a forward of it is sent
  readReceiptResponse: ReadReceiptResponse; // How to respond to incoming read-receipt requests

  // Privacy & Security
  sessionTimeout: number; // minutes (0 = never)
  trustedSenders: string[]; // Email addresses, or `@domain` entries, that can load external content
  // Store trusted senders in a dedicated JMAP address book so they sync across
  // devices. On by default; a server without address books keeps the list on
  // the device (contact store: trustedSendersBookUnavailable).
  trustedSendersAddressBook: boolean;

  // Calendar
  showTimeInMonthView: boolean;
  /** Events as a light tint of their colour with a bar at the start (the Outlook look), not solid blocks. */
  calendarTintedEvents: boolean;
  /** Month view look of events with a start time (#1449). All-day and multi-day events stay bars. */
  calendarMonthTimedEvents: MonthTimedEventStyle;
  showWeekNumbers: boolean;
  /** Scroll continuously through months/weeks/days (#759) instead of one period at a time. */
  calendarFreeScroll: boolean;
  calendarHoverPreview: CalendarHoverPreview;
  /** The map service an event's address opens in (#1972). */
  mapsProvider: MapsProvider;
  /** How long a new event lasts, in minutes (lib/calendar-event-length, #1318). */
  defaultEventLength: EventLength;
  /** Draw only calendarDayStartHour..calendarDayEndHour in the day and week views (#1164). */
  calendarLimitHours: boolean;
  calendarDayStartHour: number;
  calendarDayEndHour: number;
  /** Leave the days missing from calendarWorkingDays out of the week view (#1164). */
  calendarHideNonWorkingDays: boolean;
  /**
   * Week view in a pane under 1000px wide shows all its days; else three
   * at a time, as Google Calendar does (pim-p3-13).
   */
  calendarNarrowWeekAllDays: boolean;
  /** Weekdays as `Date.getDay` numbers (0 = Sunday). */
  calendarWorkingDays: number[];
  /** An out-of-office reply with dates puts a busy event in the calendar (lib/vacation-calendar.ts). */
  vacationBlockCalendar: boolean;
  /** The times of each account's out-of-office event as Bulwark last wrote them, by account id. */
  vacationCalendarBlocks: Record<string, { start: string; end: string }>;
  /** Company calendars (organisation.calendars.feeds) the user hid, by feed id. */
  hiddenCompanyCalendars: string[];

  // Calendar Tasks
  enableCalendarTasks: boolean;
  showTasksOnCalendar: boolean;
  /** Tasks get an app of their own in the app rail, at /tasks (#1698), and leave the calendar's views. */
  showTasksApp: boolean;
  /** Task list sort order: 'default' (due date & priority) or 'manual' ("My order", #2626). */
  taskSortOrder: TaskSortOrder;

  // Contact Birthday Calendar
  showBirthdayCalendar: boolean;
  // Per-login overrides for which address books feed the birthday calendar
  // (omitted books are included).
  birthdayAddressBooks: LoginChoices;
  // Calendars shared with the user that they haven't subscribed to (JMAP
  // isSubscribed) leave the calendar. Off by default: Stalwart makes a new
  // share unsubscribed, so every shared calendar would disappear. (#1731)
  hideUnsubscribedCalendars: boolean;
  birthdayCalendarColor: string;

  // Shared address book or calendar chosen for new items, per login.
  sharedCollectionDefaults: Record<string, string>;
  // Per-viewer color overrides for shared calendars, keyed by
  // sharedCalendarColorKey(). Lets each recipient recolor calendars shared
  // with them without changing the owner's color (see #345).
  sharedCalendarColors: Record<string, string>;
  // The calendars the user showed or hid, by login (AccountEntry.id) and
  // the calendar's id in it (lib/calendar-visibility), so they stay hidden
  // after a sign-out and in other browsers (#1845).
  calendarVisibility: LoginChoices;

  // Contacts Display
  groupContactsByLetter: boolean;
  // Sort (and group) the contact list by surname instead of given name so
  // family members sit together (#963).
  sortContactsByLastName: boolean;
  // The Directory entry in the Contacts sidebar (#1457). Autocomplete, the
  // share dialog and free/busy use the directory either way.
  showContactsDirectory: boolean;

  // Files: view, sort and icons (Settings > Files)
  filesSettings: FilesSettings;

  // Email Notifications
  emailNotificationsEnabled: boolean;
  emailNotificationSound: boolean;
  notificationSoundChoice: NotificationSoundChoice;
  /** Web Push only fires for mail that lands in the Inbox; Sieve-filed mail stays silent. */
  pushNotifyInboxOnly: boolean;
  /** Accounts and folders that never notify (#1169); see lib/notification-mutes. */
  notificationMutes: NotificationMutes;
  /** Chosen Web Push relay URL. Empty = the admin-configured default. */
  pushRelayUrl: string;

  // Protocol Handlers
  protocolOpenMode: ProtocolOpenMode;

  /** Settings > General > Open at start; Mail when the chosen app is not shown. */
  startApp: StartApp;

  // Calendar Notifications
  calendarNotificationsEnabled: boolean;
  calendarNotificationSound: boolean;
  calendarInvitationParsingEnabled: boolean;

  // Layout
  toolbarPosition: ToolbarPosition;
  showToolbarLabels: boolean;
  hideAccountSwitcher: boolean;
  // The account switcher at the head of the folder sidebar. Off leaves the
  // rail's avatar as the one switcher.
  sidebarAccountSwitcher: boolean;
  showRailAccountList: boolean;
  proInterface: boolean;
  // Parts of the layout that have no switch in Settings: a theme's layout block turns them on (lib/theme-layout.ts).
  cardLines: CardLines;
  // Also a switch under Settings > Reading, so it can be on without the theme that sets it.
  desktopClicks: boolean; // As in a desktop mail program: a click opens a row alone, unticks the others and unfolds no conversation
  listHeader: boolean; // Folder name, counts, quick filter and display menu above the list
  listHeaderActions: boolean; // Select and refresh actions beside quick filter and display options in the list header
  quickFilter: boolean; // The quick filter bar is open below that header
  topBar: boolean; // Search and the app menu above the tabs
  statusBar: boolean;
  hideSingleTab: boolean; // No tab strip while Mail is the only tab
  folderHeader: boolean; // Get messages, New message and the folder modes above the folders
  folderModes: FolderMode[] | null; // The sections of the folder pane; null: Bulwark's own arrangement (lib/folder-modes.ts)
  railFolded: boolean;
  railSettingsWithApps: boolean; // Settings directly after the apps in the vertical rail instead of in the footer
  iconStyle: IconStyle; // Outline (default) or filled icons where the icon pack has filled variants
  paneSizes: PaneSizes | null; // A theme's own (hooks/use-column-widths.ts); null for the user's
  emptyPane: boolean; // The reading pane below the list stays while no message is open
  attachmentsBelow: boolean; // Attachments in a bar below the message
  messageMenuIcons: boolean; // The main actions as a row of icons on top of a message's menu
  selectionSummary: boolean; // Several selected messages are listed in the reading pane
  composeInWindow: boolean;
  composeFullArea: boolean; // Composer covers both the message list and the reading pane on desktop
  composerSendFooter: boolean; // Composer Send button in a bottom footer bar with compose tools in the header and formatting toolbar open
  keySet: KeySet;
  /** The active theme whose layout block is in force, null without one (stores/settings-layer.ts). */
  themeLayerId: string | null;
  /** The user's own values of the settings a theme's layer or tabs cover. In memory only. */
  ownLayout: OwnLayout;
  /** Layout settings changed while a theme was on, by theme. They stay on this device and go with the theme. */
  themeOverrides: Record<string, ThemeLayout>;
  // Settings marked `advanced` (power-user and integrator rows) stay hidden
  // until this is on. Synced like the rest: it is a preference, not a device.
  showAdvancedSettings: boolean;

  // Unified Mailbox
  enableUnifiedMailbox: boolean;
  // Include shared/delegated folders in the unified mailbox. Default true: the
  // account-bounded unified view is defined by spanning the account's own folders
  // plus every shared folder it can access.
  includeGroupInUnified: boolean;
  // When true (the default), the unified mailbox merges across every logged-in
  // account (cross-account). When false it stays within the active account
  // boundary (own + shared folders). Gated by the admin
  // `unifiedCrossAccountEnabled` feature.
  unifiedCrossAccount: boolean;

  // Unified Mailbox entries, each gated per-view by the admin policy. These show
  // the All mail / Unread / Starred lists, scoped by `unifiedCrossAccount` and
  // narrowed by the `allMailFolderIds` folder selection.
  enableCrossUnreadView: boolean;
  enableCrossStarredView: boolean;
  enableCrossAllView: boolean;

  // Per-account folder selection narrowing the unified All mail / Unread /
  // Starred lists, keyed by AccountEntry.id. A missing entry = "not configured"
  // -> defaults to inbox + custom folders; an explicit [] = "no own folders".
  customUnifiedFolders: CustomFolders;
  allMailFolderIds: Record<string, string[]>;

  // Per-account default sender identity, keyed by AccountEntry.id -> JMAP
  // Identity id. Synced (and exported) so the chosen default survives clearing
  // site data and follows the user across browsers/devices (issue #507). Kept
  // per account because JMAP identity ids are account-scoped and would collide.
  preferredIdentityIds: Record<string, string>;
  // Addresses that use another address's signature (#1190): AccountEntry.id ->
  // identity id -> source identity id (lib/shared-signatures.ts).
  signatureSources: Record<string, Record<string, string>>;
  // Addresses left out of From for new mail, kept for replies (#1673):
  // AccountEntry.id -> JMAP Identity ids (lib/reply-only-identities.ts).
  replyOnlyIdentities: Record<string, string[]>;

  // Email Display
  disableThreading: boolean; // Show emails as individual messages instead of grouped by conversation

  senderFavicons: boolean;
  showAvatarsInJunk: boolean; // Show profile images/favicons in the junk folder
  faviconUnreadBadge: boolean; // Badge the browser-tab icon with the inbox unread count
  unreadBadgeAllAccounts: boolean; // That badge (and the desktop tray) counts every signed-in account's inbox, not only the open one

  // Sidebar
  colorfulSidebarIcons: boolean; // Tint folder icons by role (inbox blue, junk red, etc.)
  tintListRowsByTag: boolean; // Tint mail-list rows by the first tag color
  tintListRowsByAccount: boolean; // In the unified view, tint rows by account colour instead of showing the account dot
  showAccountDot: boolean; // In the unified view, show the account colour dot next to the sender
  showFolderTotalCount: boolean; // Show total message count next to folders/tags (alongside unread)
  // Own folders unsubscribed on the server (JMAP isSubscribed) leave the
  // sidebar. Off by default: folders made through JMAP before #951 are
  // unsubscribed and would disappear. (#1398)
  hideUnsubscribedFolders: boolean;
  // Mail folders of shared (group/delegated) JMAP accounts in the sidebar.
  // Turning it off hides every shared account's folders; their calendars,
  // contacts and files stay. (#1228)
  showSharedMailAccounts: boolean;
  // Each shared account's mail as one row that is its inbox, its folders
  // below it and its empty Drafts, Scheduled, Junk and Trash left out (#1342).
  compactSharedMailboxes: boolean;
  // Shared accounts whose mail folders are hidden one by one, keyed by
  // AccountEntry.id -> JMAP accountIds, since those ids are per server.
  hiddenSharedMailAccounts: Record<string, string[]>;
  // The shared accounts' order in the sidebar, keyed by AccountEntry.id ->
  // JMAP accountIds in display order. Accounts not listed follow, by name.
  sharedMailAccountOrder: Record<string, string[]>;
  // Shared accounts left out of the unified mailbox one by one, keyed like
  // hiddenSharedMailAccounts (#962).
  unifiedExcludedSharedAccounts: Record<string, string[]>;

  // Folders
  folderIcons: Record<string, string>; // mailboxId -> icon name
  folderCountModes: Record<string, FolderCountMode>; // mailboxId -> counter override (#982)
  savedSearches: Record<string, SavedSearch[]>; // AccountEntry.id -> saved searches
  // Pairs of contacts the user marked "Not a duplicate" (#2654), per login.
  dismissedContactDuplicates: DismissedDuplicatesByLogin;
  // Favourite folders at the top of the folder list, keyed by AccountEntry.id
  // -> the folders' sidebar ids in display order (#1965).
  favoriteFolders: Record<string, string[]>;
  // Own names for favourites, per login and folder id ("Info" for "Inbox · info@…").
  favoriteFolderNames: Record<string, Record<string, string>>;

  // Keywords (labels/tags)
  emailKeywords: KeywordDefinition[];
  nestedTags: boolean; // Treat "/" in a tag id as a parent/child separator
  /**
   * Written by a build that records a tag edit in explicitSettings (#1612).
   * A stored tag list without it predates that, and counts as chosen.
   */
  emailKeywordsChoiceTracked: boolean;
  /**
   * What became of the tags of the list above (stores/own-tags.ts), by lowercase
   * id: true for one that an account keeps now; the login's id for one made for
   * an account that keeps none, so it is only here and never moves into another
   * one. It goes wherever the list goes.
   */
  emailKeywordsMoved: Record<string, true | string>;

  // Attachment Reminder
  attachmentReminderEnabled: boolean;
  attachmentReminderKeywords: string[];

  // Ask for confirmation when sending a message with an empty subject
  emptySubjectWarningEnabled: boolean;

  // Ask for confirmation when sending a message with unfilled placeholders
  placeholderWarningEnabled: boolean;

  // "@" in the message body offers the recipients and inserts a first name
  recipientMentionsEnabled: boolean;
  // Where an "@" puts a picked contact who isn't a recipient yet; 'off'
  // offers the recipients only
  mentionAddsRecipientTo: MentionAddsRecipientTo;
  // Sending from a shared mailbox's address also suggests the people that
  // mailbox has written to (read from its Sent folder at sign-in)
  sharedSentRecipientSuggestions: boolean;
  // People written to who are in no address book yet are kept in a
  // "Collected Addresses" book on the server, so compose suggests them.
  // Off until the user turns it on: it keeps who they write to.
  collectRecipientAddresses: boolean;

  // Hide inline images (images referenced by cid in the HTML body) from the
  // attachment list shown above the message body.
  hideInlineImageAttachments: boolean;

  // Fold the quoted original of a message behind ••• even when a reply or a
  // signature follows it; off, only a quote at the end starts folded.
  alwaysCollapseQuotes: boolean;

  // Lite only: the user's choice to show Stalwart's spam score and AI verdict;
  // null follows config.json (off unless it says otherwise). Kept on this device.
  stalwartSpamHeaders: boolean | null;

  // Read a message with the rest of its conversation around it. Off, the
  // reader shows the opened message alone and the list unfolds a conversation
  // into its messages.
  showConversationInReader: boolean;

  // Render image attachments as thumbnail cards (preview the actual image
  // contents inside the chip) instead of generic file icons.
  attachmentImagePreviewsEnabled: boolean;

  // The buttons an attachment tile above the message shows. Off, an action
  // stays in the desktop app's right-click menu; a click on the tile still
  // opens or downloads the file.
  attachmentActions: AttachmentAction[];

  // Sidebar Apps
  sidebarApps: SidebarApp[];
  keepAppsLoaded: boolean;

  // Onboarding
  onboardingCompleted: boolean; // Welcome banner dismissed
  tourCompleted: boolean; // Interactive tour completed
  showOnboardingOnNewDevices: boolean; // When true, onboarding shows again on each new device

  // Downloads
  emailDownloadTemplate: string;
  attachmentDownloadTemplate: string;
  bundleDownloadTemplate: string;
  filenameSpaceReplacement: 'keep' | 'underscore' | 'dash';
  filenameLowercase: boolean;
  filenameStripDiacritics: boolean;
  filenameCollapseSeparators: boolean;
  postExportAction: 'keep' | 'archive' | 'trash';

  // Advanced
  debugMode: boolean;
  debugCategories: Record<DebugCategory, boolean>;
  settingsSyncDisabled: boolean;
  /**
   * Keys the user changed themselves (#1248). An admin policy default
   * (`policy.defaults`) only fills in settings that are not listed here, so a
   * choice the user made survives the operator setting or changing a default.
   * Synced with the rest of the settings.
   */
  explicitSettings: string[];

  // Actions
  /**
   * Changes one preference. Plugins may stop the change (onBeforeSettingChange)
   * and are told about it afterwards (onSettingChange). Pass `internal: true`
   * for writes the app makes on its own; those skip the plugin hooks.
   */
  updateSetting: <K extends keyof SettingsState>(
    key: K,
    value: SettingsState[K],
    /** `own`: the user's own value, also while a theme's layout is over it. */
    opts?: { internal?: boolean; own?: boolean }
  ) => void;
  resetToDefaults: () => void;
  /**
   * Forgets the user's own value for each of `keys`: the setting loses its
   * "chosen by the user" mark and takes the admin default (policy.defaults)
   * again, or the built-in one when the admin set none.
   */
  resetSettings: (keys: readonly string[]) => void;
  /**
   * Applies the admin policy (#1248): `policy.defaults` to every setting the
   * user has not chosen, and a locked restriction's value to its setting
   * whatever the user chose. Runs when the policy loads and after every
   * import, reset and server load. With the `previous` policy, values it
   * imposed and the current one no longer does go back to the default.
   */
  applyAdminPolicy: (previous?: SettingsPolicy) => void;
  /** `forSync` builds the snapshot pushed to the server; it is not a user export. */
  exportSettings: (opts?: { forSync?: boolean; subscriptionOwner?: string }) => string;
  importSettings: (json: string, opts?: { serverAccountId?: string; keepCrossAccountViews?: boolean; subscriptionOwner?: string }) => boolean;

  // Folder icons
  setFolderIcon: (mailboxId: string, icon: string) => void;

  // Shared-calendar color overrides
  setSharedCalendarColor: (key: string, color: string) => void;
  removeSharedCalendarColor: (key: string) => void;

  // Trusted senders
  addTrustedSender: (email: string) => void;
  removeTrustedSender: (email: string) => void;
  isSenderTrusted: (email: string) => boolean;

  // Keywords
  /** Only this browser's list; the tags on screen change through stores/own-tags.ts. */
  setEmailKeywords: (keywords: KeywordDefinition[], moved?: Record<string, true | string>) => void;

  // Sidebar Apps
  addSidebarApp: (app: SidebarApp) => void;
  updateSidebarApp: (id: string, updates: Partial<Omit<SidebarApp, 'id'>>) => void;
  removeSidebarApp: (id: string) => void;
  reorderSidebarApps: (apps: SidebarApp[]) => void;

  // Settings sync
  enableSync: (username: string, serverUrl: string) => void;
  flushSync: () => Promise<void>;
  disableSync: () => void;
  settleWithoutServerLoad: (accountId: string, outcome: 'none' | 'failed') => void;
  loadFromServer: (username: string, serverUrl: string) => Promise<boolean>;
  /**
   * Take settings the account's metadata holds newer (stores/settings-metadata-sync):
   * `values` by name, already checked with acceptMetadataSettingValue, and
   * the names put back to their default. They count as chosen or not as they
   * do there, keep the stamps they have there, and go up to /api/settings.
   */
  applyMetadataSettings: (values: Record<string, unknown>, resets: string[], stamps: Record<string, number>) => void;
  /**
   * Called on a full sign-out: drops the settings and templates this browser
   * mirrored from an account's server copy, so the next person to sign in
   * does not start from them (#1185). Device-only settings are kept.
   */
  forgetSyncedSettings: () => void;
}

/**
 * German words for an attachment, added to the built-in list (#1672). The
 * list is matched as text inside the message, so a word that is also part
 * of other words stays out: "anlage" (Geldanlage, Solaranlage) and
 * "anhänge" (Anhänger).
 */
export const GERMAN_ATTACHMENT_KEYWORDS_1672 = ['beigefügt', 'beiliegend', 'angefügt', 'in der anlage', 'als anlage'];

export const DEFAULT_SETTINGS = {
  // Appearance
  fontSize: 'medium' as FontSize,
  density: 'regular' as Density,
  interfaceLayout: 'default' as InterfaceLayout,
  mvInboxType: 'unread-first' as MvInboxType,
  mvUnreadSectionSize: UNREAD_SECTION_SIZE,
  mvUnreadSectionCollapsed: false,
  mvEverythingElseCollapsed: false,
  // Settings > Accessibility (lib/accessibility-settings.ts)
  ...ACCESSIBILITY_DEFAULTS,
  messageListOrder: [] as SortLevel[],
  messageListOrderScope: 'inbox' as MessageListOrderScope,

  // Language & Region
  dateFormat: 'smart' as DateFormat,
  dateLocale: 'auto' as DateLocale,
  timeFormat: '24h' as TimeFormat,
  firstDayOfWeek: 1 as FirstDayOfWeek, // Monday
  timeZone: 'auto' as TimeZoneSetting,

  // Email Behavior
  markAsReadDelay: 0, // Instant
  markReadOnReply: true,
  deleteAction: 'trash' as DeleteAction,
  emptyFolderAction: 'default' as EmptyFolderAction,
  permanentlyDeleteJunk: false,
  confirmBulkDelete: false,
  messageDoubleClick: 'reading-pane' as MessageDoubleClick,
  returnToListAfterAction: true,
  clearSearchOnFolderChange: false,
  searchDefaultScope: 'all' as SearchDefaultScope,
  showPreview: true,
  showVerificationCodes: true,
  showAttachmentChips: true,
  showTagChips: true,
  groupListByDate: false,
  mailLayout: 'split' as MailLayout,
  listColumns: false,
  tableColumns: DEFAULT_TABLE_COLUMNS as TableColumn[],
  emailsPerPage: 50,
  externalContentPolicy: 'ask' as ExternalContentPolicy,
  messageSpacing: 'auto' as MessageSpacing,
  plainTextFont: 'sans' as PlainTextFont,
  printTheme: 'standard',
  mailAttachmentAction: 'preview' as MailAttachmentAction,
  attachmentPreviewIn: 'window' as AttachmentPreviewIn,
  emailAlwaysLightMode: false,
  archiveMode: 'single' as ArchiveMode,
  hoverActions: ['delete', 'star', 'markRead', 'archive'] as HoverEntry[],
  hoverActionsMode: 'inline' as HoverActionsMode,
  hoverActionsCorner: 'top-right' as HoverActionsCorner,
  swipeRightAction: 'archive' as SwipeAction,
  swipeLeftAction: 'delete' as SwipeAction,

  // Composer
  sendConfirmation: false,
  quickReplyEnabled: true,
  replyUnderMessage: true,
  defaultReplyMode: 'reply' as ReplyMode,
  autoSelectReplyIdentity: false,
  replyIdentityMatch: 'domain' as ReplyIdentityMatch,
  plainTextMode: false,
  proofreading: false,
  proofreadingPlugins: {} as Record<string, boolean>,
  proofreadingNoticeSeen: {} as Record<string, boolean>,
  writingLanguage: 'auto',
  rtlEditingSupport: false,
  subAddressDelimiter: DEFAULT_SUB_ADDRESS_DELIMITER,
  // Undo send is on out of the box, as in other mail apps (v13).
  sendDelaySeconds: 5 as SendDelaySeconds,
  signaturePosition: 'below_quote' as SignaturePosition,
  replyQuoteDisplay: 'collapsed' as ReplyQuoteDisplay,
  // On, as before the toggles existed: saved settings and server copies
  // from older builds lack these keys and fall back to this default.
  signatureNewMailEnabled: true,
  signatureReplyForwardEnabled: true,
  signatureSeparatorEnabled: true,
  signatureDetails: EMPTY_SIGNATURE_DETAILS,
  requestReadReceiptDefault: false,
  requestDsnDefault: false,
  requireTlsDefault: false,
  archiveAfterReply: false,
  readReceiptResponse: 'ask' as ReadReceiptResponse,

  // Privacy & Security
  sessionTimeout: 0, // Never
  trustedSenders: [] as string[],
  trustedSendersAddressBook: true,

  // Calendar
  showTimeInMonthView: false,
  calendarTintedEvents: false,
  calendarMonthTimedEvents: 'bar' as MonthTimedEventStyle,
  showWeekNumbers: false,
  calendarFreeScroll: true,
  calendarHoverPreview: 'delay-500ms' as CalendarHoverPreview,
  mapsProvider: 'google' as MapsProvider,
  defaultEventLength: DEFAULT_EVENT_LENGTH as EventLength,
  calendarLimitHours: true,
  calendarDayStartHour: 8,
  calendarDayEndHour: 20,
  calendarHideNonWorkingDays: false,
  calendarNarrowWeekAllDays: false,
  calendarWorkingDays: [1, 2, 3, 4, 5] as number[],
  vacationBlockCalendar: true,
  vacationCalendarBlocks: {} as Record<string, { start: string; end: string }>,
  hiddenCompanyCalendars: [] as string[],

  // Calendar Tasks
  // On: tasks show where the server has calendars (pim-8). Both Stalwarts
  // keep tasks as CalendarEvent objects of @type Task, with no capability
  // of their own to check.
  enableCalendarTasks: true,
  showTasksOnCalendar: true,
  showTasksApp: false,
  taskSortOrder: 'default' as TaskSortOrder,

  // Contact Birthday Calendar
  showBirthdayCalendar: false,
  birthdayAddressBooks: {} as LoginChoices,
  hideUnsubscribedCalendars: false,
  birthdayCalendarColor: '#eab308',

  sharedCollectionDefaults: {} as Record<string, string>,
  sharedCalendarColors: {} as Record<string, string>,
  calendarVisibility: {} as LoginChoices,

  // Contacts Display
  groupContactsByLetter: true,
  sortContactsByLastName: false,
  showContactsDirectory: true,

  // Files
  filesSettings: DEFAULT_FILES_SETTINGS,

  // Email Notifications
  emailNotificationsEnabled: true,
  emailNotificationSound: true,
  notificationSoundChoice: 'involved' as NotificationSoundChoice,
  pushNotifyInboxOnly: false,
  notificationMutes: EMPTY_NOTIFICATION_MUTES,
  pushRelayUrl: '',

  // Protocol Handlers
  protocolOpenMode: 'new-tab' as ProtocolOpenMode,

  startApp: 'mail' as StartApp,

  // Calendar Notifications
  calendarNotificationsEnabled: true,
  calendarNotificationSound: true,
  calendarInvitationParsingEnabled: true,

  // Layout
  toolbarPosition: 'top' as ToolbarPosition,
  showToolbarLabels: true,
  hideAccountSwitcher: false,
  sidebarAccountSwitcher: true,
  showRailAccountList: false,
  proInterface: false,
  cardLines: 0 as CardLines,
  desktopClicks: false,
  listHeader: false,
  listHeaderActions: false,
  quickFilter: false,
  topBar: false,
  statusBar: false,
  hideSingleTab: false,
  folderHeader: false,
  folderModes: null as FolderMode[] | null,
  railFolded: false,
  railSettingsWithApps: false,
  iconStyle: 'outline' as IconStyle,
  paneSizes: null as PaneSizes | null,
  emptyPane: false,
  attachmentsBelow: false,
  messageMenuIcons: false,
  selectionSummary: false,
  composeInWindow: false,
  composeFullArea: false,
  composerSendFooter: false,
  keySet: 'bulwark' as KeySet,
  themeLayerId: null as string | null,
  ownLayout: {} as OwnLayout,
  themeOverrides: {} as Record<string, ThemeLayout>,
  showAdvancedSettings: false,

  // Unified Mailbox
  enableUnifiedMailbox: false,
  includeGroupInUnified: true,
  unifiedCrossAccount: true,

  customUnifiedFolders: {},
  allMailFolderIds: {} as Record<string, string[]>,
  preferredIdentityIds: {} as Record<string, string>,
  signatureSources: {} as Record<string, Record<string, string>>,
  replyOnlyIdentities: {} as Record<string, string[]>,

  enableCrossUnreadView: false,
  enableCrossStarredView: false,
  enableCrossAllView: false,

  // Email Display
  disableThreading: false,

  senderFavicons: true,
  showAvatarsInJunk: false,
  faviconUnreadBadge: true,
  unreadBadgeAllAccounts: true,

  // Sidebar
  colorfulSidebarIcons: true,
  tintListRowsByTag: false,
  tintListRowsByAccount: false,
  showAccountDot: true,
  showFolderTotalCount: false,
  hideUnsubscribedFolders: false,
  showSharedMailAccounts: true,
  compactSharedMailboxes: false,
  hiddenSharedMailAccounts: {} as Record<string, string[]>,
  sharedMailAccountOrder: {} as Record<string, string[]>,
  savedSearches: {} as Record<string, SavedSearch[]>,
  dismissedContactDuplicates: {} as DismissedDuplicatesByLogin,
  unifiedExcludedSharedAccounts: {} as Record<string, string[]>,

  // Folders
  folderIcons: {} as Record<string, string>,
  folderCountModes: {} as Record<string, FolderCountMode>,
  favoriteFolders: {} as Record<string, string[]>,
  favoriteFolderNames: {} as Record<string, Record<string, string>>,

  // Keywords
  // The admin's defaults.emailKeywords replaces these for users who haven't
  // chosen their tags (#1612).
  emailKeywords: USING_MOCK_SERVER ? DEV_KEYWORDS : DEFAULT_KEYWORDS,
  nestedTags: USING_MOCK_SERVER,
  emailKeywordsChoiceTracked: true,
  emailKeywordsMoved: {} as Record<string, true | string>,

  // Attachment Reminder
  attachmentReminderEnabled: true,
  attachmentReminderKeywords: [
    // English
    'attached', 'attachment', 'attachments', 'see attached', 'find attached', 'please find attached',
    // German
    'angehängt', 'anhang', 'anbei', 'im anhang', ...GERMAN_ATTACHMENT_KEYWORDS_1672,
    // French
    'ci-joint', 'pièce jointe',
    // Spanish
    'adjunto', 'adjunta', 'en adjunto',
    // Italian
    'allegato', 'in allegato',
    // Dutch
    'bijgevoegd', 'bijlage',
    // Portuguese
    'em anexo', 'anexo',
    // Polish
    'w załączniku',
    // Russian
    'во вложении',
    // Japanese
    '添付',
    // Chinese
    '附件',
    // Korean
    '첨부',
    // Latvian
    'pielikumā',
  ] as string[],

  emptySubjectWarningEnabled: true,
  placeholderWarningEnabled: true,
  recipientMentionsEnabled: true,
  mentionAddsRecipientTo: 'to' as MentionAddsRecipientTo,
  sharedSentRecipientSuggestions: false,
  collectRecipientAddresses: false,

  hideInlineImageAttachments: true,
  alwaysCollapseQuotes: false,
  stalwartSpamHeaders: null as boolean | null,
  showConversationInReader: true,
  attachmentImagePreviewsEnabled: true,
  attachmentActions: ['download', 'saveToFiles', 'rename', 'copyAsFile'] as AttachmentAction[],

  // Sidebar Apps
  sidebarApps: [] as SidebarApp[],
  keepAppsLoaded: false,

  // Onboarding
  onboardingCompleted: false,
  tourCompleted: false,
  showOnboardingOnNewDevices: false,

  // Downloads
  emailDownloadTemplate: '{date} ({from}-{to}) {subject}',
  attachmentDownloadTemplate: '{filename}',
  bundleDownloadTemplate: 'emails-{count}',
  filenameSpaceReplacement: 'keep' as 'keep' | 'underscore' | 'dash',
  filenameLowercase: false,
  filenameStripDiacritics: false,
  filenameCollapseSeparators: true,
  postExportAction: 'keep' as 'keep' | 'archive' | 'trash',

  // Advanced
  debugMode: false,
  debugCategories: {
    jmap: true,
    calendar: true,
    tasks: true,
    auth: true,
    filters: true,
    email: true,
    push: true,
  } as Record<DebugCategory, boolean>,
  settingsSyncDisabled: false,
  explicitSettings: [] as string[],
};

export type SetSettings = (partial: Partial<SettingsState> | ((state: SettingsState) => Partial<SettingsState>)) => void;
export type GetSettings = () => SettingsState;

/** What the store gives the action groups it is built from. */
export interface SettingsActionDeps {
  /** Sets what the admin policy changes; true when anything changed. */
  applyAdminPolicyPatch: () => boolean;
  /** Puts the visual settings onto <html> again. */
  applyVisualSettings: () => void;
}

export const builtInDefault = (key: string) => (DEFAULT_SETTINGS as Record<string, unknown>)[key];
