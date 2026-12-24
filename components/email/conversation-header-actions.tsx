"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import type { Email, Mailbox } from "@/lib/jmap/types";
import { IconButton } from "@/components/ui/icon-button";
import { ContextMenu } from "@/components/ui/context-menu";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useCopyToAccount, useEmailExport } from "@/hooks/use-message-file-actions";
import { useArchiveActionEnabled } from "@/lib/archive-gate";
import { resolveMoveOwnerAccountId } from "@/lib/move-targets";
import { resolveEmailBlobContext } from "@/stores/email/routing";
import { useAuthStore } from "@/stores/auth-store";
import { Archive, FolderInput, MoreVertical, Trash2 } from "@/components/icons";
import { EmailContextMenu } from "./email-context-menu";
import { MoveFolderList, moveMenuIsEmpty, useMoveMenu } from "./move-target-list";
import { useChooseMoveFolder } from "./move-to-dialog";
import { pointAnchorRect } from "@/components/ui/anchored-popover";
import { ViewSourceDialog } from "./view-source-dialog";
import { canExport, deviceSubjectOf } from "@/lib/device-policy";
import type { MessageActionKey } from "./message-actions";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";

/**
 * What the phone conversation header does with the conversation's newest
 * message, as the list row's menu does. Archive, Delete, Move and anything
 * that takes the message out of the folder go back to the list first.
 */
export interface ConversationActions {
  mailboxes: Mailbox[];
  /** Whose folders `mailboxes` are, when not the active login's: Move shows it above them. */
  moveHeading?: string;
  selectedMailbox: string;
  currentMailboxRole?: string;
  onArchive?: () => void;
  onDelete?: () => void;
  /** Every message of the conversation the list holds, in the ⋮ menu (#1885). */
  onDeleteConversation?: () => void;
  /** Every message of the conversation the list holds, to a folder the user picks, in the ⋮ menu. */
  onMoveConversation?: () => void;
  onMoveToMailbox?: (mailboxId: string) => void;
  onReplyWithAttachments?: (all: boolean) => void;
  onForwardAsAttachment?: () => void;
  onMarkAsRead?: (read: boolean) => void;
  onToggleStar?: () => void;
  onTogglePinned?: () => void;
  onSetTag?: (tagId: string | null) => void;
  onMarkAsSpam?: () => void;
  onUndoSpam?: () => void;
}

// The header shows these itself; each message's card has Reply, Reply all
// and Forward.
const OMIT: ReadonlySet<MessageActionKey> = new Set<MessageActionKey>(["archive", "delete", "move", "reply", "reply_all", "forward"]);

