"use client";

import { useMemo, type ComponentType } from "react";
import { useTranslations } from "next-intl";
import { spamApplicableIn } from "@/lib/spam-applicable";
import { useSettingsStore } from "@/stores/settings-store";
import { emailLinkSource, sharedMailboxEmailOf } from "@/stores/email/routing";
import { useDeleteDestroys } from "@/hooks/use-delete-destroys";
import { useArchiveActionEnabled } from "@/lib/archive-gate";
import { buildMailPath } from "@/lib/deep-links";
import { useCopyLink } from "@/hooks/use-copy-link";
import { usePhishingReport } from "@/hooks/use-phishing-report";
import type { Email } from "@/lib/jmap/types";
import { collectReferencedCids } from "@/lib/attachment-visibility";
import { bodyCids } from "@/lib/email-body-selection";
import { getQuoteBodies } from "@/lib/email-composer-utils";
import { ownReplyAddresses, replyAllReachesMore } from "@/lib/reply-recipients";
import { useGroupReplyAddresses } from "@/hooks/use-group-reply-addresses";
import { ownIdentitiesFor, withoutOpenMailbox } from "@/lib/group-reply-addresses";
import { useAuthStore } from "@/stores/auth-store";
import { readerLoginOf } from "@/components/mail/reader-login";
import { useIdentityStore } from "@/stores/identity-store";
import { attachedFiles } from "./composer-attachments";
import { nativeSaveAvailable } from "@/lib/desktop/save-as";
import { shownSender } from "@/lib/sender-name";
import {
  Reply,
  ReplyAll,
  Forward,
  Mail,
  MailOpen,
  Star,
  StarOff,
  Pin,
  PinOff,
  Trash2,
  Archive,
  FolderInput,
  FolderX,
  Tag,
  ShieldAlert,
  ShieldCheck,
  ExternalLink,
  CalendarClock,
  CalendarX,
  Link as LinkIcon,
  MessagesSquare,
  Copy,
  Search,
  Pencil,
  AppWindow,
  Columns2,
  Download,
  Save,
  Printer,
  Code,
  Undo,
  Inbox,
  CalendarPlus, MailForward, FilterCog, FishHook,
} from "@/components/icons";
import { useCreateEventFromMail } from "./use-create-event-from-mail";
import { useSaveAsTemplate } from "./use-save-as-template";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";

type Icon = ComponentType<{ className?: string }>;

/** The entries that open a list of their own: a submenu, or a sub-view of the phone panel. */
export type MessageSubmenuKey = "move" | "copy_to_account" | "tag" | "rules";

export type MessageActionKey =
  | "reschedule"
  | "cancel_and_edit"
  | "cancel_send"
  | "edit_draft"
  | "edit_as_new"
  | "reply"
  | "reply_all"
  | "reply_with_attachments"
  | "reply_all_with_attachments"
  | "forward"
  | "forward_as_attachment"
  | "copy_message_link"
  | "copy_conversation_link"
  | "create_event"
  | "save_as_template"
  | "archive"
  | "delete"
  | "delete_conversation"
  | "move_conversation"
  | "read"
  | "remove_from_folder"
  | "star"
  | "pin"
  | "spam"
  | "report_phishing"
  | "find_from_sender"
  | "open_tab"
  | "open_side"
  | "open_window"
  | "export"
  | "print"
  | "view_source"
  | "restore"
  | MessageSubmenuKey
  // A host's own entries (the reader's view toggles), appended after the list.
  | `extra:${string}`;

export type MessageActionEntry =
  | {
      kind: "item";
      key: MessageActionKey;
      icon: Icon;
      label: string;
      run: () => void;
      disabled?: boolean;
      destructive?: boolean;
      testId?: string;
    }
  | {
      kind: "submenu";
      key: MessageSubmenuKey;
      icon: Icon;
      label: string;
      testId?: string;
      /** Shown but not offered; `hint` says why (Move where the folders can't be had). */
      disabled?: boolean;
      hint?: string;
    }
  | { kind: "separator" };

