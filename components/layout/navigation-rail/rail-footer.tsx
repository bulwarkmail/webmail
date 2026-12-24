"use client";

import { RailFoldButton } from "./rail-fold";
import { StorageQuotaCircle } from "./storage-quota-circle";
import { getPathPrefix } from "@/lib/browser-navigation";
import { interceptLeave } from "@/lib/leave-guard";
import { cn } from "@/lib/cn";
import { Shield, Accessibility, Settings, Keyboard, Check, Plus, LogOut } from "@/components/icons";
import { NotificationBell } from "@/components/notifications/notification-center";
import { openAccessibilityPanel } from "@/components/accessibility/accessibility-quick-panel";
import { Link } from "@/i18n/navigation";
import { LazyKeyboardShortcutsModal } from "@/components/lazy-keyboard-shortcuts-modal";
import { toUnicodeEmail } from "@/lib/idn";
import { Avatar } from "@/components/ui/avatar";
import { accountAvatarName, getMaxAccounts } from "@/lib/account-utils";
import { ContextMenu, ContextMenuItem } from "@/components/ui/context-menu";
import { AccountSwitcher } from "@/components/layout/account-switcher";
import { type AccountEntry } from "@/stores/account-store";
import { type RailItemId } from "@/components/layout/navigation-rail/rail-items";
import { type UseContextMenuReturn } from "@/hooks/use-context-menu";
import { type StorageQuota } from "@/lib/quota";
import { type useRouter } from "@/i18n/navigation";
import { type AuthState } from "@/stores/auth/types";
import { type useTranslations } from "next-intl";

export interface RailFooterProps {
  accounts: AccountEntry[];
  activeAccountId: string | null;
  activeAppId?: string | null;
  adminActive: boolean;
  handleNavClick: (itemId: RailItemId) => (e: React.MouseEvent<Element, MouseEvent>) => void;
  hasUpdate: boolean;
  isSettingsActive: boolean;
  isStalwartAdmin: boolean;
  logout: AuthState['logout'];
  logoutAll: AuthState['logoutAll'];
  logoutMenu: UseContextMenuReturn<null>;
  logoutMenuOpen: boolean;
  onCloseInlineApp?: (() => void) | undefined;
  onLogout: (() => void) | undefined;
  onShowShortcuts: (() => void) | undefined;
  prefetchLinks: false | undefined;
  quota: StorageQuota | null | undefined;
  /** The shell can go without its rail: the footer has the button that folds it away. */
  foldable?: boolean;
  /** The storage ring's place is kept while its numbers load (the last session had one). */
  quotaHeld?: boolean;
  quotaUsagePercent: number;
  router: ReturnType<typeof useRouter>;
  setShowShortcutsModal: React.Dispatch<React.SetStateAction<boolean>>;
  showAccessibilityButton: boolean;
  showRailAccountList: boolean;
  showShortcutsModal: boolean;
  simpleMode: boolean;
  switchAccount: (accountId: string) => Promise<void>;
  t: ReturnType<typeof useTranslations<"sidebar">>;
  updateImportant: boolean;
  updateLabel: string | null;
}

