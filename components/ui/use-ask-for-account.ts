"use client";

import { useCallback, useEffect } from "react";
import { useAskInPlace, type AskInPlace, type AskInPlaceOptions } from "@/components/ui/ask-in-place";
import { useAuthStore } from "@/stores/auth-store";

/**
 * The rule under a SettingItem that can turn into its question. It goes on the element
 * around the `place()`, so it is there for the row and for the question.
 */
export const ASKING_ROW = "border-b border-border last:border-b-0";

/**
 * `useAskInPlace` for a list of the account on screen. The page stays usable while it asks,
 * and ids repeat between accounts: after a switch the question is gone, and a yes to it
 * doesn't count any more.
 */
export function useAskForAccount(): AskInPlace {
  const account = useAuthStore((s) => s.activeAccountId) ?? "";
  const { confirm: ask, place, askingAt, dismiss, fallback } = useAskInPlace();
  // Also where the dialog asks, which no row takes along.
  useEffect(() => dismiss, [account, dismiss]);

  const confirm = useCallback(async (input: AskInPlaceOptions | (() => AskInPlaceOptions)) => {
    const ok = await ask(() => {
      const options = typeof input === "function" ? input() : input;
      return { ...options, at: `${account}|${options.at}` };
    });
    return ok && (useAuthStore.getState().activeAccountId ?? "") === account;
  }, [ask, account]);

  return {
    confirm,
    place: (at, children, className) => place(`${account}|${at}`, children, className),
    dismiss,
    askingAt: askingAt?.startsWith(`${account}|`) ? askingAt.slice(account.length + 1) : null,
    fallback,
  };
}
