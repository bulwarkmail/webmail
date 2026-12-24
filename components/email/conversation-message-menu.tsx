"use client";

import { useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { useTranslations } from "next-intl";
import { Code, Download, Info, MoreVertical, Printer, Trash2 } from "@/components/icons";
import { ContextMenu, ContextMenuItem } from "@/components/ui/context-menu";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useDevicePolicy } from "@/hooks/use-device-policy";
import { useEmailExport } from "@/hooks/use-message-file-actions";
import type { Email } from "@/lib/jmap/types";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { resolveEmailBlobContext } from "@/stores/email/routing";
import { type EmailBlobContext } from "@/stores/email/types";
import { ViewSourceDialog } from "./view-source-dialog";
import { cn } from "@/lib/cn";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";

interface ConversationMessageMenuProps {
  email: Email;
  /** The route captured for this message when the conversation was opened. */
  blobSource?: EmailBlobContext;
  /** Prints this message alone. Left out: no Print (the organisation turned printing off). */
  onPrint?: () => void;
  /** Deletes this message alone, the rest of the conversation stays (#2124). */
  onDelete?: () => void;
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
export function ConversationMessageMenu({ email, blobSource, onPrint, onDelete, className, iconClassName, renderExtraActions, onToggleDetails, detailsShown }: ConversationMessageMenuProps) {
  const t = useTranslations("email_viewer");
  const menu = useContextMenu<null>();
  const { source, canViewSource } = useConversationMessageSource(email, blobSource);
  const exportEmail = useEmailExport();
  const [sourceTarget, setSourceTarget] = useState<{ emailId: string; blobId: string; route: EmailBlobContext } | null>(null);
  const sourceOpen = canViewSource && sourceTarget?.emailId === email.id
    && sourceTarget.blobId === email.blobId && sourceTarget.route === source;
  if (!onPrint && !canViewSource && !onDelete && !renderExtraActions && !onToggleDetails) return null;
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
              if (email.blobId) setSourceTarget({ emailId: email.id, blobId: email.blobId, route: source });
            }}
          />
        )}
        {renderExtraActions?.(menu.closeContextMenu)}
        {onDelete && (
          <ContextMenuItem
            icon={Trash2}
            label={t("delete")}
            testId="conversation-message-delete"
            destructive
            onClick={() => { menu.closeContextMenu(); onDelete(); }}
          />
        )}
      </ContextMenu>
      {sourceOpen && (
        <ViewSourceDialog
          isOpen
          onClose={() => setSourceTarget(null)}
          blobId={sourceTarget.blobId}
          client={source.client}
          accountId={source.accountId}
          onDownload={() => void exportEmail(email, undefined, source)}
        />
      )}
    </>
  );
}
