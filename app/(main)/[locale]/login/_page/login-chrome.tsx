"use client";

import { Accessibility, Sun, Moon, Monitor } from "@/components/icons";
import { LoginLanguagePicker } from "@/components/auth/login-language-picker";
import { cn } from "@/lib/utils";
import { ContextMenu, ContextMenuCheckItem } from "@/components/ui/context-menu";
import { openAccessibilityPanel } from "@/components/accessibility/accessibility-quick-panel";
import { HelpLinks } from "@/components/layout/help-links";
import type { LoginPage } from "./use-login-page";

/** Labels are keys under settings.appearance.theme. */
const THEME_OPTIONS = [
  { value: "light" as const, icon: Sun, label: "light" },
  { value: "dark" as const, icon: Moon, label: "dark" },
  { value: "system" as const, icon: Monitor, label: "system" },
];

/** The corner: the language, and the theme menu, hidden while the theme policy locks the mode (#1280). */
export function LoginCornerControls({ page }: { page: LoginPage }) {
  const { colorModeLocked, handleThemeSelect, showThemeMenu, tLogin, tTheme, theme, themeButtonRef, themeMenu, themeMenuRef } = page;
  const currentThemeOption = THEME_OPTIONS.find(o => o.value === theme) || THEME_OPTIONS[2];
  const CurrentThemeIcon = currentThemeOption.icon;
  return (
    <div data-window-beside-controls="" className="absolute top-5 end-5 z-10 flex items-center gap-2">
      <LoginLanguagePicker />
      <div className="relative" ref={themeMenuRef} hidden={colorModeLocked} suppressHydrationWarning>
        <button
          type="button"
          ref={themeButtonRef}
          onClick={(e) => (showThemeMenu ? themeMenu.closeContextMenu() : themeMenu.openContextMenuFrom(e.currentTarget, null, "end"))}
          className={cn(
            "flex items-center justify-center w-9 h-9 rounded-md border border-border transition-colors",
            showThemeMenu
              ? "bg-accent text-accent-foreground"
              : "bg-background text-muted-foreground hover:text-foreground hover:bg-muted"
          )}
          aria-label={`${tLogin("theme_button")}: ${tTheme(currentThemeOption.label)}`}
          title={tLogin("theme_button")}
          aria-expanded={showThemeMenu}
          aria-haspopup="menu"
          data-testid="login-theme-button"
        >
          <CurrentThemeIcon className="w-4 h-4" aria-hidden="true" />
        </button>

        <ContextMenu
          ref={themeMenu.menuRef}
          isOpen={showThemeMenu}
          position={themeMenu.contextMenu.position}
          onClose={themeMenu.closeContextMenu}
          label={tTheme("label")}
        >
          {THEME_OPTIONS.map((option) => (
            <ContextMenuCheckItem
              key={option.value}
              kind="radio"
              icon={option.icon}
              checked={theme === option.value}
              label={tTheme(option.label)}
              onClick={() => handleThemeSelect(option.value)}
            />
          ))}
        </ContextMenu>
      </div>
    </div>
  );
}

/** Under the card: the company, its links and help. With none of them set, the footer is the accessibility link alone and shows in a narrow window only. */
export function LoginFooter({ page }: { page: LoginPage }) {
  const { loginCompanyName, loginImprintUrl, loginPrivacyPolicyUrl, loginWebsiteUrl, t, tAccessibilityPanel } = page;
  const footerLinkClass = "text-xs text-muted-foreground hover:text-foreground hover:underline underline-offset-2 transition-colors";
  return (
    <>
      {/* Where the window is too narrow for the button in its corner
          (accessibility-quick-panel.tsx), which would lie on the form. */}
      <button
        type="button"
        onClick={openAccessibilityPanel}
        className="md:hidden inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
        data-testid="login-accessibility-link"
      >
        <Accessibility className="w-4 h-4" aria-hidden="true" />
        {tAccessibilityPanel("button")}
      </button>
      {loginCompanyName && (
        <p className="text-center text-xs text-muted-foreground font-medium">
          {loginCompanyName}
        </p>
      )}
      {(loginImprintUrl || loginPrivacyPolicyUrl || loginWebsiteUrl) && (
        <div className="flex items-center gap-3 flex-wrap justify-center">
          {loginWebsiteUrl && (
            <a href={loginWebsiteUrl} target="_blank" rel="noopener noreferrer" className={footerLinkClass}>
              {t("website")}
            </a>
          )}
          {loginImprintUrl && (
            <a href={loginImprintUrl} target="_blank" rel="noopener noreferrer" className={footerLinkClass}>
              {t("imprint")}
            </a>
          )}
          {loginPrivacyPolicyUrl && (
            <a href={loginPrivacyPolicyUrl} target="_blank" rel="noopener noreferrer" className={footerLinkClass}>
              {t("privacy_policy")}
            </a>
          )}
        </div>
      )}
      <HelpLinks listClassName="justify-center" />
    </>
  );
}

/** Whether there is a footer to show in a wide window: the company, its links or help. */
export function loginHasFooter(page: LoginPage): boolean {
  const { hasHelpLinks, loginCompanyName, loginImprintUrl, loginPrivacyPolicyUrl, loginWebsiteUrl } = page;
  return !!(loginCompanyName || loginImprintUrl || loginPrivacyPolicyUrl || loginWebsiteUrl) || hasHelpLinks;
}
