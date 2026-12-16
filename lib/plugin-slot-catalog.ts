// Every place a plugin can put UI, in one table. The docs and the tests are
// generated from it, the same way as the hook catalogue (plugin-hook-catalog.ts).
//
// Two kinds of surface:
// - `frame`: the plugin renders its own React component into a sandboxed
//   iframe (`exports.slots[name]`). For panels, sections and pages.
// - `action`: the plugin declares buttons or menu entries as data
//   (`api.ui.setActions(surface, [...])`) and the host draws them in its own
//   style; a click reaches the plugin as `onAction`. For surfaces that repeat
//   per row or item, where an iframe each would be far too heavy, and for
//   menus that must look like the rest of the app.
// - `data`: the plugin hands the host plain data to draw, such as labels on
//   calendar days (`api.ui.setDayLabels`).
// Badges on list rows are data too (the onEmailListItemRender hook).

import type { Permission } from './plugin-types';
import { APP_SIDE_PANEL_CONTEXT_FIELDS } from './plugin-sandbox/assistant/f.types';

export type SlotArea =
  | 'app' | 'mail-list' | 'reader' | 'composer' | 'navigation'
  | 'calendar' | 'contacts' | 'tasks' | 'files' | 'settings' | 'admin' | 'dialog';

export interface SlotSpec {
  area: SlotArea;
  kind: 'frame' | 'action' | 'data';
  /** Any one of these lets a plugin use the slot. */
  permissions: readonly Permission[];
  /** Props (frame) or click context (action) and the permission each needs; null = none. */
  props: Record<string, Permission | null> | '*';
  /**
   * Props that are objects whose fields need their own permission: prop →
   * field → permission (null = none). Fields not named are dropped.
   */
  fields?: Record<string, Record<string, Permission | null>>;
  /** Sits in a row of buttons and sizes to its content. */
  inline?: boolean;
  /**
   * A frame slot that also takes buttons as data (api.ui.setActions), drawn
   * by the host in the same place; the click's context is the slot's props.
   */
  actions?: true;
  /** Where it appears. */
  where: string;
}

const S = (
  area: SlotArea,
  kind: SlotSpec['kind'],
  permissions: readonly Permission[],
  props: SlotSpec['props'],
  where: string,
  inline = false,
): SlotSpec => ({ area, kind, permissions, props, where, ...(inline ? { inline } : {}) });

