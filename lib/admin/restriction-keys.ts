/**
 * Every setting an admin can lock, hide or limit (SettingRestriction in
 * lib/admin/types.ts), with where the admin panel offers it. The User policy
 * page lists the ones with page `policy`; each Organisation page lists its
 * own next to the settings they belong to. New user-facing options add their
 * key here instead of a lock flag of their own.
 */

import type { AdminPageId } from './admin-nav';
import { MAPS_PROVIDERS } from '@/lib/event-links';

export interface RestrictionKeyDef {
  key: string;
  label: string;
  /**
   * The message the admin panel shows for `label` (a test checks that they
   * match): the users' own name for the setting where their settings have
   * one, otherwise admin.restrictions.*.
   */
  labelKey: string;
  /** One sentence for the admin: what locking or hiding it does for users. */
  description?: string;
  /** The message for `description` (admin.restrictions.*), and the names it takes as values. */
  descriptionKey?: string;
  descriptionValues?: Record<string, string>;
  /** An id; CATEGORY_LABEL_KEYS names the message it is shown with. */
  category: string;
  type: 'boolean' | 'number' | 'enum';
  allowedValues?: string[];
  /** The admin page that lists it. */
  page: AdminPageId;
  /**
   * Which of locked, hidden, allowed values and a minimum make sense for
   * it. A lock always comes with the value users get (`restriction.value`);
   * `min` keeps users at or above a number (`restriction.min`).
   */
  modes?: ReadonlyArray<'locked' | 'hidden' | 'allowedValues' | 'min'>;
  /** The build's default for the setting (stores/settings-state.ts), for the User policy page. */
  defaultValue?: boolean | number | string;
}

