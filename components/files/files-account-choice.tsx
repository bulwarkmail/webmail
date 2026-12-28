"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { AccountRow } from "@/components/ui/account-row";
import { useFilesSettings } from "@/components/files/files-settings";
import { sortDefaultFirst } from "@/lib/account-utils";
import type { AccountEntry } from "@/stores/account-store";

/** Whose files to open, and whether to open that account from now on. */
export function FilesAccountChoice({ accounts, onSelect }: { accounts: AccountEntry[]; onSelect: (accountId: string) => void }) {
  const t = useTranslations("files");
  const [, update] = useFilesSettings();
  const [always, setAlways] = useState(false);
  return (
    <div className="max-w-md py-2">
      <h2 className="px-4 py-2 text-sm font-semibold text-foreground">{t("choose_account")}</h2>
      {sortDefaultFirst(accounts).map((account) => (
        <AccountRow
          key={account.id}
          account={account}
          accounts={accounts}
          onClick={() => {
            if (always) update({ defaultAccount: account.id });
            onSelect(account.id);
          }}
        />
      ))}
      <label className="flex min-h-11 cursor-pointer items-center gap-2.5 px-4 text-sm text-foreground">
        <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} className="h-4 w-4 accent-primary" />
        {t("always_open_account")}
      </label>
    </div>
  );
}
