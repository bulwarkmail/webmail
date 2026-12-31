// The plugin hooks: one bus per hook, by domain (plugin-hook-bus.ts has the
// bus itself), and removing a plugin's handlers from all of them.

import type { CalendarEventFormView } from './plugin-types';
import { DEFAULT_TIMEOUT_MS, HookBus } from './plugin-hook-bus';
import { rowBadgeHandlersChanged } from './plugin-sandbox/row-badges';
import { senderHandlersChanged } from './plugin-sandbox/sender-resolve';
import { avatarHandlersChanged } from './plugin-sandbox/avatar-resolve';
import { linkChecksChanged } from './link-check-changes';
import { bumpSurfaceSignal } from './plugin-sandbox/surface-signals';
import { sinceUploadReport } from './upload-progress';
import type { FileLink, FileService } from './compose/file-links';

/** The open message renders again with the render hooks there now (use-plugin-rendered-body). */
function renderHandlersChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('plugin:rerender-email'));
}

// ─── Hook budgets ─────────────────────────────────────────────

// onBeforeBlobUpload handlers may ask the user and then push the attachment
// to an external store before handing back a link (see
// ExternalAttachmentResult): a real upload of a file too big to mail, which
// takes minutes on a slow line. Two minutes cut off large offloads and
// counted them toward auto-disable. A handler that reports its progress
// (upfiles.progress) has this long from its last report.
const BLOB_UPLOAD_TIMEOUT_MS = 15 * 60_000;

// A plugin that takes the send over may wait on a passphrase prompt first.
// When this budget runs out the host keeps the draft, but the plugin may
// still finish the send, so it has to be long enough for a slow user.
const COMPOSE_SEND_TIMEOUT_MS = 10 * 60_000;

// ─── Attachment Offload Result ───────────────────────────────

/**
 * Structured value an `onBeforeBlobUpload` handler may return instead of a
 * file id. It asks the composer to drop the staged binary attachment and
 * append replacement content to the message body, so a plugin can offload the
 * file somewhere else (an external file drop, object storage, a share link)
 * and leave a link behind.
 *
 * Returning a string keeps the stock behaviour: it is treated as the id of the
 * (possibly rewritten) file to upload.
 */
export interface ExternalAttachmentResult {
  externalAttachment: true;
  /**
   * Inserted into the body when the composer is in rich-text mode. Sanitized
   * by the composer before it goes anywhere near the document - a handler
   * cannot inject script into the message being written.
   */
  html: string;
  /** Appended to the body when the composer is in plain-text mode. */
  text: string;
  /**
   * The file as a link, for the block of files at the end of the message
   * (as api.composer.addFileLinks). `html` and `text` are not used then.
   */
  links?: FileLink[];
  /** The file service they lead to; its bar and colours go on the block. */
  service?: FileService;
  /**
   * Id of the staged file to discard, when the handler re-saved it through
   * `upfiles.save` (which stores the new copy under a fresh id and deletes the
   * old one). Defaults to the id the hook was called with. Without this the
   * re-saved copy would be stranded in IndexedDB, since it is never uploaded.
   */
  fileId?: string;
}

/**
 * Second argument of `onBeforeBlobUpload`: the file, and what it was added
 * with, so a handler can ask once for all of them. Only for plugins that may
 * read attachments (hook-payload.ts).
 */
export interface BlobUploadContext {
  name: string;
  type: string;
  size: number;
  /**
   * Set when the mail server won't take the file: 'file' for one over its
   * limit per file, 'total' for one that no longer fits in the message. The
   * composer refuses it unless a handler puts it somewhere else.
   */
  tooLarge: 'file' | 'total' | null;
  /** The limit `tooLarge` is about, in bytes; 0 otherwise. */
  limit: number;
  /**
   * The signed-in account the message is written from, as in onAccountSwitch
   * and the `id` in user.getAccounts. Not always the active one: a composer
   * stays open when another account becomes active. null when none is known.
   */
  accountId: string | null;
  /** All files added in the same go, this one included, in order. */
  batch: { id: string; files: { name: string; size: number; tooLarge: 'file' | 'total' | null }[] };
}

