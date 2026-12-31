"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { liteLoginWaiting, watchLiteLogin } from "@/lib/auth/lite-tokens";

/** A sign-in that goes through by then needs no Cancel, and a double click on Sign in must not hit it. */
const CANCEL_AFTER_MS = 2000;

/** Whether the page offers Cancel: a sign-in it can stop has kept the user waiting (Lite, while it asks the mail server). */
export function useLoginCancelOffered(): boolean {
  const waiting = useSyncExternalStore(watchLiteLogin, liteLoginWaiting, () => false);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setSlow(true), CANCEL_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [waiting]);
  return waiting && slow;
}
