"use client";

import { useCallback, useEffect, useState } from "react";
import type { CalendarEvent, InvitationTakeOver } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { checkInvitationUpdate } from "@/lib/invitation-update";
import { INVITATION_UPDATES_CAPABILITY } from "@/lib/jmap/core/protocol";

/**
 * Whether an invitation is a newer version of the event `stored` in the
 * calendar (lib/invitation-update.ts), asked again when that event changes,
 * in this tab or another. `checking` until the first answer, `failed` when the
 * server gave none (`checkAgain` asks once more) and `gone` when the mail was
 * deleted; null where it doesn't take
 * newer versions over on request, as on Stalwart.
 */
export function useInvitationUpdate({ client, blobId, stored }: {
  client: IJMAPClient | null;
  blobId: string | undefined;
  /** The copy in the user's own calendar; null when there is none, or it is not theirs to update. */
  stored: CalendarEvent | null;
}) {
  const asks = Boolean(client && blobId && stored && client.hasCapability(INVITATION_UPDATES_CAPABILITY));
  const [answer, setAnswer] = useState<InvitationTakeOver | "failed" | "gone" | null | undefined>(undefined);
  const version = stored ? [stored.id, stored.sequence, stored.updated, stored.start].join("|") : "";

  useEffect(() => {
    if (!asks || !client || !blobId) return;
    let current = true;
    void checkInvitationUpdate(client, blobId).then((outcome) => { if (current) setAnswer(outcome); });
    return () => { current = false; };
  }, [asks, client, blobId, version]);

  const markTaken = useCallback(() => setAnswer("current"), []);
  const checkAgain = useCallback(async () => {
    if (!client || !blobId) return null;
    const outcome = await checkInvitationUpdate(client, blobId);
    setAnswer(outcome);
    return outcome;
  }, [client, blobId]);
  const update: InvitationTakeOver | "checking" | "failed" | "gone" | null = !asks ? null : answer === undefined ? "checking" : answer;
  return { update, markTaken, checkAgain };
}
