"use client";

import { useState, useRef, useCallback, useMemo } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { AlertTriangle, CheckCircle, Loader2, AlertCircle } from "@/components/icons";
import { DIALOG_FOOTER_QUESTION, useDiscardChanges } from "@/components/settings/use-discard-changes";
import { parseScript } from "@/lib/sieve/parser";

/** Rules made in the visual builder (not external or opaque blocks). */
function hasVisualRules(script: string): boolean {
  const parsed = parseScript(script);
  return !parsed.isOpaque && parsed.rules.some((r) => !r.origin || r.origin === "bulwark");
}

interface SieveEditorModalProps {
  content: string;
  /** A save was refused, because the script on the server is this one by now. A new object for each refusal. */
  conflict?: { script: string } | null;
  /** The user has seen the script of the conflict: what is saved next may replace it. */
  onCurrentShown?: () => void;
  /** Null when the reply could not be checked and the save must wait. */
  checkReply?: (content: string) => Promise<boolean | null>;
  onSave: (content: string) => void;
  onClose: () => void;
  onValidate: (content: string) => Promise<{ isValid: boolean; errors?: string[] }>;
}

export function SieveEditorModal({
  content,
  conflict = null,
  onCurrentShown,
  checkReply,
  onSave,
  onClose,
  onValidate,
}: SieveEditorModalProps) {
  const t = useTranslations("settings.filters.sieve_editor");
  const tSettings = useTranslations("settings");
  const tConflict = useTranslations("offlineConflicts");
  const [script, setScript] = useState(content);
  const [isValidating, setIsValidating] = useState(false);
  const [validationResult, setValidationResult] = useState<{
    isValid: boolean;
    errors?: string[];
  } | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // After a refused save the editor switches between what was typed and the
  // current script. The texts not shown wait here, with what was edited in
  // them; there are two typed ones when the current script was edited and
  // then refused as well.
  const [knownConflict, setKnownConflict] = useState(conflict);
  const [shownIsMine, setShownIsMine] = useState(true);
  const [waiting, setWaiting] = useState<Array<{ text: string; isMine: boolean }>>([]);
  if (conflict !== knownConflict) {
    setKnownConflict(conflict);
    // Refused again over the same script: what waits here stays.
    if (conflict && conflict.script !== knownConflict?.script) {
      const mine = waiting.filter((w) => w.isMine);
      if (!shownIsMine && script === knownConflict?.script && mine.length > 0) setScript(mine.shift()!.text);
      setShownIsMine(true);
      setWaiting([...mine, { text: conflict.script, isMine: false }]);
    }
  }
  const currentWaits = waiting.some((w) => !w.isMine);
  const show = (isMine: boolean) => {
    const next = waiting.find((w) => w.isMine === isMine);
    if (!next) return;
    if (!isMine) onCurrentShown?.();
    setWaiting([...waiting.filter((w) => w !== next), { text: script, isMine: shownIsMine }]);
    setShownIsMine(isMine);
    setScript(next.text);
    setValidationResult(null);
  };

  const dirty = script !== content || waiting.some((w) => w.text !== content);
  const { confirmDiscard, askInRow, buttonRow } = useDiscardChanges(script);
  // Escape, the X, Cancel, a click outside: an edited script is only dropped
  // when the user says so.
  const requestClose = useCallback(async () => {
    if (await confirmDiscard(dirty)) onClose();
  }, [confirmDiscard, dirty, onClose]);

  const lines = script.split("\n");

  const handleValidate = useCallback(async () => {
    setIsValidating(true);
    setValidationResult(null);
    try {
      const result = await onValidate(script);
      setValidationResult(result);
    } catch {
      setValidationResult({ isValid: false, errors: [t("validation_failed")] });
    } finally {
      setIsValidating(false);
    }
  }, [script, onValidate, t]);

  const [checking, setChecking] = useState(false);
  const startsWithVisualRules = useMemo(() => hasVisualRules(content), [content]);
  const handleSave = useCallback(async () => {
    const remove = !script.trim();
    const overwrite = startsWithVisualRules && !hasVisualRules(script);
    let stopsReply = false;
    if (checkReply) {
      setChecking(true);
      const stops = await checkReply(script);
      setChecking(false);
      if (stops === null || textareaRef.current?.value !== script.replace(/\r\n?/g, "\n")) return;
      stopsReply = stops;
    }
    if (remove || overwrite || stopsReply) {
      const warning = remove ? tSettings("filters.reset_warning") : overwrite && t("overwrite_message");
      const reply = stopsReply && (remove ? tSettings("filters.reset_reply_off") : t("reply_off"));
      const ok = await askInRow({
        title: remove ? tSettings("filters.reset_title") : overwrite ? t("overwrite_title") : undefined,
        message: [warning, reply].filter(Boolean).join(" "),
        confirmText: remove ? tSettings("filters.confirm_reset") : t("save"),
        cancelText: tSettings("keep_editing"),
        variant: "destructive",
      });
      if (!ok) return;
    }
    onSave(script);
  }, [startsWithVisualRules, script, checkReply, askInRow, t, tSettings, onSave]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const textarea = e.currentTarget;
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      setScript(script.substring(0, start) + "  " + script.substring(end));
      requestAnimationFrame(() => {
        textarea.selectionStart = textarea.selectionEnd = start + 2;
      });
    }
  };

  return (
    <Dialog
      isOpen
      onClose={() => void requestClose()}
      title={t("title")}
      size="lg"
      className="max-w-4xl max-h-[90vh]"
      bodyClassName="flex flex-col"
      initialFocus={textareaRef}
      footer={buttonRow(
        <>
          <Button
            variant="outline"
            onClick={handleValidate}
            disabled={isValidating || !script.trim()}
            className="me-auto"
          >
            {isValidating ? (
              <>
                <Loader2 className="w-4 h-4 me-2 animate-spin" />
                {t("validating")}
              </>
            ) : (
              t("validate")
            )}
          </Button>
          <Button variant="outline" onClick={() => void requestClose()}>
            {t("cancel")}
          </Button>
          {/* A script that was emptied can be saved: that removes it. */}
          <Button onClick={() => void handleSave()} disabled={checking || (!script.trim() && !content.trim())}>
            {t("save")}
          </Button>
        </>,
        DIALOG_FOOTER_QUESTION,
      )}
    >
        <div className="pt-4 flex-1 min-h-0 flex flex-col space-y-4">
          <div className="flex items-start gap-2 p-3 rounded-md bg-warning/10 border border-warning/20 text-sm text-warning">
            <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
            <p>{t("warning")}</p>
          </div>

          {/* Code runs from left to right in every language. The whole box
              scrolls, so the numbers go along with the text. */}
          <div dir="ltr" className="flex-1 min-h-[16rem] h-[50vh] border border-border rounded-md overflow-y-auto">
            <div className="relative min-h-full py-2 font-mono text-sm pointer-coarse:text-[length:max(16px,1rem)] leading-[1.5rem]">
              <div className="absolute inset-y-0 left-0 w-10 bg-muted border-r border-border" aria-hidden="true" />
              {/* The text once more, unseen and wrapped as in the field above
                  it: each number stands at the first row of its line. */}
              <div aria-hidden="true" className="select-none">
                {lines.map((line, i) => (
                  <div key={i} className="relative flex">
                    <span className="w-10 flex-shrink-0 pr-2 text-right font-sans text-xs leading-[1.5rem] text-muted-foreground">{i + 1}</span>
                    <span className="min-h-[1.5rem] min-w-0 flex-1 px-2 whitespace-pre-wrap break-words invisible">{line}</span>
                  </div>
                ))}
              </div>
              <textarea
                ref={textareaRef}
                value={script}
                onChange={(e) => {
                  setScript(e.target.value);
                  setValidationResult(null);
                }}
                onKeyDown={handleKeyDown}
                className="absolute inset-y-0 left-10 right-0 w-[calc(100%-2.5rem)] h-full overflow-hidden bg-transparent text-foreground p-2 resize-none focus:outline-none whitespace-pre-wrap break-words"
                spellCheck={false}
                aria-label={t("script_content")}
              />
            </div>
          </div>

          {waiting.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <p role="alert" className="me-auto">{currentWaits ? tConflict("changed") : null}</p>
              {waiting.some((w) => w.isMine) && (
                <Button variant="outline" size="sm" onClick={() => show(true)}>
                  {t("show_mine")}
                </Button>
              )}
              {currentWaits && (
                <Button variant="outline" size="sm" onClick={() => show(false)}>
                  {t("show_current")}
                </Button>
              )}
            </div>
          )}

          {validationResult && (
            <div
              className={`flex items-start gap-2 p-3 rounded-md text-sm ${
                validationResult.isValid
                  ? "bg-success/10 border border-success/20 text-success"
                  : "bg-destructive/10 border border-destructive/20 text-destructive"
              }`}
            >
              {validationResult.isValid ? (
                <>
                  <CheckCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                  <p>{t("valid")}</p>
                </>
              ) : (
                <>
                  <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                  <div>
                    <p className="font-medium">{t("invalid")}</p>
                    {validationResult.errors?.map((err, i) => (
                      <p key={i} className="mt-1 font-mono text-xs">
                        {err}
                      </p>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </div>

    </Dialog>
  );
}
