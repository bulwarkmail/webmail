"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { finishSignOut, onSignOutNote, releaseHeldSlots, signOutFailed, unfinishedSlots } from "@/lib/auth/unfinished-sign-out";
import { IS_LITE } from "@/lib/lite";
import type { LoginPage } from "./use-login-page";

/** Finishes a sign-out whose cookies are still in this browser, and says so when it can't. */
export function UnfinishedSignOut({ page }: { page: LoginPage }) {
  const { isLoading, t } = page;
  const failed = useSyncExternalStore(onSignOutNote, signOutFailed, () => false);
  const [trying, setTrying] = useState(false);
  useEffect(() => {
    if (!IS_LITE && unfinishedSlots().length > 0) void finishSignOut();
  }, []);
  if (IS_LITE || !failed) return null;
  const tryAgain = async () => {
    setTrying(true);
    releaseHeldSlots();
    await finishSignOut();
    setTrying(false);
  };
  return (
    <div className="mb-5" role="status" data-testid="login-unfinished-sign-out">
      <p className="text-sm leading-snug text-foreground">{t("sign_out_unfinished")}</p>
      <Button type="button" variant="outline" size="sm" className="mt-2" disabled={trying || isLoading} onClick={() => void tryAgain()}>
        {t("sign_out_again")}
      </Button>
    </div>
  );
}
