"use client";

import { AlertCircle, Info, X } from "@/components/icons";
import { cn } from "@/lib/cn";
import { wipeNoteText } from "@/components/offline/device-wipe-host";
import { useAuthStore } from "@/stores/auth-store";
import { useTooManyAttemptsText } from "@/hooks/use-too-many-attempts-text";
import { Button } from "@/components/ui/button";
import { getMaxAccounts } from "@/lib/account-utils";
import { UnfinishedSignOut } from "./unfinished-sign-out";
import type { LoginParts } from "./login-actions";

/** What the page has to say before the form: an unfinished sign-out, a wipe, mail waiting for a new password or lost from the outbox, an ended session, and the sign-in's error. */
export function LoginNotices({ page, actions }: LoginParts) {
  const { accessToken, accounts, errorId, expiredDraftsUnsaved, formData, isLoading, outboxLost, params, reauthenticateAccount, refusedWaiting, sessionEnd, sessionExpired, setSessionExpired, shakeError, showTotpField, shownError, signInWithToken, t, tOffline, tOfflineWipe, tSessionLimits, totpCode, wipeLost } = page;
  const signInRetryAt = useAuthStore((state) => state.signInRetryAt);
  const tooManyText = useTooManyAttemptsText();
  // The desktop app's sign-in fails here too, with nothing typed to try again with.
  const canTryAsNew = shownError === "other_account" && !!reauthenticateAccount && !!(signInWithToken ? accessToken : formData.username && formData.password);
  const listFull = accounts.length >= getMaxAccounts() && !accounts.some((account) => account.username === formData.username && !signInWithToken);
  return (
    <>
              <UnfinishedSignOut page={page} />
              {wipeLost !== null && (
                <div className="mb-5 p-3 rounded-md border border-warning/30 bg-warning/5 text-sm text-foreground" role="status" data-testid="device-wipe-note">
                  {wipeNoteText(wipeLost, tOfflineWipe)}
                </div>
              )}
              {refusedWaiting.map((wait) => {
                const date = new Date(wait.until).toLocaleDateString(String(params?.locale ?? "en"), { dateStyle: "medium" });
                const prefix = wait.kind === "session" ? "session_waiting" : "refused_waiting";
                return (
                  <div key={wait.until} className="mb-5 p-3 rounded-md border border-warning/30 bg-warning/5 text-sm text-foreground" role="status" data-testid="login-refused-waiting">
                    {wait.unsent === null ? tOfflineWipe(`${prefix}_unknown`, { date }) : tOfflineWipe(prefix, { count: wait.unsent, date })}
                  </div>
                );
              })}
              {outboxLost.length > 0 && (
                <div className="mb-5 p-3 rounded-md border border-warning/30 bg-warning/5 text-sm text-foreground [overflow-wrap:anywhere]" role="status" data-testid="session-outbox-lost">
                  {tOffline("signout.lost", { subjects: outboxLost.map((s) => s || tOffline("outbox.no_subject")).join(", ") })}
                </div>
              )}

              {/* Session Expired Banner */}
              {sessionExpired && (
                <div
                  className="mb-5 p-3 rounded-md border border-info/20 bg-info/5 flex items-start gap-2.5"
                  role="status"
                  aria-live="polite"
                >
                  <Info className="w-4 h-4 mt-0.5 shrink-0 text-info" aria-hidden="true" />
                  <div className="flex-1 min-w-0 flex items-start gap-2">
                    <p className="text-sm text-info flex-1 leading-snug" data-testid="session-expired-reason">
                      {sessionEnd?.kind === "idle"
                        ? tSessionLimits("reason_idle", { minutes: sessionEnd.minutes })
                        : sessionEnd?.kind === "max"
                          ? tSessionLimits("reason_max", { hours: sessionEnd.hours })
                          : t("session_expired")}
                      {(sessionEnd?.draftsUnsaved || expiredDraftsUnsaved) && (
                        <span className="block mt-1" data-testid="session-drafts-not-saved">{tSessionLimits("drafts_not_saved")}</span>
                      )}
                    </p>
                    <button
                      type="button"
                      onClick={() => setSessionExpired(false)}
                      className="-m-1 p-1 rounded-md text-info hover:bg-info/10 transition-colors flex-shrink-0"
                      aria-label={t("dismiss")}
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              )}

              {/* Error Message. Asking for the code is the next step of a
                  sign-in that worked so far, not a failure (#1422). */}
              {shownError && (
                <div
                  className={cn(
                    "mb-5 p-3 rounded-md border flex items-start gap-2.5",
                    shownError === 'totp_required' ? "border-info/20 bg-info/5 text-info" : "border-destructive/20 bg-destructive/5 text-destructive",
                    shakeError && "animate-shake"
                  )}
                  data-testid="login-error"
                  role={shownError === 'totp_required' ? "status" : "alert"}
                >
                  {shownError === 'totp_required' ? <Info className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" /> : <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />}
                  <div className="flex-1 min-w-0">
                    <p id={errorId} className="text-sm leading-snug">
                      {shownError === 'invalid_credentials' && showTotpField && totpCode
                        ? t('error.totp_invalid')
                        : shownError === 'too_many_attempts'
                          ? tooManyText(signInRetryAt)
                          : t(`error.${shownError}`) || t("error.generic")}
                    </p>
                    {canTryAsNew && (listFull
                      ? <p className="mt-1 text-sm leading-snug">{t("error.account_limit")}</p>
                      : (
                        <Button type="button" variant="outline" size="sm" className="mt-2 text-foreground" data-testid="login-as-new-account" disabled={isLoading} onClick={() => void actions.signInAsNewAccount()}>
                          {t("sign_in_as_new")}
                        </Button>
                      ))}
                  </div>
                </div>
              )}
    </>
  );
}
