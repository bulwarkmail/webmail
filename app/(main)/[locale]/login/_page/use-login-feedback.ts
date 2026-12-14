"use client";

import { useEffect } from "react";
import { takeSessionExpiry } from "@/lib/auth/parked-sign-in";
import { consumeSessionEnd } from "@/lib/session-policy/sign-out-reason";
import type { LoginConfig } from "./use-login-config";
import type { LoginServerState } from "./use-login-server-state";
import type { LoginFormState } from "./use-login-form-state";

/** What the page says on its own: an ended session, an error (shaken, with the field to fix focused), the code field the server asks for, and the saved addresses it suggests. */
export function useLoginFeedback(page: LoginConfig & LoginServerState & LoginFormState) {
  const { error, passwordInputRef, prevError, serverUrl, setExpiredDraftsUnsaved, setSavedUsernames, setSessionEnd, setSessionExpired, setShakeError, setShowTotpField, tokenInputRef, totpBlamed, totpInputRef } = page;
  useEffect(() => {
    // The expired session tried to save the open messages first (auth store).
    const expiry = takeSessionExpiry();
    if (expiry.expired) setSessionExpired(true);
    if (expiry.draftsUnsaved) setExpiredDraftsUnsaved(true);
    const ended = consumeSessionEnd();
    if (ended) {
      setSessionEnd(ended);
      setSessionExpired(true);
    }
  }, [setExpiredDraftsUnsaved, setSessionEnd, setSessionExpired]);

  useEffect(() => {
    if (error && error !== 'totp_required' && error !== prevError.current) {
      setShakeError(true);
      const timer = setTimeout(() => setShakeError(false), 400);
      return () => clearTimeout(timer);
    }
    prevError.current = error;
  }, [error, prevError, setShakeError]);

  // A wrong password or token: focus that field with its text selected, ready to type again.
  useEffect(() => {
    if (error === "invalid_credentials" && !totpBlamed) {
      passwordInputRef.current?.focus();
      passwordInputRef.current?.select();
    } else if (error === "invalid_token") {
      tokenInputRef.current?.focus();
      tokenInputRef.current?.select();
    }
    // Only on a new error, not when the code field changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error]);

  // Auto-show and focus TOTP field when server requires it
  useEffect(() => {
    if (error === 'totp_required') {
      setShowTotpField(true);
      setTimeout(() => totpInputRef.current?.focus(), 100);
    }
  }, [error, setShowTotpField, totpInputRef]);

  useEffect(() => {
    if (!serverUrl) return;
    const saved = localStorage.getItem("webmail_usernames");
    if (saved) {
      try {
        const usernames = JSON.parse(saved);
        setSavedUsernames(usernames);
      } catch {
        console.error("Failed to parse saved usernames");
      }
    }
  }, [serverUrl, setSavedUsernames]);
  return {  };
}

export type LoginFeedback = ReturnType<typeof useLoginFeedback>;
