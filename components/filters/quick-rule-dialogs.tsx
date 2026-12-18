"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { RuleEditor } from "@/components/filters/rule-editor";
import { NOT_RECEIVED, previewRule } from "@/lib/filters/rule-preview";
import { localizeMailboxName } from "@/lib/mailbox-label";
import { PromptDialog } from "@/components/ui/prompt-dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { AnchoredPopover, useIsPhoneViewport } from "@/components/ui/anchored-popover";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { X } from "@/components/icons";
import { useQuickRuleText } from "@/components/email/rules-menu";
import { useQuickRuleStore } from "@/stores/quick-rule-store";
import { readAccountFilters } from "@/lib/filters/account-filters";
import { forwardsAround, inRunOrder } from "@/lib/filters/forward-limit";
import { createFolderAndRunPreset, saveEditorRule } from "@/lib/filters/quick-rule-flow";
import { supportsPeriods } from "@/lib/sieve/period";
import { supportsRegex } from "@/lib/sieve/regex";

/**
 * Draws what a rule made from a message opens: the rule editor ("Create
 * rule…", or "Edit rule" from a toast) and the folder-name prompt of "New
 * folder…", and the Trash question of "Run rules" on a folder. Mounted by
 * QuickRuleHost while one of them is open.
 */
export function QuickRuleDialogs() {
  const text = useQuickRuleText();
  const tFolderMenu = useTranslations("mailbox_context_menu");
  // The dialog's title without the menu item's "…" (mail-29).
  const tFolderTitle = useTranslations("mail_list_extra");
  const editor = useQuickRuleStore((s) => s.editor);
  const newFolder = useQuickRuleStore((s) => s.newFolder);
  const closeEditor = useQuickRuleStore((s) => s.closeEditor);
  const closeNewFolder = useQuickRuleStore((s) => s.closeNewFolder);
  const trashQuestion = useQuickRuleStore((s) => s.trashQuestion);
  const answerTrash = useQuickRuleStore((s) => s.answerTrash);
  const tFilters = useTranslations("settings.filters");
  const tDelete = useTranslations("settings.email_behavior.delete_action");
  const tSidebar = useTranslations("sidebar");
  const tCommon = useTranslations("common");
  const tConfirm = useTranslations("confirm_dialog");
  const isMobile = useIsPhoneViewport();
  const [newFolderName, setNewFolderName] = useState("");
  useEffect(() => {
    if (newFolder) setNewFolderName("");
  }, [newFolder]);
  // "New mail and <folder>" is offered for the message's folder, unless that
  // is one whose mail a rule never sorts (Sent, Drafts, Trash, Spam).
  const sourceFolder = editor?.target.mailboxes.find((m) => m.id === editor.sourceMailboxId);

  // Where the rule runs among the account's rules, for the server's redirect
  // limit: "Create rule…" puts it first, an edit keeps it in place (one no
  // longer there goes first again), and the out of office forwarding runs
  // ahead of them all. See lib/filters/forward-limit.ts.
  const [forwards, setForwards] = useState({ before: 0, after: 0 });
  useEffect(() => {
    setForwards({ before: 0, after: 0 });
    if (!editor) return;
    let current = true;
    readAccountFilters(editor.target.client, editor.target.sieveAccountId)
      .then(({ parsed }) => {
        if (!current || parsed.isOpaque) return;
        const runOrder = inRunOrder(parsed.rules, parsed.vacationForward);
        const index = editor.mode === "edit" ? parsed.rules.findIndex((r) => r.id === editor.rule.id) : -1;
        setForwards(forwardsAround(runOrder, runOrder.length - parsed.rules.length + Math.max(index, 0), index >= 0));
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [editor]);

  return (
    <>
      {editor && (
        <RuleEditor
          key={`${editor.mode}:${editor.rule.id}`}
          previewMatches={(r, o) => previewRule(editor.target, r, { ...o, folderId: editor.sourceMailboxId ?? undefined })}
          rule={editor.mode === "edit" ? editor.rule : undefined}
          initialRule={editor.mode === "prefill" ? editor.rule : undefined}
          suggestions={editor.suggestions}
          offerApplyToExisting={editor.mode === "prefill"}
          applyExistingFolder={sourceFolder && !NOT_RECEIVED.has(sourceFolder.role ?? "")
            ? localizeMailboxName(sourceFolder.role, sourceFolder.name, (k) => tSidebar(`mailboxes.${k}`))
            : undefined}
          mailboxes={editor.target.mailboxes}
          maxRedirects={editor.target.client.getSieveCapabilities(editor.target.sieveAccountId)?.maxNumberRedirects}
          forwardsBefore={forwards.before}
          forwardsAfter={forwards.after}
          periodsSupported={supportsPeriods(editor.target.client.getSieveCapabilities(editor.target.sieveAccountId)?.sieveExtensions)}
          regexSupported={supportsRegex(editor.target.client.getSieveCapabilities(editor.target.sieveAccountId)?.sieveExtensions)}
          onSave={(rule, options) => {
            closeEditor();
            void saveEditorRule(editor, rule, options?.applyTo ?? "new", text);
          }}
          onClose={closeEditor}
        />
      )}
      {newFolder && newFolder.anchorRect && !isMobile ? (
        <AnchoredPopover
          anchorRect={newFolder.anchorRect}
          onClose={closeNewFolder}
          label={tFolderTitle("new_folder_title")}
          width={296}
          align="start"
          testId="quick-rule-new-folder-popover"
        >
          <div className="flex items-center justify-between gap-2 px-3 pt-2.5 pb-2 border-b border-border">
            <span className="text-xs font-semibold text-foreground">{tFolderTitle("new_folder_title")}</span>
            <button
              type="button"
              onClick={closeNewFolder}
              aria-label={tCommon("close")}
              className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const request = newFolder;
              const name = newFolderName;
              closeNewFolder();
              if (request && name.trim()) void createFolderAndRunPreset(request, name, text);
            }}
            className="p-3 space-y-2.5"
          >
            <p className="text-xs text-muted-foreground">{tFolderMenu("prompt_new_folder")}</p>
            <Input
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder={tFolderMenu("placeholder_folder_name")}
              className="h-8 text-xs"
              autoFocus
            />
            <div className="flex items-center justify-end gap-2 pt-0.5">
              <Button type="button" variant="outline" size="sm" onClick={closeNewFolder}>
                {tConfirm("cancel")}
              </Button>
              <Button type="submit" size="sm" disabled={!newFolderName.trim()}>
                {tConfirm("confirm")}
              </Button>
            </div>
          </form>
        </AnchoredPopover>
      ) : (
        <PromptDialog
          isOpen={!!newFolder}
          onClose={closeNewFolder}
          onSubmit={(name) => {
            const request = newFolder;
            closeNewFolder();
            if (request && name.trim()) void createFolderAndRunPreset(request, name, text);
          }}
          title={tFolderTitle("new_folder_title")}
          message={tFolderMenu("prompt_new_folder")}
          placeholder={tFolderMenu("placeholder_folder_name")}
        />
      )}
      <ConfirmDialog
        isOpen={!!trashQuestion}
        onClose={() => answerTrash(false)}
        onConfirm={() => answerTrash(true)}
        title={tFilters("editor.trash_title")}
        message={tFilters("editor.trash_confirm", { count: trashQuestion?.count ?? 0 })}
        confirmText={tDelete("trash")}
        cancelText={tFilters("cancel")}
        variant="destructive"
      />
    </>
  );
}
