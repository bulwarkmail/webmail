"use client";

import { useCallback, useEffect, useState } from "react";
import type { GuestAnswerReport } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { checkGuestAnswer } from "@/lib/guest-answer";
import { INVITATION_UPDATES_CAPABILITY } from "@/lib/jmap/core/protocol";
import { subscribePushStateChanges } from "@/lib/push-events";

/**
 * What the guest's answer in the mail part `blobId` is to the user's event
 * (lib/guest-answer.ts), asked again when the calendar changes and when the
 * user comes back to this tab: the server tells of a change made in another
 * one minutes later only. `checking` until the first answer, `failed` when
 * the server gave none (`checkAgain` asks once more) and `gone` when the mail
 * was deleted; null where the server doesn't take answers over on request, as
 * on Stalwart, and without a `blobId`.
 */
export function useGuestAnswer(client: IJMAPClient | null, blobId: string | undefined) {
  const asks = Boolean(client && blobId && client.hasCapability(INVITATION_UPDATES_CAPABILITY));
  const [found, setFound] = useState<{ blobId: string; report: GuestAnswerReport | "failed" | "gone" | null } | null>(null);
  const [round, setRound] = useState(0);
  const checkAgain = useCallback(() => {
    setFound(null);
    setRound((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!asks || !client || !blobId) return;
    let current = true;
    void checkGuestAnswer(client, blobId).then((report) => {
      if (!current) return;
      // What was known still says more than a later check that got no answer.
      setFound((known) => (report === "failed" && known?.blobId === blobId && known.report ? known : { blobId, report }));
    });
    return () => { current = false; };
  }, [asks, client, blobId, round]);

  useEffect(() => {
    if (!asks || !client) return;
    const again = () => setRound((n) => n + 1);
    // Once per return, though it can come with both events; and the text of the
    // mail has the focus for itself without the user having left.
    let away = false;
    const noteLeft = () => { if (document.visibilityState === "hidden" || !document.hasFocus()) away = true; };
    // By then it shows where the focus went.
    const whenLeft = () => { setTimeout(noteLeft); };
    const whenBack = () => {
      if (!away || document.visibilityState === "hidden") return;
      away = false;
      again();
    };
    const whenShown = () => (document.visibilityState === "hidden" ? noteLeft() : whenBack());
    document.addEventListener("visibilitychange", whenShown);
    window.addEventListener("blur", whenLeft);
    window.addEventListener("focus", whenBack);
    const stopListening = subscribePushStateChanges((change, changedClient) => {
      if (changedClient === client && change.changed[client.getCalendarsAccountId()]?.CalendarEvent) again();
    });
    return () => {
      stopListening();
      document.removeEventListener("visibilitychange", whenShown);
      window.removeEventListener("blur", whenLeft);
      window.removeEventListener("focus", whenBack);
    };
  }, [asks, client]);

  const setReport = useCallback((report: GuestAnswerReport) => {
    if (!blobId) return;
    setFound({ blobId, report });
    // A check from before the answer was written may still be on its way.
    setRound((n) => n + 1);
  }, [blobId]);
  const answer: GuestAnswerReport | "checking" | "failed" | "gone" | null = !asks ? null
    : found?.blobId === blobId ? found!.report : "checking";
  return { answer, setReport, checkAgain };
}
