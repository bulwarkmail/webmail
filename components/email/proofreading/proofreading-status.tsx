"use client";

// The proofreading control in the composer's toolbar: "3 issues", or why
// nothing is checked (off, paused for a signed or encrypted message, the
// checker is unavailable). It opens a panel with:
// - the switch for this message, or "Required by your organisation";
// - what is sent where, before the user turns proofreading on;
// - every issue, each a button: in the rich editor it selects the word and
//   opens its popup, in the plain-text composer it shows the suggestions in
//   place (a textarea can't underline).
// The count is read out politely when it settles, never each underline.

import { useEffect, useId, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { AlertTriangle, ArrowRight, Loader2, Lock, SpellCheck } from "@/components/icons";
import { useOutsidePress } from "@/hooks/use-dismiss";
import { ToggleSwitch } from "@/components/settings/settings-section";
import { announce } from "@/lib/announce";
import { cn } from "@/lib/cn";
import { useSettingsStore } from "@/stores/settings-store";
import { formatShortcutCombo } from "@/lib/shortcut-keys";
import type { Proofreading } from "./use-proofreading";
import { IssueActions, KIND_DOT, issueListLabel } from "./issue-actions";
import { issueNavigationKey } from "./text-check-extension";
import { useComposerBarLabels } from "../composer-bar-labels";
import { useAdminProofreadingNotice } from "./proofreading-notice";

interface Props {
  proofreading: Proofreading;
  plainTextMode: boolean;
}

export const NEXT_ISSUE_KEYS = "Mod + '";
export const PREVIOUS_ISSUE_KEYS = "Mod + ;";

export function ProofreadingStatus({ proofreading, plainTextMode }: Props) {
  const t = useTranslations("proofreading");
  const { status, issues, panel, setPanel } = proofreading;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const open = panel !== null;
  const bar = useComposerBarLabels();

  // The count, read out when it settles; not "no issues" on opening a message.
  const lastCount = useRef<number | null>(null);
  useEffect(() => {
    if (!status.on || status.paused || status.checking) return;
    if (lastCount.current === status.count) return;
    const first = lastCount.current === null;
    lastCount.current = status.count;
    if (first && status.count === 0) return;
    announce(t("announce_count", { count: status.count }), { key: "proofreading-count", debounceMs: 1500 });
  }, [status.on, status.paused, status.checking, status.count, t]);

  // Opening the panel from the keyboard focuses the issue asked for, or the first control.
  useEffect(() => {
    if (!panel) return;
    const root = panelRef.current;
    if (!root) return;
    const target = panel.focusKey
      ? root.querySelector<HTMLElement>(`[data-issue-key="${CSS.escape(panel.focusKey)}"]`)
      : null;
    (target ?? root.querySelector<HTMLElement>("button, [href], [tabindex]:not([tabindex='-1'])"))?.focus();
  }, [panel]);

  // A click outside closes the panel.
  useOutsidePress(open, [panelRef, buttonRef], () => setPanel(null), { capture: true });

  if (!status.available) return null;

  let icon = <SpellCheck className="h-4 w-4" aria-hidden="true" />;
  let label: string;
  let tone = "text-muted-foreground";
  if (!status.on) {
    label = t("status.off");
  } else if (status.paused) {
    icon = <Lock className="h-4 w-4" aria-hidden="true" />;
    label = t("status.paused");
  } else if (status.trouble) {
    icon = <AlertTriangle className="h-4 w-4" aria-hidden="true" />;
    label = status.trouble.status === "paused" ? t("status.rate_limited") : t("status.unavailable");
  } else if (status.checking && status.count === 0) {
    icon = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />;
    label = t("status.checking");
  } else {
    label = t("status.issues", { count: status.count });
    if (status.count > 0) tone = "text-foreground";
  }

  const close = (refocus: boolean) => {
    // Opened from the text (next/previous issue in plain text): back there.
    const fromText = panel?.focusKey != null;
    setPanel(null);
    if (!refocus) return;
    if (fromText) proofreading.closePopup(true);
    else buttonRef.current?.focus();
  };
  const focusFirst = () => requestAnimationFrame(() => {
    panelRef.current?.querySelector<HTMLElement>("button, [href], [tabindex]:not([tabindex='-1'])")?.focus();
  });

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        type="button"
        data-testid="proofreading-status"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={`${label}, ${t("status.title")}`}
        title={t("status.title")}
        onClick={() => setPanel(open ? null : { focusKey: null })}
        className={cn(
          "inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs transition-colors hover:bg-muted",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:h-10 pointer-coarse:min-h-11",
          tone,
        )}
      >
        {icon}
        {/* In a narrow composer the words run over Discard; the count still shows. */}
        <span className={cn(bar.label, "whitespace-nowrap")}>{label}</span>
        {status.on && !status.paused && !status.trouble && status.count > 0 && (
          <span className={cn(bar.count, "tabular-nums")}>{status.count}</span>
        )}
      </button>
      {open && (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label={t("panel.title")}
          data-testid="proofreading-panel"
          className="absolute bottom-full start-0 z-50 mb-1 flex max-h-[60vh] w-80 max-w-[calc(100vw-2rem)] flex-col gap-3 overflow-y-auto rounded-md border border-border bg-popover p-3 text-popover-foreground shadow-lg max-md:fixed max-md:inset-x-2 max-md:bottom-20 max-md:w-auto max-md:max-w-none"
          onKeyDown={(e) => {
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); return; }
            const dir = issueNavigationKey(e.nativeEvent);
            if (dir) { e.preventDefault(); proofreading.navigate(dir); }
          }}
        >
          <PanelBody proofreading={proofreading} plainTextMode={plainTextMode} issues={issues} onDone={() => close(false)} focusFirst={focusFirst} />
        </div>
      )}
    </div>
  );
}

