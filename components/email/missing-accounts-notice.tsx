"use client";

import { useLocale, useTranslations } from "next-intl";
import { AlertTriangle } from "@/components/icons";
import { Button } from "@/components/ui/button";
import type { Mailbox } from "@/lib/jmap/types";
import { useAccountStore } from "@/stores/account-store";

/** The line above a list of several accounts that names those it lacks (unifiedErrors). */
export function MissingAccountsNotice({ errors, mailboxes, foldersOf, onRetry }: {
  errors: Map<string, string>;
  /** Folder lists that name the shared accounts. */
  mailboxes: Mailbox[][];
  /** The folders of one account as a login lists them. */
  foldersOf: (loginId: string, accountId: string) => Mailbox[];
  onRetry: () => void;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const accounts = useAccountStore((state) => state.accounts);
  const folders = mailboxes.flat();
  const names = [...errors.keys()].map((id) => {
    const login = accounts.find((account) => id === account.id || id.startsWith(`${account.id}/`));
    // "<login>/<account>": an account id is only unique on its server, so the name comes from that login's folders.
    const owner = login ? id.slice(login.id.length + 1) : id;
    const list = login ? foldersOf(login.id, owner) : folders;
    const shared = owner ? list.find((mb) => mb.isShared && mb.accountId === owner && mb.accountName) : undefined;
    return shared?.accountName || login?.label || login?.email || id;
  });

  return (
    <div
      role="alert"
      data-testid="email-list-missing-accounts"
      title={[...new Set(errors.values())].join("\n")}
      className="px-4 py-2 border-b border-border bg-muted/30 flex items-center justify-between gap-2"
    >
      <div className="flex items-center gap-2 min-w-0 text-sm text-muted-foreground">
        <AlertTriangle className="w-4 h-4 shrink-0 text-destructive" />
        <span className="min-w-0 break-words">
          {t("notifications.accounts_not_loaded", { accounts: new Intl.ListFormat(locale, { type: "conjunction" }).format(names) })}
        </span>
      </div>
      <Button variant="outline" size="sm" onClick={onRetry} className="shrink-0 whitespace-nowrap text-xs">
        {t("errors.retry")}
      </Button>
    </div>
  );
}
