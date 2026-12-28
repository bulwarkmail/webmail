"use client";

import { createContext, useContext, useEffect, useLayoutEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Folder } from "@/components/icons";
import { InlineNameField } from "@/components/ui/inline-name-field";
import { PromptDialog } from "@/components/ui/prompt-dialog";
import type { Mailbox } from "@/lib/jmap/types";
import { localizeMailboxName } from "@/lib/mailbox-label";
import { toast } from "@/stores/toast-store";
import { sidebarIconStart } from "./sidebar-look";

/** A folder to make, under `parentId` or at the top of an account (`accountId`: a shared one's), or to rename. */
export type FolderNamingRequest =
  | { kind: "create"; parentId?: string; accountId?: string }
  | { kind: "rename"; mailboxId: string; name: string; targetLoginId?: string; section?: "unread" | "recent" };

/** A folder being named in the folder list. */
export interface FolderNaming {
  request: FolderNamingRequest;
  /** What a screen reader calls the field: names the parent. */
  label: string;
  placeholder: string;
  validate: (name: string) => string | null;
  /** Resolves with why it couldn't be saved, or null. */
  onSave: (name: string) => Promise<string | null>;
  onClose: () => void;
  /** Whether the folder list shows the field (FolderNameFallback). */
  placed: { current: boolean };
}

/** The folder being named, for the folder list to draw the field where the folder is or will be. */
export const FolderNamingContext = createContext<FolderNaming | null>(null);
export const useFolderNaming = () => useContext(FolderNamingContext);

const accountOf = (mailbox: Mailbox) => (mailbox.isShared ? mailbox.accountId ?? null : null);

/** The folder the new or renamed one is in, and its account: null for the user's own. */
function whereNamed(request: FolderNamingRequest, mailboxes: Mailbox[]): { parentId: string | null; account: string | null } {
  if (request.kind === "create" && !request.parentId) return { parentId: null, account: request.accountId ?? null };
  const id = request.kind === "rename" ? request.mailboxId : request.parentId;
  const folder = mailboxes.find((mb) => mb.id === id);
  if (!folder) return { parentId: null, account: null };
  return { parentId: (request.kind === "rename" ? folder.parentId : folder.id) ?? null, account: accountOf(folder) };
}

/** Whether another folder beside it has that name: the server takes a name once per folder. */
export function folderNameTaken(name: string, request: FolderNamingRequest, mailboxes: Mailbox[]): boolean {
  const { parentId, account } = whereNamed(request, mailboxes);
  const own = request.kind === "rename" ? request.mailboxId : null;
  return mailboxes.some((mb) => mb.id !== own && mb.name === name && (mb.parentId ?? null) === parentId && accountOf(mb) === account);
}

export function folderNamingLabel(request: FolderNamingRequest, mailboxes: Mailbox[], t: (key: string, values?: Record<string, string>) => string): string {
  if (request.kind === "rename") return t("mailbox_context_menu.name_rename", { name: request.name });
  const parent = request.parentId ? mailboxes.find((mb) => mb.id === request.parentId) : undefined;
  const place = parent
    ? localizeMailboxName(parent.role, parent.name, (k) => t(`sidebar.mailboxes.${k}`))
    : request.accountId && mailboxes.find((mb) => mb.accountId === request.accountId)?.accountName;
  return place ? t("mailbox_context_menu.name_in", { parent: place }) : t("mail_list_extra.new_folder_title");
}

/** The name field, `depth` deep in the folder list. */
export function FolderNameField({ naming, depth, icon }: { naming: FolderNaming; depth: number; icon?: React.ReactNode }) {
  const { request, placed } = naming;
  useLayoutEffect(() => {
    placed.current = true;
    return () => { placed.current = false; };
  }, [placed]);
  // The row it renamed, or the folder the new one is in.
  const rowId = request.kind === "rename" ? request.mailboxId : request.parentId;
  return (
    <InlineNameField
      label={naming.label}
      placeholder={naming.placeholder}
      defaultValue={request.kind === "rename" ? request.name : ""}
      validate={naming.validate}
      onSave={naming.onSave}
      onClose={naming.onClose}
      icon={icon ?? <Folder className="size-4 text-foreground/80" />}
      indent={sidebarIconStart(depth)}
      returnFocusTo={rowId ? () => {
        const escapedId = CSS.escape(rowId);
        if (request.kind === "rename" && request.section) {
          const sectionEl = document.querySelector(`[data-folder-section="${request.section}"]`);
          const selector = request.targetLoginId
            ? `[data-mailbox-id="${escapedId}"][data-folder-login="${CSS.escape(request.targetLoginId)}"] > button`
            : `[data-mailbox-id="${escapedId}"] > button`;
          const hit = sectionEl?.querySelector<HTMLElement>(selector);
          if (hit) return hit;
        }
        const buttons = Array.from(document.querySelectorAll<HTMLElement>(`[data-mailbox-id="${escapedId}"] > button`));
        return buttons.find((el) => !el.closest('[data-other-login]') && !el.closest('[data-folder-section]'))
          ?? buttons.find((el) => !el.closest('[data-other-login]'));
      } : undefined}
      testId="folder-name-field"
    />
  );
}

/** The field for a new folder at the top of an account: the user's own, or a shared one's. */
export function newRootFolderField(naming: FolderNaming | null, accountId?: string, depth = 0) {
  if (naming?.request.kind !== "create" || naming.request.parentId || naming.request.accountId !== accountId) return null;
  return <FolderNameField naming={naming} depth={depth} />;
}

/** Asks for the name in a dialog where the folder list isn't on screen: a folder's own tab, a list without the folder. */
export function FolderNameFallback({ naming }: { naming: FolderNaming }) {
  const t = useTranslations("mailbox_context_menu");
  const [unplaced, setUnplaced] = useState(false);
  const { request, placed } = naming;
  useEffect(() => {
    setUnplaced(false);
    // The folder list unfolds first, in the same frame.
    const frame = requestAnimationFrame(() => setUnplaced(!placed.current));
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per request
  }, [request]);
  if (!unplaced) return null;
  const rename = request.kind === "rename";
  return (
    <PromptDialog
      isOpen
      title={naming.label}
      placeholder={naming.placeholder}
      defaultValue={request.kind === "rename" ? request.name : ""}
      confirmText={t(rename ? "rename_confirm" : "create")}
      validate={naming.validate}
      onSubmit={(name) => void naming.onSave(name).then((reason) => { if (reason) toast.error(reason); })}
      onClose={naming.onClose}
    />
  );
}