export const SLOT_CATALOG = {
  // ─── App ───────────────────────────────────────────────────
  'app-top-banner': S('app', 'frame', ['ui:app-top-banner'], { username: 'account:read', serverUrl: 'account:read', impersonated: 'account:read', canReturn: 'auth:impersonation-return' }, 'a banner across the top of every page; `impersonated` is true when an admin opened the mailbox through an impersonation handoff, `canReturn` when api.user.returnToOwnAccount() can take them back to the account they started from'),
  'plugin-dialog': S('dialog', 'frame', ['ui:observe'], '*', 'inside a dialog the plugin opened with api.ui.openDialog (with `anchor: \'trigger\'` a popover beside what the user clicked, with `anchor: \'frame\'` one beside the frame that opened it, with a rect one below that spot of the frame)'),
  'plugin-notice': S('dialog', 'frame', ['ui:notices'], '*', 'a notice the plugin showed with api.ui.showNotice, in the toasts\' stack at the bottom end corner (across the bottom on phones), under a line with the plugin\'s name and a close button; no backdrop, never takes the focus; the props are the call\'s `extraProps` and `noticeId`; it may open a dialog (api.ui.openDialog), which stands above it'),
  'command-palette': S('app', 'action', ['ui:commands'], { view: null, composerId: null, emailId: 'email:read', accountId: 'email:read', selection: 'email:read' }, 'entries in the command palette (Ctrl+K); the click\'s context says what the user had open when the palette opened: `view` ("mail" | "calendar" | "contacts" | "files" | "tasks" | "settings" | "plugin-page" | "other"), `composerId` of the composer that had the focus, and with email:read the open message\'s `emailId`, its `accountId` when it isn\'t the user\'s own, and the text selected in it as `selection` ({ text })'),
  'app-side-panel': { ...S('app', 'frame', ['ui:side-panel'], { view: null, context: null, focusRequest: null }, 'a side panel next to Calendar, Contacts, Files and Settings (desktop and tablet; phones and Settings below 1024 px have none: the toggle there asks the plugin for a dialog through onAction, surface `app-side-panel`, actionId `open`, context { view, context }); `view` names the view ("calendar" | "contacts" | "files" | "settings"); `context` is what it shows: { event } (calendar:read), { contact, selectedCount } (contacts:read), { files, fileCount, folder } (files:read), { page: { id, label } }; `focusRequest` counts up when the panel opens on request'), fields: { context: APP_SIDE_PANEL_CONTEXT_FIELDS } },

  // ─── Navigation ────────────────────────────────────────────
  'navigation-rail-bottom': S('navigation', 'frame', ['ui:navigation-rail'], {}, 'the bottom of the navigation rail'),
  'sidebar-widget': S('navigation', 'frame', ['ui:sidebar-widget'], {}, 'a widget at the bottom of the mail sidebar'),
  'sidebar-section': S('navigation', 'frame', ['ui:sidebar-widget'], { mailboxId: null }, 'a collapsible section in the mail sidebar, below the folders'),
  'side-panel': S('navigation', 'frame', ['ui:sidebar-widget'], { focusRequest: null }, 'a panel beside the mail (list and reader) and beside a plugin\'s pages (`app-page`, which narrow by its width), opened from its button in the rail at the right edge (Mountain View\'s side panel; in the default layout a rail of its own, desktop only); the button\'s title and icon from api.ui.setSidePanel, else the plugin\'s name, no button with its `rail: false` (then opened by api.ui.openPanel / togglePanel only); the open panel is remembered in this browser; `slots[\'side-panel\'].fill = true` makes the frame as tall as the panel; `focusRequest` counts up when the plugin opened it with api.ui.openPanel(\'side-panel\')'),
  'sidebar-rows': S('navigation', 'data', ['ui:sidebar-widget'], { place: null }, 'a plugin\'s sidebar section given as data (api.ui.setSidebarSection): the host draws its header like Folders and Tags with up to 3 icon buttons beside the fold toggle, and up to 50 rows like the folder rows (icon in a tone, label, a short detail or a count at the end), or the section\'s `empty` line; folded like the folders, remembered per plugin; drawn from the last page load\'s rows at once and replaced when the plugin gives its own; where the mail sidebar is (the drawer on phones, rows 44 px high on touch), not while it is folded to icons; a click reaches the plugin as onAction with the row\'s or button\'s id as actionId and `place` ("row" | "header"); a plugin that gives this has no sidebar-section frame drawn'),
  'sidebar-section-actions': S('navigation', 'frame', ['ui:sidebar-widget'], {}, 'compact controls beside a collapsible plugin sidebar-section heading', true),
  'top-bar-actions': S('navigation', 'action', ['ui:toolbar'], {}, 'buttons in the top bar, next to search, in the room it leaves; those that don\'t fit are in the bar\'s ⋮ (in Mountain View a ⋮ after them), on phones in the header\'s ⋮', true),
  'app-page': S('navigation', 'frame', ['ui:app-page'], { pageId: null, path: null }, 'a full page of its own, with an entry in the navigation rail (api.ui.setPages); api.ui.openPage moves the tab there'),

  // ─── Message list ──────────────────────────────────────────
  'message-list-header': S('mail-list', 'frame', ['ui:message-list'], { mailboxId: null, mailboxRole: null }, 'above the message list'),
  'message-list-empty': S('mail-list', 'frame', ['ui:message-list'], { mailboxId: null, mailboxRole: null, searching: null }, 'in an empty message list, below the "no messages" text'),
  'message-row-actions': S('mail-list', 'action', ['ui:message-list'], { emailId: 'email:read', accountId: 'email:read' }, 'hover buttons on a message row (the first two; none in a row narrower than 20rem), and all of them in its right-click menu (the row menu on phones); the click\'s `accountId` names the message\'s account when it is not the user\'s own (a team or shared mailbox)', true),
  'message-bulk-actions': S('mail-list', 'action', ['ui:message-list'], { emailIds: 'email:read' }, 'buttons in the toolbar shown while messages are selected, in the room its own buttons leave; those that don\'t fit are at the end of its ⋮ menu', true),
  'context-menu-email': S('mail-list', 'frame', ['ui:context-menu'], {}, 'the right-click menu of a message'),
  'toolbar-actions': S('mail-list', 'frame', ['ui:toolbar'], {}, 'the message toolbar; deprecated, reader-actions replaces it: at most 15rem wide, and hidden where the toolbar has no room for it', true),
  'keyword-badges': S('mail-list', 'data', ['ui:message-list'], {}, 'badges on message-list rows whose message has a keyword, declared once with api.ui.setKeywordBadges (keyword, label or icon, tone, title) and drawn next to the subject like the onEmailListItemRender badges, without a call into the plugin per row; tones, not colours; up to 3 badges per row together with the hook\'s; kept for the next page load and drawn from its first render; in every list layout, phones included'),
  'search-results': S('mail-list', 'data', ['email:read'], { query: 'email:read' }, 'entries a plugin returns from onProvideSearchResults, in a block above a search\'s message list; a click opens the message an entry names, any other reaches the plugin as onAction with the entry\'s key as actionId'),

  // ─── Reader ────────────────────────────────────────────────
  'reader-header': S('reader', 'frame', ['ui:email-banner'], { email: 'email:read' }, 'at the top of the open message, above the subject'),
  'reader-below-subject': S('reader', 'frame', ['ui:email-banner'], { email: 'email:read' }, 'right under the subject and sender of the open message'),
  'email-banner': S('reader', 'frame', ['ui:email-banner'], { email: 'email:read', deviceType: null }, 'a banner above the message body; `deviceType` ("mobile" | "tablet" | "desktop") says whether the reader has a side panel (not on phones)'),
  'reader-above-quote': S('reader', 'frame', ['ui:email-banner'], { email: 'email:read' }, 'between the new text of a message and the quoted text below it'),
  'reader-notices': S('reader', 'data', ['ui:email-banner'], { emailId: 'email:read', accountId: 'email:read', noticeId: null }, 'notices the host draws like its own reader notices (an icon in a tone, a title, a few lines of text, up to three actions, a close button), from the onReaderNotices hook or api.ui.setReaderNotices; under the sender check and the phishing mark and above the attachments, warnings and dangers first, then the rest in the plugins\' order; in the single reader and in every unfolded message of a conversation, phones included, where the actions wrap under the text; a click reaches the plugin as onAction with the notice\'s `noticeId` and the message\'s `emailId` (and `accountId` when it isn\'t the user\'s own), a close button with actionId "dismiss"'),
  'email-footer': S('reader', 'frame', ['ui:email-footer'], { emailId: 'email:read' }, 'below the message body'),
  'thread-summary': S('reader', 'frame', ['ui:email-banner'], { threadId: 'email:read', emailIds: 'email:read', deviceType: null }, 'above the messages of an open conversation (the phone conversation view and Mountain View; the default desktop layout opens one message at a time and has no conversation view)'),
  'reader-actions': S('reader', 'action', ['ui:toolbar'], { emailId: 'email:read', accountId: 'email:read' }, 'buttons in the open message\'s toolbar, giving way before its own buttons; those that don\'t fit are at the end of its More menu (all of them in the More panel on phones); `accountId` as on message-row-actions', true),
  'email-detail-sidebar': S('reader', 'frame', ['ui:email-details'], { email: 'email:read', selection: 'email:read', listSelection: 'email:read', focusRequest: null }, 'a side panel next to the open message; `selection` is the text selected in the message as the user changes it ({ text }); `listSelection` names the messages ticked in the list when two or more are ({ emails: [{ id, accountId }], total }, at most 50, else null); `focusRequest` counts up when the plugin opened the panel with api.ui.openPanel'),
  'email-details-section': S('reader', 'frame', ['ui:email-details'], { email: 'email:read', category: null }, 'a section in the message details'),
  'email-details-rows': S('reader', 'data', ['ui:email-details'], {}, 'label and value rows in the message details, from the onEmailDetailRows hook, drawn like the panel\'s own rows (a value in a tone, in the monospace face, or as a link the user\'s link checks open); a group with a `category` goes under that block ("recipients_routing", "authentication_security", "identifiers_threading", "message_properties", "mailing_list"), one without at the bottom under its `title`; at most 3 groups of 20 rows per plugin; in the single reader\'s details and in every message of a phone conversation (its ⋮ menu, Show details), where the label stands over the value'),
  'attachment-actions': S('reader', 'frame', ['email:read'], { attachment: null }, 'buttons on each attachment', true),
  'reader-selection-menu': S('reader', 'action', ['ui:context-menu', 'ui:toolbar'], { emailId: 'email:read', selection: 'email:read' }, 'entries in the right-click menu on selected text in a message (without plugin entries the browser\'s own menu stays); the click\'s selection is { text }'),
  'attachment-menu': S('reader', 'action', ['email:read'], { emailId: 'email:read', accountId: 'email:read', blobId: 'email:read', name: 'email:read', type: 'email:read', size: 'email:read' }, 'entries in each attachment\'s menu (for example "Save to Nextcloud"); the click\'s `accountId` names the message\'s account when it is not the user\'s own (a team or shared mailbox), as on message-row-actions'),

  // ─── Composer ──────────────────────────────────────────────
  'composer-toolbar': S('composer', 'frame', ['ui:composer-toolbar'], { insertText: 'compose:open', getSelectedText: 'email:send', composerId: null }, 'the composer\'s plugin row under its tools row, for controls that need their own UI (a button belongs in composer-toolbar-actions)', true),
  'composer-above-body': S('composer', 'frame', ['ui:composer-toolbar', 'ui:composer-sidebar'], { draft: 'email:send', selection: 'compose:read', insertText: 'compose:open', getSelectedText: 'email:send', composerId: null }, 'between the subject and the message text'),
  'composer-below-body': S('composer', 'frame', ['ui:composer-toolbar', 'ui:composer-sidebar'], { draft: 'email:send', selection: 'compose:read', insertText: 'compose:open', getSelectedText: 'email:send', composerId: null }, 'below the message text, above the attachments'),
  'composer-sidebar': S('composer', 'frame', ['ui:composer-sidebar'], { draft: 'email:send', selection: 'compose:read', composerId: null, focusRequest: null }, 'a panel left of the composer; `selection` is the selected text of the message as the user changes it ({ text, empty }); `focusRequest` counts up when the plugin opened the panel with api.ui.openPanel'),
  'composer-sidebar-right': S('composer', 'frame', ['ui:composer-sidebar'], { draft: 'email:send', selection: 'compose:read', composerId: null, focusRequest: null }, 'a panel right of the composer, with the same props as composer-sidebar'),
  'composer-attachment-source': S('composer', 'frame', ['ui:composer-toolbar', 'ui:composer-sidebar'], { onAttach: null, insertText: 'compose:open', composerId: null }, 'the composer\'s plugin row, next to composer-toolbar, as a source of files (older plugins; an entry in the Attach menu, composer-attach-menu, with api.composer.attach looks like the app\'s own)', true),
  'composer-send-menu': S('composer', 'action', ['ui:composer-toolbar'], { draft: 'email:send', composerId: null }, 'entries in the menu next to Send'),
  'composer-attach-menu': S('composer', 'action', ['ui:composer-toolbar'], { composerId: null }, 'entries in the Attach menu (for example "From Nextcloud"); the click\'s composerId lets api.composer.attach add files'),
  'composer-options-menu': S('composer', 'action', ['ui:composer-toolbar'], { composerId: null }, 'entries in the composer\'s Options menu'),
  'composer-toolbar-actions': S('composer', 'action', ['ui:composer-toolbar'], { composerId: null }, 'buttons in the composer\'s tools row under the fields, after Attach, Templates and Options, in the room they leave; those that don\'t fit are at the end of the Options menu; an action\'s shortcut works while the composer has focus', true),
  'composer-header-actions': S('composer', 'action', ['ui:composer-toolbar'], { composerId: null }, 'icon buttons in the composer\'s top bar, before its own window buttons, in every form of the composer (docked under a message, full, a window of its own, a Pro tab, quick compose); those that don\'t fit the bar are at the end of the composer\'s Options menu; the click\'s composerId lets api.composer.* work on the draft (Bulwark 1.21 and later)', true),
  'composer-format-actions': S('composer', 'action', ['ui:composer-toolbar'], { composerId: null }, 'icon buttons in the composer\'s formatting toolbar, after its own buttons and drawn like them, the first to go behind its More where the row is short; while the toolbar is folded away (the composer opens with it folded) they sit next to the Formatting button, and those that don\'t fit are at the end of the Options menu; a click keeps the text\'s selection, and its composerId lets api.composer.replaceSelection insert at the caret; not shown in plain-text mode', true),
  'composer-selection-menu': S('composer', 'action', ['ui:composer-toolbar'], { composerId: null, selection: 'compose:read' }, 'entries in the right-click menu on selected text in the message (without plugin entries the browser\'s own menu stays); the click\'s selection is { text }'),

  // ─── Calendar ──────────────────────────────────────────────
  'calendar-event-actions': { ...S('calendar', 'frame', ['ui:calendar-action'], { eventData: 'calendar:read', setVirtualLocation: null }, 'buttons in the event form, under the meeting link field; as a frame, or as buttons the host draws from api.ui.setActions(\'calendar-event-actions\', [...]) (outlined, icon and label, wrapping onto more lines, 44 px high on touch) whose click reaches onAction with `eventData` (with calendar:read) and may answer { virtualLocation } (an http or https link, at most 2000 characters) to fill the meeting link field, or { location } (text, at most 500 characters) to fill the location; the button is busy until the answer, at most 30 s', true), actions: true },
  'calendar-event-detail': S('calendar', 'frame', ['ui:calendar-action'], { event: 'calendar:read' }, 'a section in an event\'s details'),
  'calendar-event-form': S('calendar', 'frame', ['ui:calendar-action'], { event: 'calendar:read' }, 'a section in the form for a new or edited event'),
  'calendar-day-header': S('calendar', 'data', ['ui:calendar-action'], { date: null }, 'a short label under a day\'s name in the day, week and month views; a dot in the phone month view (api.ui.setDayLabels)'),
  'mini-calendar-marks': S('calendar', 'data', ['ui:calendar-action'], { date: null }, 'dots on days in the small month calendar (api.ui.setDayLabels)'),

  // ─── Contacts ──────────────────────────────────────────────
  'contact-cryptokeys': S('contacts', 'frame', ['ui:contact-cryptokeys'], { cryptoKeys: 'contacts:read' }, 'the encryption keys section of a contact'),
  'contact-detail-section': S('contacts', 'frame', ['ui:contacts'], { contact: 'contacts:read' }, 'a section in a contact\'s details'),
  'contact-list-actions': S('contacts', 'action', ['ui:contacts'], { contactIds: 'contacts:read' }, 'rows in the contacts selection pane', true),

  // ─── Tasks ─────────────────────────────────────────────────
  'task-detail-section': S('tasks', 'frame', ['ui:tasks'], { task: 'tasks:read' }, 'a section in a task\'s details'),
  'task-list-actions': S('tasks', 'action', ['ui:tasks'], { taskIds: 'tasks:read' }, 'buttons in the task list toolbar, in the room the filters leave; those that don\'t fit are in the calendar toolbar\'s ⋮, or behind a ⋮ after them on phones', true),
  'calendar-task-view': S('tasks', 'frame', ['ui:tasks'], { filter: null, calendarIds: 'tasks:read' }, 'the calendar\'s task view (Calendar › Tasks) below its toolbar, in place of Bulwark\'s task list; the toolbar (filter, new task, task-list-actions) stays; one plugin at a time, the first offering it; `filter` is the toolbar\'s filter ("all" | "pending" | "completed" | "overdue"), `calendarIds` the calendars ticked in the sidebar; `slots[\'calendar-task-view\'].fill = true` makes the frame as tall as the area below the toolbar, so the plugin scrolls inside it; api.ui.openCalendar({ view: \'tasks\' }) opens the view'),

  // ─── Files ─────────────────────────────────────────────────
  'file-actions': S('files', 'action', ['ui:files'], { files: 'files:read' }, 'entries in a file\'s menu and the selection toolbar'),
  'file-preview-section': S('files', 'frame', ['ui:files'], { file: 'files:read' }, 'a section in the file preview'),
  'file-search-results': S('files', 'data', ['files:read'], { query: 'files:read', folder: 'files:read' }, 'entries a plugin returns from onProvideFileSearchResults, in a block above the open folder\'s list while the Files search bar has text; a click opens the file node an entry names when the drive on screen reads it, any other reaches the plugin as onAction with the entry\'s key as actionId'),

  // ─── Settings and admin ────────────────────────────────────
  'settings-section': S('settings', 'frame', ['ui:settings-section'], {}, 'a section on the plugin\'s own page in Settings (above its settings-page, when it has one: one entry per plugin)'),
  'settings-page': S('settings', 'frame', ['ui:settings-section'], {}, 'a page of its own in Settings, listed under the plugin\'s name'),
  'admin-plugin-page': S('admin', 'frame', ['ui:admin-page', 'admin:config'], {}, 'the plugin\'s page in the admin dashboard'),
} as const satisfies Record<string, SlotSpec>;

export type CatalogSlotName = keyof typeof SLOT_CATALOG;

export function slotSpec(name: string): SlotSpec | null {
  return Object.prototype.hasOwnProperty.call(SLOT_CATALOG, name)
    ? SLOT_CATALOG[name as CatalogSlotName]
    : null;
}