export interface MessageActionOptions {
  email: Email;
  /**
   * Whether the row counts as unread, when that isn't the message's own state:
   * a conversation row is unread while any of its messages is.
   */
  unread?: boolean;
  /**
   * Whether the row counts as starred, when that isn't the message's own state:
   * a conversation row is starred while any of its messages is.
   */
  starred?: boolean;
  currentMailboxRole?: string;
  /** Folders to move to exist and the host can move. */
  canMove?: boolean;
  /** Folder and account rights allow changing tags on this message. */
  canTag?: boolean;
  /** Without canMove: Move shows, not offered, with this as the reason (moveFoldersFor). */
  moveUnavailableHint?: string;
  /** The message is also in another folder and the list shows one folder. */
  canRemoveFromFolder?: boolean;
  /** A copy can go somewhere: a folder of the message's own login (#1888) or another connected account. */
  canCopyToAccount?: boolean;
  /** Offer the Rules submenu (the host decides whether it can show it). */
  rules?: boolean;
  onReply?: () => void;
  onReplyAll?: () => void;
  /** Reply, or Reply all, that starts with the message's attached files (#2264). */
  onReplyWithAttachments?: (all: boolean) => void;
  onForward?: () => void;
  onForwardAsAttachment?: () => void;
  onEditDraft?: () => void;
  /** In Sent: a new message filled in as this one went out (#1781). */
  onEditAsNew?: () => void;
  onArchive?: () => void;
  onDelete?: () => void;
  /** The reader: every message of the open conversation the list holds, as its row would (#1885). */
  onDeleteConversation?: () => void;
  /** The reader: Move for every message of the open conversation the list holds, as its row would. */
  onMoveConversation?: () => void;
  onMarkAsRead?: (read: boolean) => void;
  onToggleStar?: () => void;
  onTogglePinned?: () => void;
  onRemoveFromFolder?: () => void;
  onMarkAsSpam?: () => void;
  onUndoSpam?: () => void;
  /** Mountain View: search for the mail this sender has sent. */
  onFindFromSender?: () => void;
  onRescheduleScheduled?: () => void;
  onCancelScheduledForEdit?: () => void;
  onCancelScheduledSend?: () => void;
  /** Tabs only: opens the message in a tab of its own, in this pane or in the one beside it. */
  onOpenInTab?: (side: boolean) => void;
  /** Opens the message in its own window (installed app, desktop app). */
  onOpenInWindow?: () => void;
  /** Save the message as .eml. */
  onExport?: () => void;
  onPrint?: () => void;
  onViewSource?: () => void;
  /** In Trash: back to the folder it came from, or the Inbox (lib/trash-origin.ts). */
  onRestore?: () => void;
  /** In Archive: "Move to Inbox" takes Archive's place (lib/archive-inbox.ts, mail-p3-4). */
  onMoveToInbox?: () => void;
  /** Entries the host already shows elsewhere (the reader's toolbar). */
  omit?: ReadonlySet<MessageActionKey>;
  /** How the host shows the message (the reader's view toggles): a group before Export, Print and View source. */
  views?: MessageActionEntry[];
  /** The host's own entries, after the message's own and a separator. */
  extras?: MessageActionEntry[];
}

const SEPARATOR: MessageActionEntry = { kind: "separator" };

/** Whether the message has files a reply could take along. A list row whose parts aren't loaded goes by the server's flag. */
function hasAttachedFiles(email: Email): boolean {
  if (!email.attachments) return !!email.hasAttachment;
  return attachedFiles(email.attachments, collectReferencedCids(getQuoteBodies(email).htmlBody), bodyCids(email)).length > 0;
}

/** Whether Reply all goes to anyone Reply doesn't. */
function replyAllAddsPeople(email: Email, own: string[], groupEmails: string[]): boolean {
  const source = { from: email.from, replyToAddresses: email.replyTo, to: email.to, cc: email.cc };
  return replyAllReachesMore(source, own, groupEmails);
}