/** Archive, Delete, Move and ⋮ (the message's action list, R6) for the phone conversation header. */
export function ConversationHeaderActions({ email, actions }: { email: Email; actions: ConversationActions }) {
  const emailStore = useEmailStoreApi();
  const mayExport = canExport(deviceSubjectOf(email, emailStore.getState));
  const t = useTranslations();
  const client = useAuthStore((s) => s.client);
  const archiveEnabled = useArchiveActionEnabled();
  const moveMenu = useContextMenu<null>();
  const moreMenu = useContextMenu<null>();
  const { ownTarget, copyTargets, copyToAccount } = useCopyToAccount(email, moreMenu.contextMenu.isOpen);
  const exportEmail = useEmailExport();
  const [showSource, setShowSource] = useState(false);
  const { mailboxes, moveHeading, selectedMailbox, onArchive, onDelete, onMoveToMailbox } = actions;

  const ownerAccountId = resolveMoveOwnerAccountId(email, mailboxes, selectedMailbox);
  const moveEmails = useMemo(() => [email], [email]);
  const moveModel = useMoveMenu(mailboxes, { currentMailboxId: selectedMailbox, ownerAccountId, emails: moveEmails, heading: moveHeading });
  const canMove = !!onMoveToMailbox && !moveMenuIsEmpty(moveModel);
  const chooseMoveFolder = useChooseMoveFolder();

  const exportFollowUp = { onArchive, onDelete, archiveEnabled };
  const source = resolveEmailBlobContext(emailStore.getState, email, client);

  return (
    <div className="flex items-center flex-shrink-0 -me-2" data-testid="conversation-actions" data-plugin-list-avoid="">
      {onArchive && (
        <IconButton size="icon-lg" onClick={onArchive} label={t("context_menu.archive")}>
          <Archive />
        </IconButton>
      )}
      {onDelete && (
        <IconButton size="icon-lg" onClick={onDelete} label={t("context_menu.delete")}>
          <Trash2 />
        </IconButton>
      )}
      {canMove && (
        <IconButton
          size="icon-lg"
          label={t("email_viewer.move_to")}
          aria-haspopup="menu"
          aria-expanded={moveMenu.contextMenu.isOpen}
          onClick={(e) => moveMenu.openContextMenuFrom(e.currentTarget, null, "end")}
        >
          <FolderInput />
        </IconButton>
      )}
      <IconButton
        size="icon-lg"
        label={t("email_viewer.more_actions")}
        aria-haspopup="menu"
        aria-expanded={moreMenu.contextMenu.isOpen}
        data-testid="conversation-more"
        onClick={(e) => moreMenu.openContextMenuFrom(e.currentTarget, null, "end")}
      >
        <MoreVertical />
      </IconButton>

      {canMove && (
        <ContextMenu
          ref={moveMenu.menuRef}
          isOpen={moveMenu.contextMenu.isOpen}
          position={moveMenu.contextMenu.position}
          onClose={moveMenu.closeContextMenu}
          label={t("email_viewer.move_to")}
        >
          <div className="w-64 max-w-full">
            <MoveFolderList
              model={moveModel}
              onPick={(mailboxId) => { moveMenu.closeContextMenu(); onMoveToMailbox!(mailboxId); }}
              onChooseFolder={chooseMoveFolder
                ? () => { const anchorRect = pointAnchorRect(moveMenu.contextMenu.position.x, moveMenu.contextMenu.position.y); moveMenu.closeContextMenu(); chooseMoveFolder({ emails: moveEmails, onMove: onMoveToMailbox!, anchorRect }); }
                : undefined}
            />
          </div>
        </ContextMenu>
      )}
      {moreMenu.contextMenu.isOpen && (
        <EmailContextMenu
          email={email}
          position={moreMenu.contextMenu.position}
          isOpen
          onClose={moreMenu.closeContextMenu}
          menuRef={moreMenu.menuRef}
          label={t("email_viewer.more_actions")}
          mailboxes={mailboxes}
          selectedMailbox={selectedMailbox}
          currentMailboxRole={actions.currentMailboxRole}
          onReplyWithAttachments={actions.onReplyWithAttachments}
          onForwardAsAttachment={actions.onForwardAsAttachment}
          onDeleteConversation={actions.onDeleteConversation}
          onMoveConversation={actions.onMoveConversation}
          onMarkAsRead={actions.onMarkAsRead}
          onToggleStar={actions.onToggleStar}
          onTogglePinned={actions.onTogglePinned}
          onSetTag={actions.onSetTag}
          onMarkAsSpam={actions.onMarkAsSpam}
          onUndoSpam={actions.onUndoSpam}
          copyTargets={copyTargets}
          copyOwn={ownTarget}
          onCopyToAccount={(accountId, mailboxId) => void copyToAccount([email], accountId, mailboxId)}
          // Not under the device policy "No export" of the message's account.
          onExport={mayExport ? () => void exportEmail(email, exportFollowUp, source) : undefined}
          onViewSource={mayExport ? () => setShowSource(true) : undefined}
          omit={OMIT}
          rowPlugins={false}
        />
      )}
      {showSource && (
        <ViewSourceDialog
          isOpen
          onClose={() => setShowSource(false)}
          blobId={email.blobId}
          client={source.client}
          accountId={source.accountId}
          onDownload={() => void exportEmail(email, exportFollowUp, source)}
        />
      )}
    </div>
  );
}