export function isExternalAttachmentResult(value: unknown): value is ExternalAttachmentResult {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<ExternalAttachmentResult>;
  return candidate.externalAttachment === true
    && typeof candidate.html === 'string'
    && typeof candidate.text === 'string'
    && (candidate.fileId === undefined || typeof candidate.fileId === 'string');
}

/**
 * A send check's `{ subject }` where the message offers it; cleaned, and
 * kept to plugins with compose:write, in plugin-sandbox/hook-payload.ts.
 */
function subjectAnswer(result: unknown, email: { canReplaceSubject?: boolean } | undefined): { subject: string } | undefined {
  if (email?.canReplaceSubject !== true || typeof result !== 'object' || result === null) return undefined;
  const { subject } = result as { subject?: unknown };
  return typeof subject === 'string' ? { subject } : undefined;
}

// ─── All Hook Buses ──────────────────────────────────────────

// §7.1 Email Hooks
export const emailHooks = {
  onEmailOpen: new HookBus(),
  onEmailClose: new HookBus(),
  // Asked for each message the reader shows, with { email }; answers with
  // the plugin's notices for it, drawn by the host (plugin-sandbox/reader-notices.ts).
  onReaderNotices: new HookBus(undefined, { onChange: () => bumpSurfaceSignal('reader-notices') }),
  // Asked with { email } when a message's details open; answers with groups
  // of label and value rows the panel draws (plugin-sandbox/detail-rows.ts).
  onEmailDetailRows: new HookBus(undefined, { onChange: () => bumpSurfaceSignal('detail-rows') }),
  onEmailContentRender: new HookBus(),
  onThreadExpand: new HookBus(),
  onBeforeCompose: new HookBus(),
  onComposerOpen: new HookBus(),
  onComposerClose: new HookBus(),
  // Fails closed with the long send budget: a guard that asks the user and
  // gets no answer must not let the mail go out behind its dialog. Where the
  // message offers it (canReplaceSubject), a handler's `{ subject }` replaces
  // its subject for this send (#2107).
  onBeforeEmailSend: new HookBus(COMPOSE_SEND_TIMEOUT_MS, { failClosed: true, answer: subjectAnswer }),
  onAfterEmailSend: new HookBus(),
  onBeforeDraftAutoSave: new HookBus(undefined, { silentVeto: true }),
  onPrepareDraftSave: new HookBus(undefined, { failClosed: true, silentVeto: true }),
  onDraftAutoSave: new HookBus(),
  onBeforeEditDraft: new HookBus(),
  onBeforeEmailDelete: new HookBus(),
  onAfterEmailDelete: new HookBus(),
  onBeforeEmailMove: new HookBus(),
  onAfterEmailMove: new HookBus(),
  onBeforeEmailArchive: new HookBus(),
  // Fired after one or more emails are archived to the Archive mailbox
  onEmailArchive: new HookBus(),
  // Fired after one or more emails are moved out of the Archive mailbox
  onEmailUnarchive: new HookBus(),
  onBeforeEmailReadStateChange: new HookBus(),
  onEmailReadStateChange: new HookBus(),
  onBeforeEmailStarToggle: new HookBus(),
  onEmailStarToggle: new HookBus(),
  onBeforeEmailSpamToggle: new HookBus(),
  onEmailSpamToggle: new HookBus(),
  onBeforeEmailKeywordChange: new HookBus(),
  onEmailKeywordChange: new HookBus(),
  onMailboxChange: new HookBus(),
  onMailboxesRefresh: new HookBus(),
  onBeforeMailboxCreate: new HookBus(),
  onMailboxCreate: new HookBus(),
  onBeforeMailboxRename: new HookBus(),
  onMailboxRename: new HookBus(),
  onBeforeMailboxDelete: new HookBus(),
  onMailboxDelete: new HookBus(),
  onBeforeMailboxEmpty: new HookBus(),
  onMailboxEmpty: new HookBus(),
  onSearch: new HookBus(),
  onSearchResults: new HookBus(),
  onEmailSelectionChange: new HookBus(),
  onNewEmailReceived: new HookBus(),
  onPushConnectionChange: new HookBus(),
  onSyncStateChange: new HookBus(),
  onQuotaChange: new HookBus(),
  // Intercept hook - fired when a mailto: link is clicked.
  // Return false to prevent the browser from opening the system mail client.
  onMailtoIntercept: new HookBus(undefined, { silentVeto: true }),
  // Observer, one plugin at a time (emitTo): the composer opened from a link
  // with x-<plugin id>-<name> parameters for that plugin (lib/plugin-link-params.ts).
  onComposeFromLink: new HookBus(),
  // Transform hook - fires after onBeforeEmailSend has not cancelled,
  // immediately before the message is handed to the JMAP submission. Handlers
  // receive an OutgoingEmail and return a modified copy (or undefined to pass
  // through). Use to inject signatures, scrub tracking pixels from forwarded
  // bodies, encrypt content, or rewrite links.
  onTransformOutgoingEmail: new HookBus(),
  // Intercept hooks fired when the user clicks Reply / Reply-All / Forward.
  // Handler receives a ReplyContext; return false to cancel.
  onBeforeReply: new HookBus(),
  onBeforeReplyAll: new HookBus(),
  onBeforeForward: new HookBus(),
  // Transform hook - lets plugins replace the quote header block ("On X,
  // Y wrote:" / "---------- Forwarded message ----------") used when opening
  // a reply or forward. Initial value: QuoteHeader (host default), second
  // argument: QuoteHeaderContext. Handlers return a QuoteHeader (or
  // undefined to pass through). Fires once per composer open.
  onBuildQuoteHeader: new HookBus(),
  // Intercept hook fired before a file is added to the composer as an
  // attachment. Handler receives AttachmentInfo (size/type/name only - the
  // raw file is not exposed). Return false to refuse the upload.
  onBeforeAttachmentUpload: new HookBus(),
  // Fired after onBeforeAttachmentUpload, with the staged file's id, which a
  // handler may modify or replace, and a BlobUploadContext. Also for a file
  // too large to mail: the last chance to put it somewhere else.
  onBeforeBlobUpload: new HookBus(BLOB_UPLOAD_TIMEOUT_MS, { sinceSign: sinceUploadReport }),
  // Observer fired after an attachment has been uploaded and its blobId is
  // available. Handler receives AttachmentInfo with `blobId` populated.
  onAfterAttachmentUpload: new HookBus(),
  // Observer fired when the user downloads an attachment from a message.
  onAttachmentDownload: new HookBus(),
  // Transform hook - lets plugins replace the preview URL or supply a custom
  // renderer for an attachment. Initial value: AttachmentPreview, second
  // argument: AttachmentInfo.
  onAttachmentPreview: new HookBus(),
  // Lets plugins contribute results from elsewhere to a search, drawn above
  // its message list (lib/plugin-search-results.ts). Each handler is asked
  // on its own with an empty ExternalSearchResult[] and { query, filters },
  // so a click can go back to the plugin that gave the entry.
  onProvideSearchResults: new HookBus(),
  // Observer fired (debounced) when the composer draft body, subject, or
  // recipients change. Handler receives a DraftView snapshot. Use for AI
  // assistants, grammar checkers, etc.
  onDraftChange: new HookBus(),
  // Intercept hook - fires at the very TOP of the composer send path, before
  // the host builds and submits the message. Handler receives a ComposeSend
  // request (draft fields, recipients, identityId, attachments, and the user's
  // sign/encrypt intent) and may TAKE OVER sending entirely: build a raw MIME
  // message, sign/encrypt it, and submit it via `api.jmap.sendRaw`. Returning
  // false signals "I handled the send": the host SKIPS its default submission,
  // deletes the draft and closes the composer. Returning { abort: true } means
  // "nothing was sent" (signing failed, a passphrase prompt was cancelled): the
  // host keeps the composer and the draft as they are. A handler that throws
  // or times out counts as an abort, never as permission to send unsigned.
  // Returning anything else (incl. undefined) lets the host send normally.
  // This is the send-takeover hook used by the S/MIME plugin to replace the
  // former native sign+encrypt+sendRaw pipeline. Fired with `takeOver`.
  onComposeSend: new HookBus(COMPOSE_SEND_TIMEOUT_MS),
  // Transform hook - receive Email[] or ScheduledEmail[] just after there are fetched to 
  // lets plugin edit emails before they are shown in row. Used to populate preview 
  // field for encryption plugins.
  onEmailsFetched: new HookBus(),
  // Transform hook - lets plugins edit the recipient chips in composer fields.
  // They can add, remove, or modify chips (e.g. rewrite addresses, add colors/icons).
  // Take Recipient[] as argument.
  onRecipientChipsChange: new HookBus(),
  // Transform hooks - lets plugins modify the email before host use it to populate fields. 
  onBeforeComposeOpenToForwardAsAttachment: new HookBus(),
  onBeforeComposeOpenToReply: new HookBus(),
  onBeforeComposeOpenToReplyAll: new HookBus(),
  onBeforeComposeOpenToForward: new HookBus(),
};