/** No separator first, last or twice in a row. */
export function tidySeparators(entries: MessageActionEntry[]): MessageActionEntry[] {
  const out: MessageActionEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === "separator" && (out.length === 0 || out[out.length - 1].kind === "separator")) continue;
    out.push(entry);
  }
  while (out.length > 0 && out[out.length - 1].kind === "separator") out.pop();
  return out;
}

/**
 * The actions for one message (R6): the row's right-click and long-press
 * menu, the reader's ⋮ menu and the phone's More panel all show this list,
 * in this order, leaving out only what the host shows elsewhere. Under
 * Mountain View the order is Gmail's.
 */
export function useMessageActionList(o: MessageActionOptions): MessageActionEntry[] {
  const emailStore = useEmailStoreApi();
  const t = useTranslations("context_menu");
  const tViewer = useTranslations("email_viewer");
  const tDeepLink = useTranslations("deep_link");
  const tPhishing = useTranslations("phishing_report");
  const tWindows = useTranslations("pwaWindows");
  const tTabs = useTranslations("pro_tabs");
  const tRecover = useTranslations("recover_deleted");
  const tActions = useTranslations("reader_actions");
  const tP3 = useTranslations("mail_p3_actions");
  const tSave = useTranslations("desktopSaveOpen");
  const tEventFromMail = useTranslations("event_from_mail");
  const tComposer = useTranslations("email_composer");
  const copyLink = useCopyLink();
  const archiveEnabled = useArchiveActionEnabled();
  const mountainView = useSettingsStore((state) => state.interfaceLayout === "mountain-view");
  const { email } = o;
  // Reply all keeps a group identity of the user in To/Cc (#2514).
  const activeClient = useAuthStore((s) => s.client);
  const activeLoginId = useAuthStore((s) => s.activeAccountId);
  const ownReplyEmails = ownReplyAddresses(
    ownIdentitiesFor(readerLoginOf(emailStore.getState, email), useIdentityStore.getState().identities).map((identity) => identity.email),
  );
  const groupReplyEmails = useGroupReplyAddresses(activeClient, activeLoginId, ownReplyEmails);
  // Report phishing (enterprise pack): while the admin set an address for
  // the message's account. It sends mail, so it opens a confirm first.
  const phishing = usePhishingReport([email], o.currentMailboxRole);
  const createEventFromMail = useCreateEventFromMail();
  const saveAsTemplate = useSaveAsTemplate(o.email);

  const isUnread = o.unread ?? !email.keywords?.$seen;
  const isStarred = o.starred ?? !!email.keywords?.$flagged;
  const isPinned = email.keywords?.["$pinned"] === true;
  const isDraft = email.keywords?.["$draft"] === true;
  const isScheduled = email.isScheduled === true;
  const inJunk = o.currentMailboxRole === "junk";
  // Marking your own outgoing mail as spam makes no sense, nor reporting
  // what already sits in the bin.
  const spamApplicable = spamApplicableIn(o.currentMailboxRole);
  // Deleting what is in Trash (or with deletes set to be permanent) can't be
  // undone. Decided by where the message is, as the delete itself is: a
  // search in Trash lists other folders' mail.
  const deleteSubject = useMemo(() => [o.email], [o.email]);
  const deleteForever = useDeleteDestroys(deleteSubject, o.currentMailboxRole);

  const item = (
    key: MessageActionKey,
    icon: Icon,
    label: string,
    run: (() => void) | undefined,
    extra: { disabled?: boolean; destructive?: boolean; testId?: string } = {},
  ): MessageActionEntry => ({
    kind: "item",
    key,
    icon,
    label,
    run: () => run?.(),
    disabled: extra.disabled ?? !run,
    destructive: extra.destructive,
    testId: extra.testId,
  });

  let list: MessageActionEntry[];

  if (isScheduled) {
    const canCancel = email.scheduledUndoStatus === "pending";
    list = canCancel
      ? [
          item("reschedule", CalendarClock, t("reschedule_send"), o.onRescheduleScheduled),
          item(
            "cancel_and_edit",
            Pencil,
            email.isSmimeScheduled ? t("cancel_and_compose_again") : t("cancel_and_edit"),
            o.onCancelScheduledForEdit,
          ),
          // Back into Drafts. An S/MIME message can't go back (it is
          // encrypted), so it only offers "Cancel and compose again".
          ...(o.onCancelScheduledSend && !email.isSmimeScheduled
            ? [item("cancel_send", CalendarX, t("cancel_scheduled_send"), o.onCancelScheduledSend, { testId: "ctx-cancel-scheduled-send" })]
            : []),
        ]
      : [];
  } else {
    const draft = isDraft && o.onEditDraft ? [item("edit_draft", Pencil, t("edit_draft"), o.onEditDraft), SEPARATOR] : [];
    const replies = [
      item("reply", Reply, t("reply"), o.onReply),
      item("reply_all", ReplyAll, t("reply_all"), o.onReplyAll),
      item("forward", Forward, t("forward"), o.onForward),
      // Only on a message with files, and Reply all only where it reaches more people (#2264).
      ...(o.onReplyWithAttachments && !isDraft && hasAttachedFiles(email)
        ? [
            item("reply_with_attachments", Reply, t("reply_with_attachments"), () => o.onReplyWithAttachments?.(false)),
            ...(replyAllAddsPeople(email, ownReplyEmails, withoutOpenMailbox(groupReplyEmails, sharedMailboxEmailOf(emailStore.getState(), email)))
              ? [item("reply_all_with_attachments", ReplyAll, t("reply_all_with_attachments"), () => o.onReplyWithAttachments?.(true))]
              : []),
          ]
        : []),
      item("forward_as_attachment", MailForward, tViewer("forward_as_attachment"), o.onForwardAsAttachment, {
        disabled: !o.onForwardAsAttachment || !email.blobId,
      }),
      // Reuse any message as a new one (#1781, #2327).
      ...(o.onEditAsNew && !isDraft
        ? [item("edit_as_new", Pencil, t("edit_as_new"), o.onEditAsNew, { testId: "ctx-edit-as-new" })]
        : []),
      SEPARATOR,
    ];
    // Permalinks (#733). The conversation entry only when the message
    // belongs to a thread worth linking to.
    const links = [
      item("copy_message_link", LinkIcon, tDeepLink("copy_message"), () => {
        void copyLink(buildMailPath({ mailboxId: null, emailId: email.id, threadId: null, ...emailLinkSource(emailStore.getState, email) }));
      }),
      ...(email.threadId
        ? [item("copy_conversation_link", MessagesSquare, tDeepLink("copy_conversation"), () => {
            void copyLink(buildMailPath({ mailboxId: null, emailId: null, threadId: email.threadId!, ...emailLinkSource(emailStore.getState, email) }));
          })]
        : []),
    ];
    // A new event in the calendar, filled in from the message (#1579).
    const createEvent = createEventFromMail && !isDraft
      ? [item("create_event", CalendarPlus, tEventFromMail("menu"), () => createEventFromMail(email), { testId: "ctx-create-event" })]
      : [];
    // Its subject and body as one of the user's templates, as from the composer.
    const template = saveAsTemplate
      ? [item("save_as_template", Save, tComposer("save_as_template"), () => saveAsTemplate(email), { testId: "ctx-save-as-template" })]
      : [];
    // In Trash the first thing after answering: getting it back.
    const restore = o.onRestore && o.currentMailboxRole === "trash"
      ? [item("restore", Undo, tRecover("restore"), o.onRestore, { testId: "ctx-restore" }), SEPARATOR]
      : [];
    // In Archive the same place (and key E) brings it back to the Inbox.
    const archive = o.onMoveToInbox
      ? [item("archive", Inbox, tP3("move_to_inbox"), o.onMoveToInbox, { testId: "ctx-move-to-inbox" })]
      : archiveEnabled ? [item("archive", Archive, t("archive"), o.onArchive)] : [];
    const del = item("delete", Trash2, deleteForever ? tActions("delete_forever") : t("delete"), o.onDelete, { destructive: !mountainView, testId: "ctx-delete" });
    // Right under Delete: the whole conversation, where the host offers it.
    const delConversation = o.onDeleteConversation
      ? [item("delete_conversation", Trash2, deleteForever ? t("delete_conversation_forever") : t("delete_conversation"), o.onDeleteConversation, {
          destructive: !mountainView,
          testId: "ctx-delete-conversation",
        })]
      : [];
    const read = item("read", isUnread ? MailOpen : Mail, isUnread ? t("mark_read") : t("mark_unread"), () => o.onMarkAsRead?.(isUnread), {
      disabled: false,
      testId: isUnread ? "ctx-mark-read" : "ctx-mark-unread",
    });
    const move: MessageActionEntry[] = [
      ...(o.canMove
        ? [{ kind: "submenu", key: "move", icon: FolderInput, label: t("move_to"), testId: "ctx-move-to" } as const]
        : o.moveUnavailableHint
          ? [{ kind: "submenu", key: "move", icon: FolderInput, label: t("move_to"), testId: "ctx-move-to", disabled: true, hint: o.moveUnavailableHint } as const]
          : []),
      // Right under Move: the whole conversation, where the host offers it.
      ...(o.onMoveConversation
        ? [item("move_conversation", FolderInput, t("move_conversation"), o.onMoveConversation, { testId: "ctx-move-conversation" })]
        : []),
      ...(o.canRemoveFromFolder && o.onRemoveFromFolder
        ? [item("remove_from_folder", FolderX, t("remove_from_folder"), o.onRemoveFromFolder, { testId: "ctx-remove-from-folder" })]
        : []),
    ];
    const copy: MessageActionEntry[] = o.canCopyToAccount
      ? [{ kind: "submenu", key: "copy_to_account", icon: Copy, label: t("copy_to"), testId: "ctx-copy-to" }]
      : [];
    const rules: MessageActionEntry[] = o.rules !== false
      ? [{ kind: "submenu", key: "rules", icon: FilterCog, label: t("rules.title"), testId: "ctx-rules" }]
      : [];
    const star = item("star", Star, isStarred ? t("unstar") : t("star"), o.onToggleStar, { testId: isStarred ? "ctx-unstar" : "ctx-star" });
    const pin = o.onTogglePinned ? [item("pin", isPinned ? PinOff : Pin, isPinned ? t("unpin") : t("pin"), o.onTogglePinned)] : [];
    const tag: MessageActionEntry[] = o.canTag === false
      ? []
      : [{ kind: "submenu", key: "tag", icon: Tag, label: t("tag"), testId: "ctx-tag" }];
    const spamHandler = inJunk ? o.onUndoSpam : o.onMarkAsSpam;
    const spam = spamApplicable
      ? [SEPARATOR, item("spam", inJunk ? ShieldCheck : ShieldAlert, inJunk ? t("not_spam") : t("mark_as_spam"), spamHandler, {
          destructive: !inJunk && !mountainView,
          testId: inJunk ? "ctx-not-spam" : "ctx-spam",
        })]
      : [];
    const reportPhishing = phishing.available
      ? [item("report_phishing", FishHook, tPhishing("action"), phishing.report, { testId: "ctx-report-phishing" })]
      : [];
    const sender = shownSender(email.from?.[0]);
    const find = o.onFindFromSender && sender?.email
      ? [SEPARATOR, item("find_from_sender", Search, t("find_emails_from", { name: sender.name || sender.email }), o.onFindFromSender, { testId: "ctx-find-from" })]
      : [];
    const { onOpenInTab } = o;
    const openWindow = [
      ...(onOpenInTab ? [
        item("open_tab", AppWindow, tTabs("open_in_tab"), () => onOpenInTab(false), { testId: "ctx-open-tab" }),
        item("open_side", Columns2, tTabs("open_to_side"), () => onOpenInTab(true), { testId: "ctx-open-side" }),
      ] : []),
      ...(o.onOpenInWindow
        ? [item("open_window", ExternalLink, tWindows("open_in_window"), o.onOpenInWindow, { testId: "ctx-open-window" })]
        : []),
    ];
    // How the host shows it, then Download/Export, Print, View source, at the end.
    const views = o.views ?? [];
    const file = [
      // The desktop app saves through the OS's Save dialog (lib/desktop/save-as.ts): Save as…, as File > Save as….
      ...(o.onExport ? [nativeSaveAvailable()
        ? item("export", Save, tSave("menu_save_as"), o.onExport, { disabled: !email.blobId, testId: "ctx-export" })
        : item("export", Download, tViewer("export_email"), o.onExport, { disabled: !email.blobId, testId: "ctx-export" })] : []),
      ...(o.onPrint ? [item("print", Printer, tViewer("print"), o.onPrint, { testId: "ctx-print" })] : []),
      ...(o.onViewSource ? [item("view_source", Code, tViewer("view_source"), o.onViewSource, { disabled: !email.blobId, testId: "ctx-view-source" })] : []),
    ];

    // In groups, as mail clients have them: answer; file away; mark; spam;
    // open and link; how it shows; save, print, source.
    list = mountainView
      ? [
          ...draft, ...replies, ...restore, ...archive, del, ...delConversation, read, SEPARATOR,
          ...move, ...tag, ...rules, ...copy, SEPARATOR,
          star, ...pin, ...spam, ...reportPhishing, ...find, SEPARATOR,
          ...createEvent, ...template, ...links, SEPARATOR, ...views, SEPARATOR, ...openWindow, ...file,
        ]
      : [
          ...draft, ...replies, ...restore, ...archive, del, ...delConversation, SEPARATOR,
          ...move, ...copy, ...rules, SEPARATOR,
          read, star, ...pin, ...tag, SEPARATOR,
          ...spam, ...reportPhishing, ...find, SEPARATOR,
          ...openWindow, ...createEvent, ...template, ...links, SEPARATOR,
          ...views, SEPARATOR,
          ...file,
        ];
  }

  if (o.omit && o.omit.size > 0) {
    const omit = o.omit;
    list = list.filter((entry) => entry.kind === "separator" || !omit.has(entry.key));
  }
  // The host's entries leave out what its toolbar already shows, like the message's own.
  const extras = (o.extras ?? []).filter((entry) => entry.kind === "separator" || !o.omit?.has(entry.key));
  if (extras.length > 0) list = [...list, SEPARATOR, ...extras];
  return tidySeparators(list);
}