/** The rail's footer: admin, settings, help, accessibility, storage, the accounts and sign out. */
export function renderRailFooter({
  accounts, activeAccountId, activeAppId, adminActive, foldable, handleNavClick, hasUpdate, isSettingsActive, isStalwartAdmin, logout,
  logoutAll, logoutMenu, logoutMenuOpen, onCloseInlineApp, onLogout, onShowShortcuts, prefetchLinks, quota, quotaHeld, quotaUsagePercent,
  router, setShowShortcutsModal, showAccessibilityButton, showRailAccountList, showShortcutsModal, simpleMode,
  switchAccount, t, updateImportant, updateLabel,
}: RailFooterProps) {
  const isAdminCurrent = adminActive && !activeAppId;
  return (
    <div data-rail-list="foot" className="mt-auto flex flex-col items-center gap-2 pb-3 px-1">
      {(isStalwartAdmin || adminActive) && (
        <a
          data-rail-button=""
          href={`${getPathPrefix()}/admin`}
          onClick={(e) => {
            if (adminActive && activeAppId) {
              e.preventDefault();
              onCloseInlineApp?.();
              return;
            }
            interceptLeave(e);
          }}
          className={cn(
            "flex items-center justify-center w-10 h-10 rounded-md transition-colors relative",
            isAdminCurrent ? "bg-primary/10 text-primary" : "text-muted-foreground hover:text-foreground hover:bg-muted",
          )}
          title={t("admin") || "Admin"}
          aria-label={updateLabel ? `${t("admin") || "Admin"}, ${updateLabel}` : undefined}
          aria-current={isAdminCurrent ? "page" : undefined}
        >
          <Shield className="w-[18px] h-[18px]" />
          {hasUpdate && (
            <span
              className={cn(
                "absolute top-2 end-2 w-2 h-2 rounded-full ring-2 ring-background",
                updateImportant ? "bg-red-500" : "bg-amber-500",
              )}
              aria-hidden="true"
            />
          )}
        </a>
      )}

      <NotificationBell placement="side" className="w-10 h-10 rounded-md" />

      {showAccessibilityButton && (
        <button
          type="button"
          data-rail-button=""
          onClick={openAccessibilityPanel}
          data-testid="rail-accessibility"
          className="flex items-center justify-center w-10 h-10 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          title={t("accessibility")}
          aria-label={t("accessibility")}
          aria-keyshortcuts="Alt+Shift+A"
        >
          <Accessibility className="w-[18px] h-[18px]" />
        </button>
      )}

      <Link
        data-rail-button=""
        prefetch={prefetchLinks}
        href="/settings"
        onClick={handleNavClick('settings')}
        data-tour="nav-settings"
        className={cn(
          "flex items-center justify-center w-10 h-10 rounded-md transition-colors",
          isSettingsActive
            ? "bg-primary/10 text-primary"
            : "text-muted-foreground hover:text-foreground hover:bg-muted"
        )}
        title={t("settings")}
        aria-current={isSettingsActive ? "page" : undefined}
      >
        <Settings className="w-[18px] h-[18px]" />
      </Link>

      <div data-rail-line="" className="w-8 border-t" style={{ borderColor: 'rgba(128, 128, 128, 0.3)' }} />

      {onShowShortcuts && (
        <button
          data-rail-button=""
          onClick={onShowShortcuts}
          data-tour="nav-shortcuts"
          className="flex items-center justify-center w-10 h-10 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          title={t("keyboard_shortcuts")}
        >
          <Keyboard className="w-[18px] h-[18px]" />
        </button>
      )}
      {!onShowShortcuts && (
        <>
          <button
            data-rail-button=""
            onClick={() => setShowShortcutsModal(true)}
            data-tour="nav-shortcuts"
            className="flex items-center justify-center w-10 h-10 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            title={t("keyboard_shortcuts")}
          >
            <Keyboard className="w-[18px] h-[18px]" />
          </button>
          <LazyKeyboardShortcutsModal
            isOpen={showShortcutsModal}
            onClose={() => setShowShortcutsModal(false)}
          />
        </>
      )}

      {quota && quota.total > 0 ? (
        <div data-tour="storage-quota">
          <StorageQuotaCircle quota={quota} usagePercent={quotaUsagePercent} />
        </div>
      ) : quotaHeld ? (
        // The ring without its numbers, where they are about to be drawn.
        <svg aria-hidden="true" data-testid="storage-quota-held" className="w-8 h-8" viewBox="0 0 32 32">
          <circle cx="16" cy="16" r="12" fill="none" className="stroke-muted" strokeWidth="3" />
        </svg>
      ) : null}

      {onLogout && showRailAccountList && !simpleMode && accounts.length > 0 && (
        <>
          <div data-rail-line="" className="w-8 border-t my-1" style={{ borderColor: 'rgba(128, 128, 128, 0.3)' }} />

          {/* Account circles */}
          <div data-rail-accounts="" className="flex flex-col items-center gap-3">
          {accounts.map((account) => {
            const isActive = account.id === activeAccountId;
            return (
              <button
                key={account.id}
                onClick={() => {
                  if (!isActive) switchAccount(account.id);
                }}
                className={cn(
                  "relative w-8 h-8 rounded-full transition-all flex-shrink-0",
                  isActive
                    ? "ring-2 ring-primary ring-offset-2 ring-offset-background"
                    : "opacity-70 hover:opacity-100"
                )}
                title={`${toUnicodeEmail(account.displayName || account.label)} (${toUnicodeEmail(account.email || account.username)})`}
              >
                <Avatar
                  name={accountAvatarName(account, accounts)}
                  email={account.email || account.username}
                  size="sm"
                  disableFavicon
                  fallbackColor={account.avatarColor}
                />
                {isActive && (
                  <span className="absolute -bottom-0.5 -end-0.5 w-3 h-3 rounded-full bg-primary flex items-center justify-center">
                    <Check className="w-2 h-2 text-primary-foreground" />
                  </span>
                )}
              </button>
            );
          })}
          {accounts.length < getMaxAccounts() && (
            <button
              onClick={() => router.push(`/login?mode=add-account` as never)}
              className="flex items-center justify-center w-8 h-8 rounded-full border border-dashed border-muted-foreground/50 text-muted-foreground hover:border-foreground hover:text-foreground hover:bg-muted transition-colors flex-shrink-0"
              title={t("add_account")}
              aria-label={t("add_account")}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          )}
          </div>

          {/* Sign out, with a menu */}
          <button
            data-rail-button=""
            onClick={(ev) => (logoutMenuOpen ? logoutMenu.closeContextMenu() : logoutMenu.openContextMenuFrom(ev.currentTarget, null, "start"))}
            className="flex items-center justify-center w-9 h-9 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            title={t("sign_out")}
            aria-label={t("sign_out")}
            aria-expanded={logoutMenuOpen}
            aria-haspopup="menu"
          >
            <LogOut className="w-4 h-4" />
          </button>
          <ContextMenu
            ref={logoutMenu.menuRef}
            isOpen={logoutMenuOpen}
            position={logoutMenu.contextMenu.position}
            onClose={logoutMenu.closeContextMenu}
            label={t("sign_out")}
          >
            <ContextMenuItem icon={LogOut} label={t("sign_out")} onClick={() => { logoutMenu.closeContextMenu(); logout(); }} />
            {accounts.length > 1 && (
              <ContextMenuItem icon={LogOut} label={t("sign_out_all")} onClick={() => { logoutMenu.closeContextMenu(); logoutAll(); }} />
            )}
          </ContextMenu>
        </>
      )}

      {onLogout && !showRailAccountList && (
        <AccountSwitcher variant="rail" />
      )}

      {foldable && <RailFoldButton />}
    </div>
  );
}