// §7.2 Calendar Hooks
export const calendarHooks = {
  onCalendarEventOpen: new HookBus(),
  onBeforeEventCreate: new HookBus(),
  onAfterEventCreate: new HookBus(),
  onBeforeEventUpdate: new HookBus(),
  onAfterEventUpdate: new HookBus(),
  onBeforeEventDelete: new HookBus(),
  onAfterEventDelete: new HookBus(),
  onCreatingEvent: new HookBus(),
  onFetchingEvents: new HookBus(),
  onBeforeFetchEvents: new HookBus(),
  onUpdatingEvent: new HookBus(),
  onBeforeEventRsvp: new HookBus(),
  onEventRsvp: new HookBus(),
  onBeforeEventsImport: new HookBus(),
  onEventsImport: new HookBus(),
  onCalendarDateChange: new HookBus(),
  onCalendarViewChange: new HookBus(),
  onCalendarChange: new HookBus(),
  onCalendarVisibilityToggle: new HookBus(),
  onICalSubscriptionChange: new HookBus(),
  // Intercept hook - fires before Bulwark shows a reminder (an event's or a
  // task's display alert), in every open tab. Return false to show it
  // yourself: no toast, no sound and no title alert for that reminder.
  // Fails open within the default budget, so a hung plugin delays a
  // reminder by seconds, never drops it.
  onBeforeCalendarAlert: new HookBus(DEFAULT_TIMEOUT_MS, { interceptTimeoutMs: DEFAULT_TIMEOUT_MS, silentVeto: true }),
  onCalendarAlert: new HookBus(),
  onCalendarAlertAcknowledge: new HookBus(),
  // Transform hook - fires when the event form is open and start/end change.
  // Initial value: ConflictWarning[], second argument: { event: CalendarEventFormView }.
  // Plugins return an extended array; the form renders each warning inline.
  onCheckEventConflicts: new HookBus(),
};