function PanelBody({ proofreading, plainTextMode, issues, onDone, focusFirst }: Props & { issues: Proofreading["issues"]; onDone: () => void; focusFirst: () => void }) {
  const t = useTranslations("proofreading");
  const locale = useLocale();
  const { status, composerOn, setComposerOn } = proofreading;
  const updateSetting = useSettingsStore((s) => s.updateSetting);
  const noticeSeen = useSettingsStore((s) => s.proofreadingNoticeSeen);
  const adminNotice = useAdminProofreadingNotice();
  // A suggestion that could not go in. Said here, as its issue may be gone from the list.
  const [textChanged, setTextChanged] = useState(false);
  const checkers =(status.on ? status.activePlugins : status.availablePlugins);
  const names = new Intl.ListFormat(locale, { type: "conjunction" }).format(checkers.map((c) => c.label));

  const turnOn = () => {
    updateSetting("proofreading", true);
    updateSetting("proofreadingNoticeSeen", { ...noticeSeen, ...Object.fromEntries(checkers.map((c) => [c.pluginId, true])) });
    if (!composerOn) setComposerOn(true);
    // The button goes away: the focus goes to the panel's first control.
    focusFirst();
  };

  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">{t("panel.title")}</h2>
        {status.forced ? (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <Lock className="h-3 w-3" aria-hidden="true" />
            {t("panel.required")}
          </span>
        ) : status.userOn ? (
          <label className="flex items-center gap-2 text-xs">
            <span>{t("panel.check_message")}</span>
            <ToggleSwitch checked={composerOn} onChange={setComposerOn} ariaLabel={t("panel.check_message")} testId="proofreading-composer-switch" />
          </label>
        ) : null}
      </div>

      {!status.userOn && !status.forced && (
        <div className="flex flex-col gap-2">
          {adminNotice
            ? <p dir="auto" className="whitespace-pre-line break-words text-sm text-muted-foreground">{adminNotice}</p>
            : <p className="text-sm text-muted-foreground">{t("panel.notice", { checkers: names })}</p>}
          <button
            type="button"
            data-testid="proofreading-turn-on"
            onClick={turnOn}
            className="self-start rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t("panel.turn_on")}
          </button>
        </div>
      )}

      {status.on && status.paused && (
        <p className="text-sm text-muted-foreground">
          {status.paused.reason === "unknown" ? t("panel.paused_unknown", { plugin: status.paused.pluginName }) : t("panel.paused_protected")}
        </p>
      )}

      {status.on && !status.paused && status.trouble && (
        <p className="text-sm text-muted-foreground" role="status">
          {t(status.trouble.status === "paused" ? "panel.rate_limited" : "panel.unavailable", { checker: status.trouble.label })}
          {status.trouble.message && <span className="block text-xs" dir="auto">{status.trouble.message}</span>}
        </p>
      )}

      {textChanged && <p className="text-xs text-destructive" role="alert">{t("popup.changed")}</p>}

      {status.on && !status.paused && (
        issues.length === 0 ? (
          !status.trouble && <p className="text-sm text-muted-foreground">{status.checking ? t("status.checking") : t("panel.no_issues")}</p>
        ) : (
          <ul aria-label={t("panel.list_label")} className="flex flex-col gap-1" data-testid="proofreading-issue-list">
            {issues.map((issue) => (
              <li key={issue.key}>
                {plainTextMode ? (
                  <PlainIssue issue={issue} proofreading={proofreading} onTextChanged={setTextChanged} focusFirst={focusFirst} />
                ) : (
                  <button
                    type="button"
                    data-issue-key={issue.key}
                    aria-label={issueListLabel(t, issue)}
                    onClick={() => { onDone(); proofreading.jumpTo(issue); }}
                    className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", KIND_DOT[issue.kind])} aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <bdi className="font-medium">{issue.annotation.text}</bdi>
                      {issue.annotation.replacements[0] && (
                        <> <ArrowRight className="inline w-3 h-3 align-[-0.125em]" aria-hidden="true" /> <bdi>{issue.annotation.replacements[0]}</bdi></>
                      )}
                      <span className="block truncate text-xs text-muted-foreground">
                        {t(`kind.${issue.kind}`)} · <span dir="auto">{issue.annotation.shortMessage ?? issue.annotation.message}</span>
                      </span>
                    </span>
                  </button>
                )}
              </li>
            ))}
          </ul>
        )
      )}

      {status.on && (
        <p className="text-xs text-muted-foreground">
          {t("panel.shortcuts", { next: formatShortcutCombo(NEXT_ISSUE_KEYS), previous: formatShortcutCombo(PREVIOUS_ISSUE_KEYS) })}
        </p>
      )}
    </>
  );
}

