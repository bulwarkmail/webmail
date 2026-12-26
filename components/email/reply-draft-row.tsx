"use client";

import { useTranslations } from "next-intl";
import { FilePen, Pencil, Trash2 } from "@/components/icons";

export interface ReplyDraft {
  preview?: string;
  onEdit: () => void;
  onDiscard: () => void;
}

const ACTION_CLASS = "grid place-items-center w-10 h-10 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-colors";

/**
 * A reply already started, as a row of the conversation: its line, padding and icon
 * column are those of a folded message (MvConversationCard), its buttons those of an
 * unfolded one. A click on the row opens it.
 */
export function ReplyDraftRow({ draft }: { draft: ReplyDraft }) {
  const t = useTranslations("email_viewer");
  const tList = useTranslations("email_list");
  const tComposer = useTranslations("email_composer");
  return (
    // Over the line under the conversation's later messages, where there is one.
    <div className="relative -mt-px flex items-center border-y border-border bg-background hover:bg-[color-mix(in_oklab,var(--color-muted)_40%,var(--color-background))] transition-colors">
      <button type="button" onClick={draft.onEdit} data-testid="reply-draft-open" className="flex flex-1 min-w-0 items-center gap-4 py-3 ps-6 text-start">
        <span className="grid w-10 h-10 shrink-0 place-items-center text-muted-foreground">
          <FilePen className="w-5 h-5" />
        </span>
        <span className="flex min-w-0 flex-1 items-baseline gap-2 text-sm">
          <span className="shrink-0">{tList("draft")}</span>
          <span dir="auto" className="min-w-0 flex-1 truncate text-start text-muted-foreground">{draft.preview}</span>
        </span>
      </button>
      <span className="flex shrink-0 items-center gap-1 ps-2 pe-4">
        <button type="button" onClick={draft.onEdit} title={t("edit_draft")} aria-label={t("edit_draft")} data-testid="reply-draft-edit" className={ACTION_CLASS}>
          <Pencil className="w-5 h-5" />
        </button>
        <button type="button" onClick={draft.onDiscard} title={tComposer("discard")} aria-label={tComposer("discard")} data-testid="reply-draft-discard" className={ACTION_CLASS}>
          <Trash2 className="w-5 h-5" />
        </button>
      </span>
    </div>
  );
}