// §7.2b Calendar Form Hooks (UI integration)

/** What onCalendarEventFormSave handlers may set on the event being saved. */
export interface CalendarEventFormSavePatch {
  virtualLocation?: string;
}

export const calendarFormHooks = {
  onCalendarEventFormOpen: new HookBus(),
  /**
   * Fires while the event form is being saved. Handlers receive the patch
   * accumulated so far and the form view (including the event uid and
   * attendee emails), and may return a partial patch that the form merges
   * into the saved event, so a meeting plugin can refresh its link in the
   * same save that sends scheduling messages and attendees receive the
   * current URL. Returning undefined leaves the patch unchanged.
   */
  onCalendarEventFormSave: new HookBus<
    (
      patch: CalendarEventFormSavePatch,
      view: CalendarEventFormView,
    ) =>
      | Promise<CalendarEventFormSavePatch | undefined>
      | CalendarEventFormSavePatch
      | undefined
  >(),
};

// §7.3 Contact Hooks
export const contactHooks = {
  onContactOpen: new HookBus(),
  onBeforeContactCreate: new HookBus(),
  onAfterContactCreate: new HookBus(),
  onBeforeContactUpdate: new HookBus(),
  onAfterContactUpdate: new HookBus(),
  onBeforeContactDelete: new HookBus(),
  onAfterContactDelete: new HookBus(),
  onContactsImport: new HookBus(),
  onContactSelectionChange: new HookBus(),
  onContactGroupChange: new HookBus(),
  onContactGroupMemberChange: new HookBus(),
  onContactMove: new HookBus(),
  // Transform hook - lets plugins contribute extra recipient suggestions to
  // the composer's autocomplete. Initial value: RecipientSuggestion[],
  // second argument: { query: string }.
  onProvideRecipientSuggestions: new HookBus(),
};

