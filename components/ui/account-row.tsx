"use client";

import { Check } from "@/components/icons";
import { Avatar } from "@/components/ui/avatar";
import { BreakableAddress } from "@/components/ui/breakable-address";
import { accountAvatarName, accountRowText, accountSharesAddress } from "@/lib/account-utils";
import { cn } from "@/lib/cn";
import { hostOrText } from "@/lib/http-url";
import { toUnicodeEmail } from "@/lib/idn";
import type { AccountEntry } from "@/stores/account-store";

/**
 * One account of a list that asks which one to use: its picture, name and
 * address as in the account switcher, the server only where two accounts have
 * the same address.
 */
export function AccountRow({ account, accounts, active = false, disabled, onClick }: {
  account: AccountEntry;
  accounts: AccountEntry[];
  /** The account in use. */
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  const text = accountRowText(account, accounts);
  return (
    <button
      type="button"
      data-account-option=""
      data-active-account={active || undefined}
      aria-current={active || undefined}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-3 px-4 py-2.5 text-start transition-colors",
        active ? "bg-accent/50" : "hover:bg-muted",
        disabled && "cursor-wait opacity-70",
      )}
    >
      <Avatar
        name={accountAvatarName(account, accounts)}
        email={account.email || account.username}
        accountId={account.id}
        size="sm"
        className="h-9 w-9 shrink-0 text-sm"
        disableFavicon
        fallbackColor={account.avatarColor}
      />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium wrap-anywhere"><BreakableAddress text={toUnicodeEmail(text.title)} /></span>
        {text.subtitle && <span className="block text-xs text-muted-foreground wrap-anywhere"><BreakableAddress text={toUnicodeEmail(text.subtitle)} /></span>}
        {accountSharesAddress(account, accounts) && <span className="block truncate text-xs text-muted-foreground">{hostOrText(account.serverUrl)}</span>}
      </span>
      {active && <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />}
    </button>
  );
}
