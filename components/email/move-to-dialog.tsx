"use client";

import { useEffect, useMemo, useState, type RefObject } from "react";
import { useTranslations } from "next-intl";
import { create } from "zustand";
import { Dialog } from "@/components/ui/dialog";
import { AnchoredPopover, captureVisibleAnchorRect, useIsPhoneViewport, type PopoverAnchorRect } from "@/components/ui/anchored-popover";
import { isShown } from "@/lib/keyboard";
import { emailKeyFor } from "@/lib/thread-utils";
import { ROW_KEY_ATTR } from "./list-a11y";
import { X } from "@/components/icons";
import type { Email, Mailbox } from "@/lib/jmap/types";
import { registerAccountStore } from "@/lib/account-state-manager";
import { resolveMoveOwnerAccountId } from "@/lib/move-targets";
import { useMoveFolders, useMoveUnavailableHint } from "@/hooks/use-move-folders";
import { toast } from "@/stores/toast-store";
import { useEmailStore } from "@/stores/email-store";
import type { EmailStore } from "@/stores/email/types";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";
import { MoveFolderList, useMoveMenu } from "./move-target-list";

interface MoveDialogRequest {
  /** The messages to move. */
  emails: Email[];
  onMove: (mailboxId: string) => void;
  /**
   * The folders the asking Move menu listed, and the folder it was in, where
   * they aren't the host's: a Pro folder tab's reader files within its own
   * account, whatever Mail shows.
   */
  mailboxes?: Mailbox[];
  selectedMailbox?: string;
  /** With `mailboxes`: whose folders they are, when not the active login's. */
  heading?: string;
  /** The trigger, on a desktop. Without it, moveAnchor finds the place. */
  anchorRect?: PopoverAnchorRect | null;
  anchorRef?: RefObject<HTMLElement | null>;
}

interface MoveDialogState {
  request: MoveDialogRequest | null;
  /** Mounted hosts: without one, nothing offers the dialog. */
  hosts: number;
  open: (request: MoveDialogRequest) => void;
  close: () => void;
}

export const useMoveDialogStore = create<MoveDialogState>((set) => ({
  request: null,
  hosts: 0,
  open: (request) => set({ request }),
  close: () => set({ request: null }),
}));

// Messages and folders of the login that was active when it was asked for.
registerAccountStore("moveDialog", {
  clear: () => useMoveDialogStore.getState().close(),
});

/**
 * "Choose folder…" at the end of a long Move list: the dialog with the filter
 * field. Undefined where no dialog host is mounted.
 */
export function useChooseMoveFolder(): ((request: MoveDialogRequest) => void) | undefined {
  const hosts = useMoveDialogStore((s) => s.hosts);
  const open = useMoveDialogStore((s) => s.open);
  return hosts > 0 ? open : undefined;
}

/**
 * Where Move to… opens when a key, the palette or a menu asked for it: at the selection
 * bar for several messages, at the reader's Move button or toolbar for the open one, else
 * at the message's row. Null when none of them is on screen: the dialog then.
 */
function moveAnchor(emails: Email[]): PopoverAnchorRect | null {
  if (typeof document === "undefined" || emails.length === 0) return null;
  const selectors = [
    ...(emails.length > 1 ? ['[data-testid="batch-move"]', "[data-batch-bar]", '[data-testid="pane-batch-move"]'] : []),
    "[data-reader-move]", "[data-viewer-top-toolbar]", "[data-reader-header-actions]", "[data-conversation-header]",
    ...emails.map((email) => `[${ROW_KEY_ATTR}="${CSS.escape(emailKeyFor(email))}"]`),
    ...(emails.length > 1 ? ["[data-mv-list-toolbar]"] : []),
  ];
  for (const selector of selectors) {
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      // Behind an open message the list keeps its place, unseen.
      if (!isShown(el) || getComputedStyle(el).visibility === "hidden") continue;
      const rect = captureVisibleAnchorRect(el);
      if (rect) return rect;
    }
  }
  return null;
}

interface MoveToDialogProps {
  /** The messages to move; the dialog is open while there are some. */
  emails: Email[];
  mailboxes: Mailbox[];
  selectedMailbox: string;
  /** Whose folders `mailboxes` are, when not the active login's: shown above them. */
  heading?: string;
  onClose: () => void;
  onMove: (mailboxId: string) => void;
  anchorRect?: PopoverAnchorRect | null;
  anchorRef?: RefObject<HTMLElement | null>;
}

/**
 * Move to…: the same folders as the Move menus (lib/move-menu.ts), with a
 * filter field, beside what it moves; a dialog on phones. From the command palette, the Message menu and
 * "Choose folder…" in a long Move menu.
 */