// §7.4 File Hooks
export const fileHooks = {
  onFileNavigate: new HookBus(),
  onBeforeFileUpload: new HookBus(),
  onAfterFileUpload: new HookBus(),
  onFileDownload: new HookBus(),
  onFileUploadCancel: new HookBus(),
  onDirectoryCreate: new HookBus(),
  onBeforeFileDelete: new HookBus(),
  onAfterFileDelete: new HookBus(),
  // Intercept hook - fires before a file is renamed.
  // Receives { file: FileResourceView, newName: string }.
  // Return false to cancel the rename.
  onBeforeFileRename: new HookBus(),
  onFileRename: new HookBus(),
  onBeforeFileMove: new HookBus(),
  onFileMove: new HookBus(),
  onFileCopy: new HookBus(),
  onFileDuplicate: new HookBus(),
  onFileFavoriteToggle: new HookBus(),
  onFileSelectionChange: new HookBus(),
  onFileUndo: new HookBus(),
  // Lets plugins contribute results from elsewhere to what is typed in the
  // Files search bar, drawn above the folder's list
  // (lib/plugin-file-search-results.ts). Each handler is asked on its own
  // with an empty ExternalFileSearchResult[] and { query, folder }, so a
  // click can go back to the plugin that gave the entry.
  onProvideFileSearchResults: new HookBus(),
};

// §7.5 Auth Hooks
export const authHooks = {
  onLogin: new HookBus(),
  onBeforeLogout: new HookBus(),
  onAfterLogout: new HookBus(),
  onAccountSwitch: new HookBus(),
  onAccountAdd: new HookBus(),
  onAccountRemove: new HookBus(),
  // The mail accounts of the signed-in login changed: another login, or the
  // server named a team mailbox as one (lib/plugin-sandbox/mail-accounts-events.ts).
  onMailAccountsChange: new HookBus(),
  onTokenRefresh: new HookBus(),
  onAuthReady: new HookBus(),
  /**
   * Fired when a third-party OAuth provider redirects back to the generic
   * plugin OAuth callback page (`/[locale]/plugins/oauth/callback`). The
   * payload is `{ code, state, receivedAt }` exactly as the provider sent it.
   * Each plugin validates `state` against the verifier it stashed before
   * redirecting, so plugins that did not initiate a flow simply ignore the
   * event. See `components/providers/plugin-oauth-callback-listener.tsx`.
   */
  onOAuthCallback: new HookBus(),
};

// §7.6 Settings Hooks
export const settingsHooks = {
  onBeforeSettingChange: new HookBus(),
  onSettingChange: new HookBus(),
  onSettingsExport: new HookBus(),
  onSettingsImport: new HookBus(),
  onSettingsReset: new HookBus(),
  onSettingsSync: new HookBus(),
  onKeywordChange: new HookBus(),
  onTrustedSenderChange: new HookBus(),
};