function PlainIssue({ issue, proofreading, onTextChanged, focusFirst }: {
  issue: Proofreading["issues"][number];
  proofreading: Proofreading;
  /** Whether a suggestion could not go in because the text is another one now. */
  onTextChanged: (changed: boolean) => void;
  focusFirst: () => void;
}) {
  const t = useTranslations("proofreading");
  const ref = useRef<HTMLDivElement>(null);
  // The card goes away with its issue: the focus moves to the next card, or
  // back to the text when it was the last.
  const thenFocusNext = (act: () => boolean | void) => {
    const card = ref.current?.closest("li");
    const next = (card?.nextElementSibling ?? card?.previousElementSibling)?.querySelector<HTMLElement>("[data-issue-key]");
    const failed = act() === false;
    onTextChanged(failed);
    requestAnimationFrame(() => {
      if (failed && ref.current?.isConnected) return;
      if (next?.isConnected) next.focus();
      else if (failed) focusFirst();
      else { proofreading.setPanel(null); proofreading.closePopup(true); }
    });
  };
  return (
    <div
      ref={ref}
      role="group"
      tabIndex={-1}
      data-issue-key={issue.key}
      aria-label={issueListLabel(t, issue)}
      className="rounded-md border border-border p-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <IssueActions
        issue={issue}
        showWord
        onApply={(i, r) => thenFocusNext(() => proofreading.apply(i, r))}
        onDismiss={(i, action) => thenFocusNext(() => proofreading.dismiss(i, action))}
      />
    </div>
  );
}