/**
 * What a message's right-click and long-press menu shows at its top level, in the
 * browser and in the desktop app alike: answer, file away, mark, spam, open. The rest
 * goes under "More actions" (rowMenuSections). Restore in Trash, Not spam in Spam and a
 * draft's or a scheduled message's own entries stay at the top.
 */
export const ROW_MENU_KEYS: ReadonlySet<MessageActionKey> = new Set<MessageActionKey>([
  "reschedule", "cancel_and_edit", "cancel_send", "edit_draft",
  "reply", "reply_all", "forward",
  "restore", "archive", "delete", "move",
  "read", "star", "tag",
  "spam",
  "open_tab",
  // Team mailboxes (components/team-mailboxes): one click from the menu.
  "extra:team_note",
  "extra:team_assign_me", "extra:team_assign_to", "extra:team_unassign", "extra:team_done", "extra:team_reopen",
]);

/**
 * "More actions", in groups with a line between: answering and forwarding, other places to
 * open it, making something of it, links, filing and marks, then save, print and source.
 * Keys not named here (a host's own entries) go before the last group.
 */
const MORE_GROUPS: MessageActionKey[][] = [
  ["reply_with_attachments", "reply_all_with_attachments", "forward_as_attachment", "edit_as_new"],
  ["open_side", "open_window"],
  ["create_event", "save_as_template"],
  ["copy_message_link", "copy_conversation_link"],
  ["copy_to_account", "rules", "remove_from_folder", "pin", "report_phishing", "find_from_sender"],
  ["export", "print", "view_source"],
];