// §7.7 Identity Hooks
export const identityHooks = {
  onIdentitiesLoaded: new HookBus(),
  onBeforeIdentityChange: new HookBus(),
  onIdentityCreate: new HookBus(),
  onIdentityUpdate: new HookBus(),
  onIdentityDelete: new HookBus(),
  onIdentitySelect: new HookBus(),
  onSignatureRender: new HookBus(),
  // Asked when a reply, reply-all, forward or quick reply picks its From:
  // a handler returns an identity id (lib/plugin-reply-identity.ts).
  onSelectReplyIdentity: new HookBus(),
};

// §7.8 Filter Hooks
export const filterHooks = {
  onFiltersLoaded: new HookBus(),
  onFilterRuleChange: new HookBus(),
  onBeforeFiltersSave: new HookBus(),
  // Observer fired after the host successfully uploads the account's active
  // Sieve script (visual-builder save or plugin-triggered regenerate).
  onFiltersSave: new HookBus(),
  onSieveScriptChange: new HookBus(),
  /**
   * Transform hook - runs on the full Sieve script text immediately before
   * the host uploads it as the account's active script.
   *
   *   handler(script: string, ctx: SieveScriptGenerateContext): string | undefined
   *
   * Return a modified script (e.g. append a plugin-managed categorizer
   * section) or undefined to pass through. Handlers MUST keep the script
   * valid — put extra `require` statements at the very top. Trigger a
   * regeneration from a plugin via `api.sieve.regenerate()`.
   */
  onSieveScriptGenerate: new HookBus(),
};

// §7.9 Task Hooks
export const taskHooks = {
  onTasksLoaded: new HookBus(),
  onBeforeTaskCreate: new HookBus(),
  onTaskCreate: new HookBus(),
  onBeforeTaskUpdate: new HookBus(),
  onTaskUpdate: new HookBus(),
  onBeforeTaskDelete: new HookBus(),
  onTaskDelete: new HookBus(),
  onTaskToggleComplete: new HookBus(),
  onTaskFilterChange: new HookBus(),
};

// §7.10 Template Hooks
export const templateHooks = {
  onTemplateCreate: new HookBus(),
  onTemplateUpdate: new HookBus(),
  onTemplateDelete: new HookBus(),
  onTemplateApply: new HookBus(),
  onTemplatesImport: new HookBus(),
  onTemplateRender: new HookBus(),
};

// §7.12 Vacation Hooks
export const vacationHooks = {
  onVacationLoaded: new HookBus(),
  onBeforeVacationUpdate: new HookBus(),
  onVacationUpdate: new HookBus(),
};

// §7.13 UI Hooks
export const uiHooks = {
  onViewChange: new HookBus(),
  onSidebarToggle: new HookBus(),
  onSidebarCollapse: new HookBus(),
  onDeviceTypeChange: new HookBus(),
  onColumnResize: new HookBus(),
  onMobileBack: new HookBus(),
  // Intercept hook - fires when the user opens an outside link anywhere in
  // the app (message bodies, the reader view, events, contacts,
  // notifications, unsubscribe links, other plugins' ui.openExternalUrl;
  // lib/plugin-hook-result.ts). Handler receives ExternalLinkContext; return
  // false to cancel the navigation or { href } to send it elsewhere.
  onBeforeExternalLink: new HookBus(undefined, { onChange: linkChecksChanged }),
  // Observer (debounced) fired when the user changes the active text
  // selection inside an app surface. Receives SelectionContext.
  onTextSelectionChange: new HookBus(),
};

// §7.14 Theme Hooks
export const themeHooks = {
  onThemeChange: new HookBus(),
  onCustomThemeChange: new HookBus(),
  onLocaleChange: new HookBus(),
  /**
   * Transform hook fired immediately before a theme's compiled CSS is
   * injected into the document.
   *
   *   handler(css: string, ctx: { themeId: string | null; variant: 'light' | 'dark' }): string | undefined
   *
   * Return a new CSS string to override what gets injected, or `undefined`
   * to pass through unchanged. Use this to inject extra `@font-face` rules,
   * patch a third-party theme's variables for accessibility, or implement
   * site-wide design-token overrides.
   */
  onThemeBeforeApply: new HookBus(),
};