export function MoveToDialog({ emails, mailboxes, selectedMailbox, heading, onClose, onMove, anchorRect: givenAnchor, anchorRef }: MoveToDialogProps) {
  const t = useTranslations("context_menu");
  const tCommon = useTranslations("common");
  const isMobile = useIsPhoneViewport();
  // Mounted as it opens: the place is taken once and the list stays there.
  const [foundAnchor] = useState(() => (givenAnchor ? null : moveAnchor(emails)));
  const anchorRect = givenAnchor ?? foundAnchor;
  const model = useMoveMenu(mailboxes, {
    currentMailboxId: selectedMailbox,
    ownerAccountId: resolveMoveOwnerAccountId(emails[0], mailboxes, selectedMailbox),
    emails,
    heading,
  });

  if (emails.length > 0 && anchorRect && !isMobile) {
    return (
      <AnchoredPopover
        anchorRect={anchorRect}
        anchorRef={anchorRef}
        onClose={onClose}
        label={t("move_to_dialog")}
        width={284}
        align="start"
        testId="move-dialog-popover"
      >
        <div className="flex items-center justify-between gap-2 px-3 pt-2.5 pb-2 border-b border-border">
          <span className="text-xs font-semibold text-foreground">{t("move_to_dialog")}</span>
          <button
            type="button"
            onClick={onClose}
            aria-label={tCommon("close")}
            className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
        <div role="menu" aria-label={t("move_to_dialog")} className="max-h-72 overflow-y-auto p-1.5" data-testid="move-dialog">
          <MoveFolderList
            variant="dialog"
            alwaysFilter
            model={model}
            onPick={(mailboxId) => {
              onClose();
              onMove(mailboxId);
            }}
          />
        </div>
      </AnchoredPopover>
    );
  }

  return (
    <Dialog isOpen={emails.length > 0} onClose={onClose} title={t("move_to_dialog")} bodyClassName="px-2" size="sm">
      <div role="menu" aria-label={t("move_to_dialog")} className="max-h-[60vh] overflow-y-auto" data-testid="move-dialog">
        <MoveFolderList
          variant="dialog"
          alwaysFilter
          model={model}
          onPick={(mailboxId) => {
            onClose();
            onMove(mailboxId);
          }}
        />
      </div>
    </Dialog>
  );
}

/**
 * Shows the dialog a Move menu asked for. Mounted once, where the mail is.
 * Without folders of its own, the request gets the folders of the login its
 * messages are in (moveFoldersFor); where there are none to offer (several
 * logins, or that login's list can't be had) it says why instead.
 */
export function MoveToDialogHost({ selectedMailbox }: { selectedMailbox: string }) {
  const request = useMoveDialogStore((s) => s.request);
  const close = useMoveDialogStore((s) => s.close);
  const tNotifications = useTranslations("notifications");
  const hint = useMoveUnavailableHint();
  const offered = useMoveFolders(request?.emails ?? NO_EMAILS);
  const refused = !!request && !request.mailboxes && !!offered.unavailable;
  // Messages without an account of their own are the open folder's, so the dialog goes with the
  // folder. A tab's reader brings its folders.
  const emailStore = useEmailStoreApi();
  const openFolder = useEmailStore(openFolderOf);
  const isSameFolder = useMemo(() => {
    if (!request || request.mailboxes || request.emails.every((email) => email.sourceAccountId)) return () => true;
    const asked = openFolderOf(emailStore.getState());
    return () => openFolderOf(emailStore.getState()) === asked;
  }, [request, emailStore]);
  useEffect(() => { if (request && !isSameFolder()) close(); }, [request, openFolder, isSameFolder, close]);
  useEffect(() => {
    useMoveDialogStore.setState((s) => ({ hosts: s.hosts + 1 }));
    return () => useMoveDialogStore.setState((s) => ({ hosts: s.hosts - 1, request: s.hosts <= 1 ? null : s.request }));
  }, []);
  const reason = offered.unavailable;
  useEffect(() => {
    if (!refused) return;
    toast.error(tNotifications("move_failed"), hint(reason));
    close();
    // Once per refused request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refused]);
  if (!request || refused) return null;
  return (
    <MoveToDialog
      emails={request.emails}
      mailboxes={request.mailboxes ?? offered.mailboxes}
      selectedMailbox={request.mailboxes ? request.selectedMailbox ?? "" : selectedMailbox}
      heading={request.mailboxes ? request.heading : offered.owner}
      onClose={close}
      onMove={(mailboxId) => { if (isSameFolder()) request.onMove(mailboxId); }}
      anchorRect={request.anchorRect}
      anchorRef={request.anchorRef}
    />
  );
}

const NO_EMAILS: Email[] = [];

/** The folder on screen, with the login browsed. */
const openFolderOf = (state: Pick<EmailStore, "viewingAccountId" | "selectedMailbox">) => JSON.stringify([state.viewingAccountId, state.selectedMailbox]);
