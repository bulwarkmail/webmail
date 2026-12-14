"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loader2 } from "@/components/icons";
import type { WebAppHandoffOutcome } from "@/stores/auth/types";

export interface WebAppCodeEntryProps {
  onSubmit: (code: string) => Promise<WebAppHandoffOutcome>;
  onCancel: () => void;
}

export function WebAppCodeEntry({ onSubmit, onCancel }: WebAppCodeEntryProps) {
  const t = useTranslations("login.web_app");
  const tError = useTranslations("login.error");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || expired || code.length !== 6) return;
    setBusy(true);
    setProblem(null);
    const outcome = await onSubmit(code);
    setBusy(false);
    if (outcome.kind === "ok") return;
    if (outcome.kind === "wrong_code") {
      setCode("");
      setProblem(t("wrong_code", { count: outcome.triesLeft }));
    } else if (outcome.kind === "not_ready") {
      setProblem(t("not_ready"));
    } else if (outcome.kind === "failed") {
      setProblem(outcome.reason === "server_too_old" ? tError("server_too_old") : t("failed"));
    } else {
      setExpired(true);
      setProblem(t("expired"));
    }
  };

  return (
    <form onSubmit={submit} className="px-8 py-10 space-y-5" data-testid="web-app-code-entry">
      <h1 className="text-xl font-semibold text-foreground text-center">{t("entry_title")}</h1>
      <Input
        value={code}
        onChange={(event) => setCode(event.target.value.replace(/[^0-9]/g, "").slice(0, 6))}
        inputMode="numeric"
        autoComplete="one-time-code"
        autoFocus
        aria-label={t("code_label")}
        aria-invalid={problem !== null && !expired}
        disabled={expired}
        className="text-center text-2xl tracking-[0.5em] font-mono h-14"
        data-testid="web-app-code-input"
      />
      {problem && (
        <p role="alert" className="text-sm text-center text-destructive" data-testid="web-app-code-problem">
          {problem}
        </p>
      )}
      <div className="space-y-2">
        {!expired && (
          <Button type="submit" className="w-full" disabled={busy || code.length !== 6} data-testid="web-app-code-continue">
            {busy && <Loader2 className="w-4 h-4 animate-spin me-2" />}
            {t("continue")}
          </Button>
        )}
        <Button type="button" variant={expired ? undefined : "ghost"} className="w-full" onClick={onCancel} disabled={busy} data-testid="web-app-code-cancel">
          {expired ? t("start_again") : t("cancel")}
        </Button>
      </div>
    </form>
  );
}