// §7.15 Toast Hooks
export const toastHooks = {
  onToastShow: new HookBus(),
  onToastDismiss: new HookBus(),
  onNotificationClick: new HookBus(),
};

// §7.16 Drag & Drop Hooks
export const dragDropHooks = {
  onDragStart: new HookBus(),
  onDragEnd: new HookBus(),
  onEmailDrop: new HookBus(),
  onTagDrop: new HookBus(),
};

// §7.17 Keyboard Hooks
export const keyboardHooks = {
  onBeforeShortcut: new HookBus(undefined, { silentVeto: true }),
  onAfterShortcut: new HookBus(),
};

// §7.18 App Lifecycle Hooks
/** How long a plugin's onUninstall may take before its frames go anyway. */
export const UNINSTALL_HOOK_BUDGET_MS = 5000;
/** How long a plugin's onDisconnect may take before the credential goes anyway. */
export const DISCONNECT_HOOK_BUDGET_MS = 5000;

export const appLifecycleHooks = {
  onAppReady: new HookBus(),
  // Observer for one plugin only (emitTo): it is about to be uninstalled by
  // the user or removed by the administrator, while its frames still run.
  onUninstall: new HookBus<(info: { reason: 'user' | 'admin' }) => void>(UNINSTALL_HOOK_BUDGET_MS),
  // Observer for one plugin only (emitTo): the user disconnects one of its
  // accounts in Settings; it runs while the proxy and the credential still
  // work, then the host deletes the credential (connect-dialog.ts).
  onDisconnect: new HookBus<(info: { credentialId: string }) => void>(DISCONNECT_HOOK_BUDGET_MS),
  onVisibilityChange: new HookBus(),
  onBeforeUnload: new HookBus(),
  onAppError: new HookBus(),
  onInterval: new HookBus(),
  // Observer fired when the browser window receives focus / blur. Useful for
  // refresh-on-focus behaviour (re-poll, recheck staleness, pause timers).
  onWindowFocus: new HookBus(),
  onWindowBlur: new HookBus(),
  // Observer fired when network connectivity transitions. Mirrors the
  // navigator online / offline events.
  onOnline: new HookBus(),
  onOffline: new HookBus(),
};

// §7.19 Account Security Hooks
export const accountSecurityHooks = {
  onPasswordChange: new HookBus(),
  onTotpChange: new HookBus(),
  onAppPasswordChange: new HookBus(),
  onEncryptionChange: new HookBus(),
  onDisplayNameChange: new HookBus(),
};

// §7.20 Sidebar App Hooks
export const sidebarAppHooks = {
  onSidebarAppOpen: new HookBus(),
  onSidebarAppClose: new HookBus(),
};

// §7.21 Avatar Hooks
// Transform hook: handlers receive (currentUrl: string | null, context: { email: string; name?: string })
// and return a URL string to use as the avatar, or undefined/null to pass through to the next handler.
// The answers are kept per address (plugin-sandbox/avatar-resolve.ts), which
// asks again when handlers come or go.
export const avatarHooks = {
  onAvatarResolve: new HookBus(undefined, { nullPasses: true, errorsExpected: true, onChange: avatarResolversChanged }),
  // Transform hook (#633): handlers receive (current: { name, email } | null,
  // { email: EmailSummary }) and return the sender to show for the message
  // instead of its From, or undefined/null to pass through. Display only.
  onSenderResolve: new HookBus(undefined, { nullPasses: true, onChange: senderHandlersChanged }),
};

function avatarResolversChanged(): void {
  avatarHandlersChanged(avatarHooks.onAvatarResolve.pluginIds());
}

