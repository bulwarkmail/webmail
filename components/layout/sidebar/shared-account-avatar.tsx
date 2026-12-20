"use client";

import { useEffect, useState } from "react";
import { Avatar } from "@/components/ui/avatar";
import { resolveSharedAccountContactEmail } from "@/lib/shared-account-contact";
import { useAuthStore } from "@/stores/auth-store";

type Client = NonNullable<ReturnType<typeof useAuthStore.getState>["client"]>;

/** The owner's address per shared account, asked once per client. */
const ownerEmails = new WeakMap<Client, Map<string, Promise<string | null>>>();

function ownerEmail(client: Client, accountId: string): Promise<string | null> {
  let byAccount = ownerEmails.get(client);
  if (!byAccount) ownerEmails.set(client, (byAccount = new Map()));
  let pending = byAccount.get(accountId);
  if (!pending) {
    pending = client
      .getAccountOwners([accountId])
      .then((byId) => byId[accountId]?.email?.trim() || null, () => null);
    byAccount.set(accountId, pending);
  }
  return pending;
}

/**
 * The address a shared account's picture is kept under, found the way the
 * icon dialog finds it: the account's name, its name in the session, or its
 * owner's address. A server that names shared accounts without an address
 * ("Support") showed initials even after an icon was set.
 */
export function useSharedAccountEmail(accountId: string | undefined, accountName: string): string {
  const client = useAuthStore((s) => s.client);
  const sessionAccountName = accountId ? client?.getAccountInfo?.(accountId)?.name ?? null : null;
  const direct = resolveSharedAccountContactEmail({ accountName, sessionAccountName });
  const [owner, setOwner] = useState<{ accountId: string; email: string | null } | null>(null);

  useEffect(() => {
    if (direct || !accountId || !client?.getAccountOwners) return;
    let cancelled = false;
    void ownerEmail(client, accountId).then((email) => {
      if (!cancelled) setOwner({ accountId, email });
    });
    return () => {
      cancelled = true;
    };
  }, [client, accountId, direct]);

  const fromOwner = owner && owner.accountId === accountId && owner.email?.includes("@") ? owner.email : null;
  return direct ?? fromOwner ?? accountName;
}

/** A shared account's picture in the sidebar: the icon set for it, else its initials. */
export function SharedAccountAvatar({ accountId, name, title }: { accountId?: string; name: string; title?: string | null }) {
  const email = useSharedAccountEmail(accountId, name);
  return (
    <Avatar
      name={name}
      email={email}
      size="sm"
      className="h-4 w-4 rounded text-[0.55rem]"
      disableFavicon
      preferSharedContact
      {...(title === undefined ? {} : { title })}
    />
  );
}
