"use client";

import { useMemo } from "react";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { calendarEmail } from "@/lib/calendar-address";
import { collectUserCalendarAddresses } from "@/lib/calendar-participants";
import { useAccountPrincipalEmails } from "@/hooks/use-account-principal-emails";
import { useCalendarStore } from "@/stores/calendar-store";
import { useIdentityStore } from "@/stores/identity-store";

/**
 * The active login's calendar addresses: its ParticipantIdentities, the
 * default one first (draft-ietf-jmap-calendars §6, the address new
 * invitations are organised from), then its mail identities and the
 * principal's aliases, so an alias-organised event counts as the user's own.
 */
export function useUserCalendarAddresses(client: IJMAPClient | null): string[] {
  const participantIdentities = useCalendarStore((s) => s.participantIdentities);
  const identities = useIdentityStore((s) => s.identities);
  const accountEmails = useAccountPrincipalEmails(client);
  return useMemo(() => {
    const own = participantIdentities ?? [];
    return collectUserCalendarAddresses(
      own.filter((i) => i.isDefault).map((i) => calendarEmail(i.calendarAddress)),
      own.map((i) => calendarEmail(i.calendarAddress)),
      (identities ?? []).map((id) => id.email),
      accountEmails,
    );
  }, [participantIdentities, identities, accountEmails]);
}