function moreGroupOf(key: MessageActionKey): number {
  const at = MORE_GROUPS.findIndex((group) => group.includes(key));
  return at >= 0 ? at : MORE_GROUPS.length - 1.5;
}

/** Splits one message's actions into the row menu's top level and its "More actions". */
export function rowMenuSections(list: MessageActionEntry[]): { top: MessageActionEntry[]; more: MessageActionEntry[] } {
  const top = tidySeparators(list.filter((entry) => entry.kind === "separator" || ROW_MENU_KEYS.has(entry.key)));
  const rest = list.filter(
    (entry): entry is Exclude<MessageActionEntry, { kind: "separator" }> => entry.kind !== "separator" && !ROW_MENU_KEYS.has(entry.key),
  );
  // Stable: within a group the list's own order stays.
  const sorted = rest
    .map((entry, index) => ({ entry, index, group: moreGroupOf(entry.key) }))
    .sort((a, b) => a.group - b.group || a.index - b.index);
  const more: MessageActionEntry[] = [];
  sorted.forEach(({ entry, group }, i) => {
    if (i > 0 && sorted[i - 1].group !== group) more.push(SEPARATOR);
    more.push(entry);
  });
  return { top, more };
}

export interface SelectionActionOptions {
  /** The selected messages. */
  emails: Email[];
  currentMailboxRole?: string;
  canMove?: boolean;
  /** Without canMove: Move shows, not offered, with this as the reason (moveFoldersFor). */
  moveUnavailableHint?: string;
  canRemoveFromFolder?: boolean;
  canCopyToAccount?: boolean;
  /** Offer the Tag submenu. */
  canTag?: boolean;
  /** In Trash: puts every selected message back. */
  onRestore?: () => void;
  onArchive?: () => void;
  onDelete?: () => void;
  onMarkAsRead?: (read: boolean) => void;
  onSetStarred?: (starred: boolean) => void;
  onMarkAsSpam?: () => void;
  onUndoSpam?: () => void;
  onForwardAsAttachment?: () => void;
  onRemoveFromFolder?: () => void;
}