// §7.23 Router Hooks
// Observers fired by the app router. Handlers receive a RouteContext; on
// onNavigate the previous path is exposed via `from`.
export const routerHooks = {
  onNavigate: new HookBus(),
  onRouteEnter: new HookBus(),
  onRouteLeave: new HookBus(),
};

// §7.22 Render Hooks
export const renderHooks = {
  // Rows drawn before a plugin started ask again once its handler is there.
  onEmailListItemRender: new HookBus(undefined, { onChange: rowBadgeHandlersChanged }),
  // Transform hook - runs when an email is opened, BEFORE the viewer computes
  // the body it will render. Initial value: RenderableBody { html, text,
  // attachments, handledBy? }. Second argument: MessageContext { id,
  // bodyStructure, attachments, blobId, contentType, from }. A handler may
  // inspect the message (e.g. detect S/MIME), fetch the raw blob via
  // `api.jmap.fetchBlob`, decrypt/verify in-frame, and return a REPLACED body
  // with `handledBy` set plus optional `verification` status. Return undefined
  // (or the unchanged value) to pass through. The host still runs the returned
  // HTML through its sanitizer — plugin output is not trusted blindly. This is
  // the render-takeover hook used by the S/MIME plugin to replace the former
  // native detect/decrypt/verify path in the viewer.
  //
  // The host also enforces the user's external-content preference on the
  // returned HTML: images, media, backgrounds and CSS url() pointing at remote
  // hosts are neutralised (and the "external content blocked" banner shown)
  // whenever the setting says block/ask, exactly as for a non-encrypted body.
  // A handler cannot opt out of this — a decrypted newsletter must not leak a
  // read receipt the user asked to suppress (#797) — so plugins do NOT need to
  // reimplement the check themselves.
  //
  // A plugin that starts after the message opened (a privileged one, with many
  // plugins starting) would miss it, as the open message renders once: when a
  // handler comes or goes, the open message renders again.
  onRenderEmailBody: new HookBus(DEFAULT_TIMEOUT_MS, { onChange: renderHandlersChanged }),
};

// §7.24 Message-List Tab Hooks (Gmail-style category tabs)
export const messageListTabHooks = {
  // Observer - the merged tab set changed (a plugin registered or cleared
  // its tabs). Receives the resolved MessageListTab[] (empty when cleared).
  onTabsChange: new HookBus(),
  // Observer - the user switched tabs. Receives TabActivateContext.
  onTabActivate: new HookBus(),
  // Intercept - fires before the host applies a category keyword patch to
  // messages (api.tabs.categorize or native UI). Receives
  // EmailCategorizeContext; return false to cancel the move.
  onBeforeEmailCategorize: new HookBus(),
  // Observer - fires after the keyword patch was applied. Receives the same
  // EmailCategorizeContext. This is where a plugin persists per-sender
  // overrides and calls api.sieve.regenerate() ("do this for all mail from X").
  onEmailCategorize: new HookBus(),
  // Observer - per-tab unread counts were refreshed. Receives
  // Record<tabId, number>.
  onTabCountsRefresh: new HookBus(),
};

// ─── Aggregate: remove all handlers for a plugin across all buses ───

const allHookGroups = [
  emailHooks, calendarHooks, calendarFormHooks, contactHooks, fileHooks,
  authHooks, settingsHooks, identityHooks, filterHooks,
  taskHooks, templateHooks, vacationHooks,
  uiHooks, themeHooks, toastHooks, dragDropHooks,
  keyboardHooks, appLifecycleHooks, accountSecurityHooks, sidebarAppHooks,
  avatarHooks, renderHooks, routerHooks, messageListTabHooks,
];

export function removeAllPluginHooks(pluginId: string): void {
  for (const group of allHookGroups) {
    for (const bus of Object.values(group)) {
      (bus as HookBus<never>).removePlugin(pluginId);
    }
  }
}

export function clearAllHooks(): void {
  for (const group of allHookGroups) {
    for (const bus of Object.values(group)) {
      (bus as HookBus<never>).clear();
    }
  }
}
