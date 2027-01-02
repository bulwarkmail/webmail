"use client";

import { useMemo, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { useTranslations } from "next-intl";
import { Code, Download, FolderInput, Info, MoreVertical, Printer, Tag, Trash2 } from "@/components/icons";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator, ContextMenuSubMenu } from "@/components/ui/context-menu";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useConnectionState } from "@/hooks/use-connection-state";
import { useDevicePolicy } from "@/hooks/use-device-policy";
import { useEmailTagScope } from "@/hooks/use-account-tags";
import { useEmailExport } from "@/hooks/use-message-file-actions";
import { getEmailTagIds } from "@/lib/thread-utils";
import { messageFolderRights, resolveMoveOwnerAccountId } from "@/lib/move-targets";
import type { Email, Mailbox } from "@/lib/jmap/types";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { resolveEmailBlobContext } from "@/stores/email/routing";
import { type EmailBlobContext } from "@/stores/email/types";
import { useSourceView } from "@/hooks/use-source-view";
import { cn } from "@/lib/cn";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";
import { pointAnchorRect } from "@/components/ui/anchored-popover";
import { MoveFolderList, moveMenuIsEmpty, useMoveMenu } from "./move-target-list";
import { useChooseMoveFolder } from "./move-to-dialog";
import { TagPicker } from "./tag-picker";

interface ConversationMessageMenuProps {
  email: Email;
  /** The route captured for this message when the conversation was opened. */
  blobSource?: EmailBlobContext;
  /** Prints this message alone. Left out: no Print (the organisation turned printing off). */
  onPrint?: () => void;
  /** Deletes this message alone, the rest of the conversation stays (#2124). */
  onDelete?: () => void;
  /**
   * Move this message alone to a folder (#2703). The folders are the ones the
   * conversation was opened with; a message in another account is scoped to its own.
   */
  mailboxes?: Mailbox[];
  /** Whose folders `mailboxes` are, when not the active login's. */
  moveHeading?: string;
  /** The folder the conversation was opened from, so Move greys it for a message that is in it. */
  selectedMailbox?: string;
  onMoveToMailbox?: (mailboxId: string) => void;
  /** Assign or remove one tag on this message alone (#2703). */
  onSetTag?: (tagId: string) => void;
  /** The look of the ⋮ button, to match the buttons next to it. */
  className?: string;
  iconClassName?: string;
  /** More items for the same menu, such as plugins' reader actions, so a message has one ⋮. */
  renderExtraActions?: (closeMenu: () => void) => ReactNode;
  /** Shows or hides the message's details (sender, checks, ids) under its header. */
  onToggleDetails?: () => void;
  detailsShown?: boolean;
}

/**
 * The login and account a conversation message is read from, and whether
 * its source may be shown there. Callers that lay out room for the ⋮ use
 * this too, so they and the menu ask the same account's policy.
 */
export function useConversationMessageSource(email: Email, blobSource?: EmailBlobContext) {
  const emailStore = useEmailStoreApi();
  const { client } = useAuthStore(useShallow((state) => ({
    client: state.client, revision: state.connectedAccountsRevision,
  })));
  const source = useEmailStore(useShallow(() => blobSource ?? resolveEmailBlobContext(emailStore.getState, email, client)));
  const devices = useDevicePolicy(source.clientAccountId ?? email);
  return { source, canViewSource: !!email.blobId && !devices.noExport };
}

/**
 * One conversation message's own ⋮: what applies to that message rather
 * than the whole conversation.
 */