/**
 * The actions for a selection of several messages. The selection's right-click menu
 * and the reading pane's selection view both show these, in this order: the same
 * structure as one message's row menu, without what needs a single message (answering,
 * its own window, links, saving, printing, its source).
 */
export function useSelectionActionList(o: SelectionActionOptions): { top: MessageActionEntry[]; more: MessageActionEntry[] } {
  const t = useTranslations("context_menu");
  const tPhishing = useTranslations("phishing_report");
  const tRecover = useTranslations("recover_deleted");
  const tActions = useTranslations("reader_actions");
  const archiveEnabled = useArchiveActionEnabled();
  const mountainView = useSettingsStore((state) => state.interfaceLayout === "mountain-view");
  const phishing = usePhishingReport(o.emails, o.currentMailboxRole);
  const role = o.currentMailboxRole;
  const inJunk = role === "junk";
  const deleteForever = useDeleteDestroys(o.emails, role);
  const someUnread = o.emails.some((e) => !e.keywords?.$seen);
  const someRead = o.emails.some((e) => !!e.keywords?.$seen);
  const allStarred = o.emails.length > 0 && o.emails.every((e) => !!e.keywords?.$flagged);

  const item = (
    key: MessageActionKey,
    icon: Icon,
    label: string,
    run: (() => void) | undefined,
    extra: { destructive?: boolean; testId?: string } = {},
  ): MessageActionEntry => ({ kind: "item", key, icon, label, run: () => run?.(), disabled: !run, ...extra });

  const restore = role === "trash" && o.onRestore
    ? [item("restore", Undo, tRecover("restore"), o.onRestore, { testId: "ctx-restore" }), SEPARATOR]
    : [];
  // In Archive there's nowhere further to archive it to.
  const archive = archiveEnabled && role !== "archive" ? [item("archive", Archive, t("archive"), o.onArchive, { testId: "ctx-archive" })] : [];
  const del = item("delete", Trash2, deleteForever ? tActions("delete_forever") : t("delete"), o.onDelete, {
    destructive: !mountainView,
    testId: "ctx-delete",
  });
  const move: MessageActionEntry[] = o.canMove
    ? [{ kind: "submenu", key: "move", icon: FolderInput, label: t("move_to"), testId: "ctx-move-to" }]
    : o.moveUnavailableHint
      ? [{ kind: "submenu", key: "move", icon: FolderInput, label: t("move_to"), testId: "ctx-move-to", disabled: true, hint: o.moveUnavailableHint }]
      : [];
  // A selection of read and unread mail gets both.
  const read = [
    ...(someUnread ? [item("read", MailOpen, t("mark_read"), () => o.onMarkAsRead?.(true), { testId: "ctx-mark-read" })] : []),
    ...(someRead ? [item("read", Mail, t("mark_unread"), () => o.onMarkAsRead?.(false), { testId: "ctx-mark-unread" })] : []),
  ];
  // Takes the star off when every one has it, else stars them all.
  const star = o.onSetStarred
    ? [item("star", allStarred ? StarOff : Star, allStarred ? t("unstar") : t("star"), () => o.onSetStarred?.(!allStarred), {
        testId: allStarred ? "ctx-unstar" : "ctx-star",
      })]
    : [];
  const tag: MessageActionEntry[] = o.canTag ? [{ kind: "submenu", key: "tag", icon: Tag, label: t("tag"), testId: "ctx-tag" }] : [];
  const spam = spamApplicableIn(role)
    ? [item("spam", inJunk ? ShieldCheck : ShieldAlert, inJunk ? t("not_spam") : t("mark_as_spam"), inJunk ? o.onUndoSpam : o.onMarkAsSpam, {
        destructive: !inJunk && !mountainView,
        testId: inJunk ? "ctx-not-spam" : "ctx-spam",
      })]
    : [];

  // The row menu's order in each layout (useMessageActionList).
  const top = tidySeparators(mountainView
    ? [...restore, ...archive, del, ...read, SEPARATOR, ...move, ...tag, SEPARATOR, ...star, ...spam]
    : [...restore, ...archive, del, SEPARATOR, ...move, SEPARATOR, ...read, ...star, ...tag, SEPARATOR, ...spam]);

  const copy: MessageActionEntry[] = o.canCopyToAccount
    ? [{ kind: "submenu", key: "copy_to_account", icon: Copy, label: t("copy_to"), testId: "ctx-copy-to" }]
    : [];
  const more = tidySeparators([
    item("forward_as_attachment", MailForward, t("forward_as_attachments"), o.onForwardAsAttachment, { testId: "ctx-batch-forward-as-attachment" }),
    SEPARATOR,
    ...copy,
    { kind: "submenu", key: "rules", icon: FilterCog, label: t("rules.title"), testId: "ctx-rules" },
    ...(o.canRemoveFromFolder && o.onRemoveFromFolder
      ? [item("remove_from_folder", FolderX, t("remove_from_folder"), o.onRemoveFromFolder, { testId: "ctx-remove-from-folder" })]
      : []),
    ...(phishing.available
      ? [SEPARATOR, item("report_phishing", FishHook, tPhishing("action"), phishing.report, { testId: "ctx-batch-report-phishing" })]
      : []),
  ]);
  return { top, more };
}
