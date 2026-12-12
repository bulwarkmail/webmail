"use client";

import { useMemo } from "react";
import { buildDirectoryProfiles, type DirectoryProfile, type ProfileTarget } from "@/lib/contacts/employee-directory";
import { useAuthStore } from "@/stores/auth-store";
import { useContactStore } from "@/stores/contact-store";

const NO_PROFILES: Map<string, DirectoryProfile> = new Map();

/**
 * The profiles of the directory's entries (lib/contacts/employee-directory),
 * from the shared address books of the login the directory belongs to.
 * Null `entries` (a list that isn't the server's directory) has none.
 */
export function useDirectoryProfiles(entries: readonly ProfileTarget[] | null): Map<string, DirectoryProfile> {
  const contacts = useContactStore((s) => s.contacts);
  // While the Pro shell lists every login's cards, only the active login's count.
  const aggregated = useContactStore((s) => s.accountClients !== null);
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const login = aggregated ? activeAccountId ?? null : null;
  return useMemo(
    () => (entries && entries.length > 0 && (!aggregated || login) ? buildDirectoryProfiles(entries, contacts, { localAccountId: login }) : NO_PROFILES),
    [entries, contacts, login, aggregated],
  );
}
