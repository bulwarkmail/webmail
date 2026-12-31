"use client";

import { PenSquare, Trash2 } from "@/components/icons";
import { discardWithUndo } from "@/lib/compose/draft-close-toast";
import { type ComposerDraftData } from "@/components/email/email-composer";
import { type ComposerMode } from "@/components/mail/use-composer-session";
import { type useTranslations } from "next-intl";

export interface ContinueDraftBannerProps {
  handleDiscardDraft: (draftId: string, draft?: { accountId?: string | undefined; localAccountId?: string | undefined; blobId?: string } | undefined) => Promise<void>;
  pendingDraft: ComposerDraftData | null;
  revealComposer: (mode?: ComposerMode | undefined) => void;
  setPendingDraft: React.Dispatch<React.SetStateAction<ComposerDraftData | null>>;
  /** Undo after the bin: the draft is offered again. */
  offerDraft: (draft: ComposerDraftData) => void;
  /** An open composer has its draft itself. */
  showComposer: boolean;
  t: ReturnType<typeof useTranslations>;
  tComposeUx: ReturnType<typeof useTranslations<"compose_ux">>;
}

/**
 * Whether there is something to continue: a saved draft, or text the server
 * doesn't have yet. A composer closed untouched leaves neither.
 */
export function hasDraftToContinue(draft: ComposerDraftData): boolean {
  if (draft.draftId || draft.unsaved) return true;
  if (draft.unedited) return false;
  return [draft.to, draft.cc, draft.bcc, draft.subject, draft.body].some((field) => !!field?.trim());
}

/** The banner of a minimised draft over the reading pane, or over the list where that pane is hidden: continue it, or delete it. */
export function renderContinueDraftBanner({
  handleDiscardDraft, offerDraft, pendingDraft, revealComposer, setPendingDraft, showComposer, t, tComposeUx,
}: ContinueDraftBannerProps) {
  return (
    <>
      {/* Pending draft banner */}
      {pendingDraft && !showComposer && hasDraftToContinue(pendingDraft) && (
        // A row of its own at the top of the window, beside the window's
        // controls in the desktop app: they get room, so the bin stays clear of them.
        <div data-notice-bar="" className="flex items-center bg-primary/10 border-b border-primary/20" data-testid="continue-draft-bar" data-window-top-row="">
          <button
            onClick={() => {
              revealComposer();
            }}
            className="flex flex-1 min-w-0 items-center gap-3 ps-4 pe-2 py-2.5 hover:bg-primary/15 transition-colors cursor-pointer text-start"
          >
            <PenSquare className="w-4 h-4 text-primary shrink-0" />
            <div className="flex-1 min-w-0">
              <span className="text-sm font-medium text-foreground">{t('email_composer.continue_draft')}</span>
              {pendingDraft.subject && (
                <span className="text-xs text-muted-foreground ms-2 truncate">{pendingDraft.subject}</span>
              )}
            </div>
          </button>
          {/* Its own button, so the keyboard reaches it. Deletes the saved
              draft too, with Undo instead of a question. Not one older than
              the text here: that stays in Drafts, and the notice says so. */}
          <button
            type="button"
            aria-label={tComposeUx('discard_draft')}
            title={tComposeUx('discard_draft')}
            data-testid="continue-draft-discard"
            onClick={() => {
              const draft = pendingDraft;
              const olderStays = !!draft.unsaved && !!draft.draftId;
              setPendingDraft(null);
              discardWithUndo(() => {
                if (draft.draftId && !olderStays) void handleDiscardDraft(draft.draftId, { accountId: draft.draftAccountId, localAccountId: draft.draftLocalAccountId, blobId: draft.draftBlobId });
              }, { discarded: tComposeUx(olderStays ? 'changes_discarded' : 'draft_discarded'), undo: tComposeUx('undo') }, () => offerDraft(draft));
            }}
            data-button="ghost"
            data-button-size="icon-sm"
            className="grid h-9 w-9 shrink-0 place-items-center me-2 rounded-md text-muted-foreground hover:text-foreground hover:bg-primary/15 transition-colors"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      )}
    </>
  );
}