export function ConversationMessageMenu({
  email, blobSource, onPrint, onDelete, mailboxes = [], moveHeading, selectedMailbox, onMoveToMailbox, onSetTag,
  className, iconClassName, renderExtraActions, onToggleDetails, detailsShown,
}: ConversationMessageMenuProps) {
  const t = useTranslations("email_viewer");
  const tMenu = useTranslations("context_menu");
  const menu = useContextMenu<null>();
  const { source, canViewSource } = useConversationMessageSource(email, blobSource);
  const exportEmail = useEmailExport();
  const sourceView = useSourceView();
  const { canChangeMail } = useConnectionState();
  // This message's own account, so a conversation that spans accounts moves and
  // tags the one behind the ⋮ rather than the one the conversation was opened on.
  const ownerAccountId = resolveMoveOwnerAccountId(email, mailboxes, selectedMailbox);
  const rights = messageFolderRights(email, mailboxes, ownerAccountId, source.client, selectedMailbox);
  const moveEmails = useMemo(() => [email], [email]);
  const moveModel = useMoveMenu(mailboxes, {
    currentMailboxId: rights.currentMailboxId,
    ownerAccountId,
    emails: moveEmails,
    heading: moveHeading,
  });
  const canMove = !!onMoveToMailbox && rights.canMoveFrom && !moveMenuIsEmpty(moveModel);
  const chooseMoveFolder = useChooseMoveFolder();
  const tagScope = useEmailTagScope(email);
  const tagIds = useMemo(() => getEmailTagIds(email.keywords), [email.keywords]);
  const canTag = !!onSetTag && rights.canTag;
  if (!onPrint && !canViewSource && !onDelete && !canMove && !canTag && !renderExtraActions && !onToggleDetails) return null;
  return (
    <>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); menu.openContextMenuFrom(e.currentTarget, null, "end"); }}
        title={t("more_actions")}
        aria-label={t("more_actions")}
        aria-haspopup="menu"
        aria-expanded={menu.contextMenu.isOpen}
        data-conversation-message-menu=""
        className={cn(
          "grid place-items-center w-10 h-10 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-colors",
          className,
        )}
      >
        <MoreVertical className={cn("w-5 h-5", iconClassName)} />
      </button>
      <ContextMenu ref={menu.menuRef} isOpen={menu.contextMenu.isOpen} position={menu.contextMenu.position} onClose={menu.closeContextMenu}>
        {onToggleDetails && (
          <ContextMenuItem
            icon={Info}
            label={t(detailsShown ? "hide_details" : "show_details")}
            testId="conversation-message-details"
            onClick={() => { menu.closeContextMenu(); onToggleDetails(); }}
          />
        )}
        {onPrint && (
          <ContextMenuItem
            icon={Printer}
            label={t("print")}
            testId="conversation-message-print"
            onClick={() => { menu.closeContextMenu(); onPrint(); }}
          />
        )}
        {canViewSource && (
          <ContextMenuItem
            icon={Download}
            label={t("export_email")}
            testId="conversation-message-export"
            onClick={() => { menu.closeContextMenu(); void exportEmail(email, undefined, source); }}
          />
        )}
        {canViewSource && (
          <ContextMenuItem
            icon={Code}
            label={t("view_source")}
            onClick={() => {
              menu.closeContextMenu();
              sourceView.toggle(email.id);
            }}
          />
        )}
        {renderExtraActions?.(menu.closeContextMenu)}
        {(canMove || canTag) && (onToggleDetails || onPrint || canViewSource || renderExtraActions) && <ContextMenuSeparator />}
        {canMove && (
          <ContextMenuSubMenu icon={FolderInput} label={tMenu("move_to")} testId="conversation-message-move" disabled={!canChangeMail}>
            <div className="w-64 max-w-full">
              <MoveFolderList
                model={moveModel}
                onPick={(mailboxId) => { menu.closeContextMenu(); onMoveToMailbox!(mailboxId); }}
                onChooseFolder={chooseMoveFolder
                  ? () => {
                    const anchorRect = pointAnchorRect(menu.contextMenu.position.x, menu.contextMenu.position.y);
                    menu.closeContextMenu();
                    chooseMoveFolder({
                      emails: moveEmails,
                      onMove: onMoveToMailbox!,
                      anchorRect,
                      mailboxes,
                      selectedMailbox: rights.currentMailboxId ?? undefined,
                      heading: moveHeading,
                    });
                  }
                  : undefined}
              />
            </div>
          </ContextMenuSubMenu>
        )}
        {canTag && (
          <ContextMenuSubMenu icon={Tag} label={tMenu("tag")} testId="conversation-message-tag" disabled={!canChangeMail}>
            <div className="w-56 max-w-[18rem]">
              <TagPicker selectedIds={tagIds} onToggle={(tagId) => onSetTag!(tagId)} scope={tagScope} />
            </div>
          </ContextMenuSubMenu>
        )}
        {onDelete && (onToggleDetails || onPrint || canViewSource || renderExtraActions || canMove || canTag) && <ContextMenuSeparator />}
        {onDelete && (
          <ContextMenuItem
            icon={Trash2}
            label={t("delete")}
            testId="conversation-message-delete"
            disabled={!canChangeMail}
            destructive
            onClick={() => { menu.closeContextMenu(); onDelete(); }}
          />
        )}
      </ContextMenu>
    </>
  );
}
