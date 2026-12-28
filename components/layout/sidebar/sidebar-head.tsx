"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { X } from "@/components/icons";
import { AccountScopeLabel } from "@/components/layout/account-scope-label";
import { AccountSwitcher } from "@/components/layout/account-switcher";
import { SIDEBAR_HEAD, SIDEBAR_HEAD_BUTTON } from "@/components/layout/sidebar/sidebar-look";
import { IconButton } from "@/components/ui/icon-button";
import { useIsEmbedded } from "@/hooks/use-is-embedded";
import { useMountainViewShell } from "@/hooks/use-mountain-view-shell";
import { cn } from "@/lib/cn";
import { useSettingsStore } from "@/stores/settings-store";

interface SidebarHeadProps {
  /** The app's name. */
  title: string;
  /** Closes the drawer it is in: it then has Mail's close button and account switcher. */
  onClose?: () => void;
  /** Says below the name which account the app shows, when there are several. */
  accountScope?: { accountId?: string | null; onSelect?: (accountId: string) => void };
  /** The button for the app's main action. A phone has it on the page, at the bottom. */
  action?: ReactNode;
}

/**
 * The head of an app's sidebar, as tall as the toolbar beside it. In the
 * drawer it is Mail's: the close button and the account switcher, which
 * changes the account the app shows. A tab's pane and the full-width layout,
 * with the accounts in their own places, keep the app's name.
 */
export function SidebarHead({ title, onClose, accountScope, action }: SidebarHeadProps) {
  const t = useTranslations("sidebar");
  const embedded = useIsEmbedded();
  const mvShell = useMountainViewShell(embedded);
  const switcherOn = useSettingsStore((s) => s.sidebarAccountSwitcher);
  const switcher = !!onClose && !embedded && !mvShell && switcherOn;
  return (
    <div data-app-bar="" className={SIDEBAR_HEAD}>
      {onClose && (
        <IconButton label={t("close")} onClick={onClose} className={cn("h-9 w-9 flex-shrink-0", SIDEBAR_HEAD_BUTTON)}>
          <X className="w-5 h-5" />
        </IconButton>
      )}
      {switcher ? (
        <AccountSwitcher variant="expanded" className="flex-1 hover:bg-pane-hover" />
      ) : (
        <div className="flex min-w-0 flex-1 flex-col ps-2">
          <span data-app-title="" className="text-sm font-semibold truncate">{title}</span>
          {accountScope && <AccountScopeLabel {...accountScope} />}
        </div>
      )}
      {action && <div className={cn("me-1 flex-shrink-0 pointer-coarse:me-2", onClose && "max-desk:hidden")}>{action}</div>}
    </div>
  );
}