export const RESTRICTION_KEYS: readonly RestrictionKeyDef[] = [
  // Text size, motion, contrast and the other reading aids are left out on
  // purpose: an admin can preset them (policy defaults) but not lock or hide
  // them, see UNLOCKABLE_SETTING_KEYS in lib/accessibility-settings.ts. The
  // presets live in lib/admin/policy-settings.ts.
  { key: 'density', label: 'Density', labelKey: 'settings.appearance.list_density.label', category: 'Appearance', type: 'enum', allowedValues: ['extra-compact', 'compact', 'regular', 'regular-no-avatars', 'comfortable'], page: 'policy', defaultValue: 'regular' },
  { key: 'interfaceLayout', label: 'Interface layout', labelKey: 'settings.appearance.interface_layout.label', category: 'Appearance', type: 'enum', allowedValues: ['default', 'mountain-view'], page: 'policy', defaultValue: 'default' },
  { key: 'proInterface', label: 'Tabs', labelKey: 'settings.appearance.interface_layout.tabs', category: 'Appearance', type: 'boolean', page: 'policy', defaultValue: false },
  {
    key: 'singleKeyShortcuts',
    label: 'Single-key shortcuts',
    labelKey: 'settings.accessibility.single_key_shortcuts.label',
    description: 'Lock: users keep the shortcuts as set here. Turning them off helps people who use speech input, where a dictated letter can delete or archive mail.',
    descriptionKey: 'admin.restrictions.single_key_shortcuts_description',
    category: 'Accessibility',
    type: 'boolean',
    page: 'policy',
    modes: ['locked'],
    defaultValue: true,
  },
  {
    key: 'toastDuration',
    label: 'Notification duration',
    labelKey: 'settings.accessibility.toast_duration.label',
    description: 'A minimum for how long messages such as "Moved to Archive" with their Undo button stay. Users can make them stay longer, not shorter.',
    descriptionKey: 'admin.restrictions.toast_duration_description',
    category: 'Accessibility',
    type: 'number',
    page: 'policy',
    modes: ['min'],
    defaultValue: 5,
  },
  {
    key: 'sendConfirmation',
    label: 'Confirm before sending',
    labelKey: 'settings.accessibility.confirm_send.label',
    description: 'Lock: users are asked before a message goes out, or not, as set here. Hide removes the option from their settings.',
    descriptionKey: 'admin.restrictions.send_confirmation_description',
    category: 'Accessibility',
    type: 'boolean',
    page: 'policy',
    defaultValue: false,
  },
  { key: 'markAsReadDelay', label: 'Mark as read', labelKey: 'settings.email_behavior.mark_read.label', category: 'Email', type: 'number', page: 'policy', defaultValue: 0 },
  { key: 'messageDoubleClick', label: 'Double-click a message', labelKey: 'settings.email_behavior.message_double_click.label', description: 'Open in reading pane, or open in a new window where the app can open messages in their own window (installed app). The desktop app keeps its own setting.', descriptionKey: 'admin.restrictions.message_double_click_description', category: 'Email', type: 'enum', allowedValues: ['reading-pane', 'new-window'], page: 'policy', defaultValue: 'reading-pane' },
  { key: 'desktopClicks', label: 'Select messages like a desktop mail program', labelKey: 'settings.email_behavior.desktop_clicks.label', category: 'Email', type: 'boolean', page: 'policy', defaultValue: false },
  { key: 'attachmentPreviewIn', label: 'Open previews', labelKey: 'settings.email_behavior.attachment_preview_in.label', category: 'Email', type: 'enum', allowedValues: ['window', 'mail-area'], page: 'policy', defaultValue: 'window' },
  { key: 'deleteAction', label: 'Delete action', labelKey: 'settings.email_behavior.delete_action.label', category: 'Email', type: 'enum', allowedValues: ['trash', 'trash-and-read', 'permanent'], page: 'policy', defaultValue: 'trash' },
  { key: 'emptyFolderAction', label: 'When emptying a folder', labelKey: 'settings.email_behavior.empty_folder_action.label', category: 'Email', type: 'enum', allowedValues: ['default', 'trash', 'permanent'], page: 'policy', defaultValue: 'default' },
  { key: 'showPreview', label: 'Show preview text', labelKey: 'settings.email_behavior.show_preview.label', category: 'Email', type: 'boolean', page: 'policy', defaultValue: true },
  { key: 'showAttachmentChips', label: 'Show attachments in the list', labelKey: 'settings.email_behavior.show_attachment_chips.label', category: 'Email', type: 'boolean', page: 'policy', defaultValue: true },
  { key: 'showTagChips', label: 'Show tags in the list', labelKey: 'settings.email_behavior.show_tag_chips.label', category: 'Email', type: 'boolean', page: 'policy', defaultValue: true },
  { key: 'groupListByDate', label: 'Group headings', labelKey: 'settings.email_behavior.group_by_date.label', category: 'Email', type: 'boolean', page: 'policy', defaultValue: false },
  { key: 'mailLayout', label: 'Mail layout', labelKey: 'settings.email_behavior.mail_layout.label', category: 'Email', type: 'enum', allowedValues: ['split', 'focus', 'horizontal', 'wide'], page: 'policy', defaultValue: 'split' },
  { key: 'emailsPerPage', label: 'Emails per page', labelKey: 'settings.email_behavior.emails_per_page.label', category: 'Email', type: 'number', page: 'policy', defaultValue: 50 },
  { key: 'externalContentPolicy', label: 'External content', labelKey: 'settings.email_behavior.external_content.label', category: 'Email', type: 'enum', allowedValues: ['allow', 'block', 'ask'], page: 'policy', defaultValue: 'ask' },
  {
    key: 'trustedSendersAddressBook',
    label: 'Keep trusted senders in an address book',
    labelKey: 'admin.restrictions.trusted_senders_address_book',
    description: 'On: the senders whose pictures users always load are kept in a "Trusted Senders" address book on the mail server, the same on every device. Off: each device keeps its own list. Servers without address books always keep the list on the device.',
    descriptionKey: 'admin.restrictions.trusted_senders_address_book_description',
    descriptionValues: { book: 'Trusted Senders' },
    category: 'Email',
    type: 'boolean',
    page: 'policy',
    defaultValue: true,
  },
  {
    key: 'searchDefaultScope',
    label: 'Search in',
    labelKey: 'settings.email_behavior.search_default_scope.label',
    description: 'Where a new search looks: in all folders, or only in the folder that is open. Users can still pick another folder in the search filters.',
    descriptionKey: 'admin.restrictions.search_default_scope_description',
    category: 'Email',
    type: 'enum',
    allowedValues: ['all', 'folder'],
    page: 'policy',
    defaultValue: 'all',
  },
  { key: 'replyUnderMessage', label: 'Replies under the message', labelKey: 'settings.email_behavior.reply_under_message.label', category: 'Composer', type: 'boolean', page: 'policy', defaultValue: true },
  { key: 'defaultReplyMode', label: 'Default reply mode', labelKey: 'admin.restrictions.default_reply_mode', category: 'Composer', type: 'enum', allowedValues: ['reply', 'replyAll'], page: 'policy', defaultValue: 'reply' },
  { key: 'autoSelectReplyIdentity', label: 'Reply from the address it was sent to', labelKey: 'compose_words.reply_from_received.label', category: 'Composer', type: 'boolean', page: 'policy', defaultValue: false },
  { key: 'replyIdentityMatch', label: 'Received address matching', labelKey: 'settings.email_behavior.reply_identity_match.label', category: 'Composer', type: 'enum', allowedValues: ['exact', 'domain'], page: 'policy', defaultValue: 'domain' },
  { key: 'plainTextMode', label: 'Plain text only', labelKey: 'settings.email_behavior.plain_text_mode.label', category: 'Composer', type: 'boolean', page: 'policy', defaultValue: false },
  {
    key: 'collectRecipientAddresses',
    label: 'Collect addresses written to',
    labelKey: 'admin.restrictions.collect_recipient_addresses',
    description: 'On: people users write to who are in none of their address books are kept in a "Collected Addresses" address book on the mail server and suggested when composing. Off: nothing new is collected; what the book holds stays.',
    descriptionKey: 'admin.restrictions.collect_recipient_addresses_description',
    descriptionValues: { book: 'Collected Addresses' },
    category: 'Composer',
    type: 'boolean',
    page: 'policy',
    defaultValue: false,
  },
  // Set on Organisation > Proofreading, with per-plugin keys `proofreading.<pluginId>` (lib/proofreading/gate.ts).
  { key: 'proofreading', label: 'Proofreading', labelKey: 'proofreading.settings.title', description: 'Locked off, no proofreading plugin gets any text; locked on, it checks in every composer.', descriptionKey: 'admin.restrictions.proofreading_description', category: 'Composer', type: 'boolean', page: 'org-proofreading' },
  { key: 'writingLanguage', label: 'Writing language', labelKey: 'proofreading.settings.writing_language', category: 'Composer', type: 'enum', page: 'org-proofreading' },
  { key: 'emailNotificationsEnabled', label: 'Email notifications', labelKey: 'settings.notifications.email.enabled', category: 'Notifications', type: 'boolean', page: 'policy', defaultValue: true },
  { key: 'calendarNotificationsEnabled', label: 'Calendar notifications', labelKey: 'settings.notifications.calendar.title', category: 'Notifications', type: 'boolean', page: 'policy', defaultValue: true },
  { key: 'pushNotifyInboxOnly', label: 'Inbox-only push notifications', labelKey: 'admin.restrictions.push_notify_inbox_only', category: 'Notifications', type: 'boolean', page: 'policy', defaultValue: false },
  {
    key: 'showContactsDirectory',
    label: 'Directory in Contacts',
    labelKey: 'admin.restrictions.show_contacts_directory',
    description: 'Off hides the Directory entry that lists the accounts and groups on the mail server. Recipient suggestions, sharing and free/busy still use the directory.',
    descriptionKey: 'admin.restrictions.show_contacts_directory_description',
    category: 'Contacts',
    type: 'boolean',
    page: 'policy',
    defaultValue: true,
  },
  {
    key: 'mapsProvider',
    label: 'Maps for event addresses',
    labelKey: 'admin.restrictions.maps_provider',
    description: 'The map service that opens when users tap the address of a calendar event. The service gets the address. With no third-party traffic on, addresses are plain text and users see no choice.',
    descriptionKey: 'admin.restrictions.maps_provider_description',
    category: 'Calendar',
    type: 'enum',
    allowedValues: [...MAPS_PROVIDERS],
    page: 'policy',
    defaultValue: 'google',
  },
  { key: 'debugMode', label: 'Debug mode', labelKey: 'settings.advanced.debug_mode.label', category: 'Advanced', type: 'boolean', page: 'policy', defaultValue: false },
  {
    key: 'signature',
    label: 'Signatures',
    labelKey: 'settings.email_behavior.signatures_link.label',
    description: "Lock: users can't change signatures, and the organisation signature replaces their own. Hide: users get no signature editor at all.",
    descriptionKey: 'admin.restrictions.signature_description',
    category: 'Composer',
    type: 'boolean',
    page: 'org-signatures',
    modes: ['locked', 'hidden'],
  },
  {
    key: 'personalTemplates',
    label: 'Personal templates',
    labelKey: 'admin.restrictions.personal_templates',
    description: "Hide: users get only the organisation and team templates and can't save templates of their own. The ones they have are kept, not deleted.",
    descriptionKey: 'admin.restrictions.personal_templates_description',
    category: 'Composer',
    type: 'boolean',
    page: 'org-templates',
    modes: ['hidden'],
  },
  {
    key: 'teamTemplates',
    label: 'Team templates',
    labelKey: 'admin.restrictions.team_templates',
    description: 'Lock: members of a group mailbox can use its templates but not add, change or delete them.',
    descriptionKey: 'admin.restrictions.team_templates_description',
    category: 'Composer',
    type: 'boolean',
    page: 'org-templates',
    modes: ['locked'],
  },
  {
    key: 'sharedTags',
    label: 'Shared tags',
    labelKey: 'shared_tags.title',
    description: "Lock: users can tag mail with the shared tags of their group mailboxes but can't add, rename or delete them. Unlock it in a group scope for the people who look after the tags.",
    descriptionKey: 'admin.restrictions.shared_tags_description',
    category: 'Sharing',
    type: 'boolean',
    page: 'org-sharing',
    modes: ['locked'],
  },
  { key: 'delegation', label: 'Delegates', labelKey: 'delegates.title', description: 'Hide removes Settings > Sharing > Delegates, so users can no longer give someone access to mail, calendars and contacts in one step.', descriptionKey: 'admin.restrictions.delegation_description', category: 'Sharing', type: 'boolean', page: 'org-sharing', modes: ['hidden'] },
  { key: 'sharingRights', label: 'Rights users can give', labelKey: 'admin.restrictions.sharing_rights', description: 'Untick "write" and every share dialog in Bulwark (folders, calendars, address books, files, Delegates) offers read access only.', descriptionKey: 'admin.restrictions.sharing_rights_description', descriptionValues: { value: 'write' }, category: 'Sharing', type: 'enum', allowedValues: ['read', 'write'], page: 'org-sharing', modes: ['allowedValues'] },
  { key: 'deletedItemsRecovery', label: 'Recover deleted items', labelKey: 'recover_deleted.title', description: 'Hide removes Settings > Recover deleted items and its link in Trash, so users can no longer restore mail they deleted for good.', descriptionKey: 'admin.restrictions.deleted_items_recovery_description', category: 'Sharing', type: 'boolean', page: 'org-sharing', modes: ['hidden'] },
  {
    key: 'vacationBlockCalendar',
    label: 'Out-of-office blocks the calendar',
    labelKey: 'admin.restrictions.vacation_block_calendar',
    description: 'Lock: an out-of-office reply with dates puts a busy event in the user\'s calendar, or never does, as set here. Users see the choice as set by the organisation.',
    descriptionKey: 'admin.restrictions.vacation_block_calendar_description',
    category: 'Calendar',
    type: 'boolean',
    page: 'org-calendars',
    modes: ['locked'],
    defaultValue: true,
  },
];

/** The message each `category` is shown with: the users' own settings tab where it is one. */
export const CATEGORY_LABEL_KEYS: Readonly<Record<string, string>> = {
  Appearance: 'settings.tabs.appearance',
  Accessibility: 'settings.tabs.accessibility',
  Email: 'admin.restrictions.category_email',
  Composer: 'admin.restrictions.category_composer',
  Notifications: 'settings.tabs.notifications',
  Contacts: 'settings.tabs.contacts',
  Calendar: 'settings.tabs.calendar',
  Advanced: 'admin.restrictions.category_advanced',
  Sharing: 'delegates.tab',
};

export function restrictionKeysForPage(page: AdminPageId): RestrictionKeyDef[] {
  return RESTRICTION_KEYS.filter((def) => def.page === page);
}
