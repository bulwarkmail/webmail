"use client";

import { X, Password, EyeOff, Eye, ArrowBigUpDash, Shield } from "@/components/icons";
import { cn } from "@/lib/cn";
import { Input } from "@/components/ui/input";
import type { LoginParts } from "./login-actions";
import type { LoginPage } from "./use-login-page";

/** Username field. The access token names the account, so token sign-in has none. */
export function UsernameField({ page, actions }: LoginParts) {
  const { credentialsBlamed, emailNeeded, errorId, filteredSuggestions, formData, inputRef, loginHint, loginUsernamePlaceholder, savedUsernames, selectedSuggestionIndex, signInWithToken, suggestionId, suggestionsHintId, suggestionsId, suggestionsOpen, suggestionsRef, t, tLogin } = page;
  const { handleKeyDown, handleUsernameChange, handleUsernameClick, removeUsername, selectSuggestion } = actions;
  return (
    <div className={cn("space-y-1.5", signInWithToken && "hidden")}>
      <label htmlFor="username" className="block text-sm font-medium text-foreground">
        {t("username_label")}
      </label>
      <div className="relative">
        <Input
          ref={inputRef}
          id="username"
          type="text"
          // Addresses read left to right; in RTL the text stays at the
          // side the label starts.
          dir="ltr"
          className="rtl:text-right"
          value={formData.username}
          onChange={handleUsernameChange}
          onClick={handleUsernameClick}
          onKeyDown={handleKeyDown}
          placeholder={loginUsernamePlaceholder || t("username_placeholder")}
          required={!signInWithToken}
          // Password managers fill and save the pair by this (WCAG 3.3.8).
          autoComplete="username"
          // With the address handed over, the password is what's missing.
          autoFocus={!loginHint}
          // The recent accounts are a combobox's list: the arrow
          // keys move through them while the focus stays here.
          role={savedUsernames.length > 0 ? "combobox" : undefined}
          aria-autocomplete={savedUsernames.length > 0 ? "list" : undefined}
          aria-expanded={savedUsernames.length > 0 ? suggestionsOpen : undefined}
          aria-controls={suggestionsOpen ? suggestionsId : undefined}
          aria-activedescendant={suggestionsOpen && selectedSuggestionIndex >= 0 ? suggestionId(selectedSuggestionIndex) : undefined}
          aria-invalid={credentialsBlamed || undefined}
          aria-describedby={[credentialsBlamed ? errorId : null, suggestionsOpen ? suggestionsHintId : null].filter(Boolean).join(" ") || undefined}
        />

        {/* Recent accounts on this device */}
        {suggestionsOpen && (
          <>
            <span id={suggestionsHintId} className="sr-only">{t("recent_accounts_hint")}</span>
            <ul
              ref={suggestionsRef}
              id={suggestionsId}
              role="listbox"
              aria-label={t("recent_accounts")}
              className="absolute top-full mt-1.5 w-full bg-background border border-border rounded-md shadow-lg z-50 overflow-hidden"
            >
              {filteredSuggestions.map((username, index) => (
                <li
                  key={username}
                  id={suggestionId(index)}
                  role="option"
                  aria-selected={index === selectedSuggestionIndex}
                  aria-label={username}
                  className={cn(
                    "px-3.5 py-2.5 flex items-center justify-between hover:bg-muted cursor-pointer transition-colors",
                    index === selectedSuggestionIndex && "bg-muted"
                  )}
                  // Keep the focus (and the caret) in the field.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => selectSuggestion(username)}
                >
                  <span className="text-sm text-foreground">{username}</span>
                  {/* Out of the tab order: from the keyboard, Delete
                      removes the highlighted account. Named, so
                      voice control can still press it. */}
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={(e) => removeUsername(username, e)}
                    className="p-1 hover:bg-secondary rounded-md transition-colors"
                    aria-label={t("remove_account_from_list", { username })}
                    title={t("remove_from_history")}
                  >
                    <X className="w-3 h-3 text-muted-foreground" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      {emailNeeded && (
        <p role="alert" data-testid="login-email-needed" className="text-xs text-destructive leading-snug">
          {tLogin("email_needed")}
        </p>
      )}
    </div>
  );
}

/** Password field. Hidden for an account that signs in at an external provider (Lite on Stalwart): the submit button is the SSO button then. */
export function PasswordField({ page }: { page: LoginPage }) {
  const { capsLockId, capsLockOn, credentialsBlamed, errorId, errorProps, formData, liteSsoRequired, loginForgotPasswordUrl, loginHint, passwordInputRef, setCapsLockOn, setFormData, setShowPassword, showPassword, signInWithToken, t, tLoginA11y } = page;
  return (
    <div className={cn("space-y-1.5", (liteSsoRequired || signInWithToken) && "hidden")}>
      <label htmlFor="password" className="block text-sm font-medium text-foreground">
        {t("password_label")}
      </label>
      <div className="relative">
        <Input
          ref={passwordInputRef}
          id="password"
          type={showPassword ? "text" : "password"}
          dir="ltr"
          value={formData.password}
          onChange={(e) => setFormData({ ...formData, password: e.target.value })}
          className="pe-10 rtl:pe-3 rtl:ps-10 rtl:text-right aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20"
          placeholder={t("password_placeholder")}
          required={!liteSsoRequired && !signInWithToken}
          autoComplete="current-password"
          autoFocus={!!loginHint}
          {...errorProps(credentialsBlamed)}
          aria-describedby={[credentialsBlamed ? errorId : null, capsLockOn ? capsLockId : null].filter(Boolean).join(" ") || undefined}
          onKeyDown={(e) => setCapsLockOn(e.getModifierState("CapsLock"))}
          onKeyUp={(e) => setCapsLockOn(e.getModifierState("CapsLock"))}
          onBlur={() => setCapsLockOn(false)}
        />
        {/* In the tab order, so keyboard users can check what
            they typed. One name, the state in aria-pressed. */}
        <button
          type="button"
          onClick={() => setShowPassword(!showPassword)}
          className="absolute end-3 top-1/2 -translate-y-1/2 p-1 rounded-md text-muted-foreground hover:text-foreground transition-colors"
          aria-label={t("show_password")}
          aria-pressed={showPassword}
          aria-controls="password"
          title={showPassword ? t("hide_password") : t("show_password")}
        >
          {showPassword ? (
            <EyeOff className="w-4 h-4" aria-hidden="true" />
          ) : (
            <Eye className="w-4 h-4" aria-hidden="true" />
          )}
        </button>
      </div>
      {/* Always in the page, so a screen reader hears it when it fills. */}
      <p
        id={capsLockId}
        role="status"
        data-testid="login-caps-lock"
        className={capsLockOn ? "flex items-center gap-1.5 text-xs text-foreground" : "sr-only"}
      >
        {capsLockOn && (
          <>
            <ArrowBigUpDash className="w-3.5 h-3.5 text-warning" aria-hidden="true" />
            {tLoginA11y("caps_lock_on")}
          </>
        )}
      </p>
      {/* Where the operator's users reset a password. The config
          route only serves http(s); checked again for a config
          from elsewhere (Lite). */}
      {/^https?:\/\//i.test(loginForgotPasswordUrl) && (
        <p className="text-end">
          <a
            href={loginForgotPasswordUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="login-forgot-password"
            className="text-xs text-muted-foreground hover:text-foreground hover:underline underline-offset-2 transition-colors"
          >
            {t("forgot_password")}
          </a>
        </p>
      )}
    </div>
  );
}

/** The access token, in place of the address and password. */
export function TokenField({ page }: { page: LoginPage }) {
  const { accessToken, errorProps, setAccessToken, signInWithToken, t, tokenBlamed, tokenInputRef } = page;
  return signInWithToken && (
    <div className="space-y-1.5">
      <label htmlFor="access-token" className="block text-sm font-medium text-foreground">
        {t("token_label")}
      </label>
      <Input
        ref={tokenInputRef}
        id="access-token"
        type="password"
        dir="ltr"
        value={accessToken}
        onChange={(e) => setAccessToken(e.target.value)}
        className="font-mono rtl:text-right"
        placeholder={t("token_placeholder")}
        required
        autoComplete="off"
        spellCheck={false}
        data-lpignore="true"
        {...errorProps(tokenBlamed)}
      />
      <p className="text-xs text-muted-foreground leading-snug">
        {t("token_hint")}
      </p>
    </div>
  );
}

/** 2FA toggle / field. The manual toggle can be hidden via LOGIN_SHOW_TOTP (loginShowTotp) for deployments whose mail server has no per-account TOTP (auth delegated to an external directory); server-required TOTP still shows. */
export function TotpField({ page }: { page: LoginPage }) {
  const { error, errorProps, liteSsoRequired, loginShowTotp, setShowTotpField, setTotpCode, showTotpField, signInWithToken, t, totpBlamed, totpCode, totpInputRef } = page;
  return liteSsoRequired || signInWithToken ? null : !showTotpField ? (
      loginShowTotp ? (
      <button
        type="button"
        onClick={() => {
          setShowTotpField(true);
          setTimeout(() => totpInputRef.current?.focus(), 50);
        }}
        className="flex items-center gap-1.5 text-start text-xs text-muted-foreground hover:text-foreground transition-colors"
      >
        <Shield className="w-3.5 h-3.5 shrink-0" />
        {t("totp_toggle")}
      </button>
      ) : null
    ) : (
      <div className="space-y-1.5">
        <label htmlFor="totp" className="block text-sm font-medium text-foreground">
          {t("totp_label")}
        </label>
        <Input
          ref={totpInputRef}
          id="totp"
          type="text"
          dir="ltr"
          inputMode="numeric"
          maxLength={6}
          value={totpCode}
          onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ''))}
          className={cn(
            "text-center font-mono tracking-widest",
            error === 'totp_required' && "border-primary ring-2 ring-primary/30"
          )}
          placeholder={t("totp_placeholder")}
          autoComplete="one-time-code"
          {...errorProps(totpBlamed)}
        />
      </div>
  );
}

/** The switch between password and access token; the way to a token waits behind "Other ways to sign in". */
export function TokenToggle({ page }: { page: LoginPage }) {
  const { clearError, inputRef, isMobileHandoff, liteSsoRequired, loginShowTokenLogin, setTokenMode, signInWithToken, t, tLogin, tokenInputRef } = page;
  if (!(loginShowTokenLogin && !isMobileHandoff && !liteSsoRequired)) return null;
  const tokenToggle = (
    <button
      type="button"
      data-testid="login-token-toggle"
      onClick={() => {
        clearError();
        setTokenMode(!signInWithToken);
        setTimeout(() => (signInWithToken ? inputRef : tokenInputRef).current?.focus(), 50);
      }}
      className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
    >
      <Password className="w-3.5 h-3.5" />
      {signInWithToken ? t("password_toggle") : t("token_toggle")}
    </button>
  );
  // Few people have a token: the way back to the password stays in sight,
  // the way to a token waits behind "Other ways to sign in".
  return signInWithToken ? tokenToggle : (
    <details className="text-xs text-muted-foreground" data-testid="login-other-ways">
      <summary className="cursor-pointer hover:text-foreground w-fit">{tLogin("other_ways")}</summary>
      <div className="mt-2 ps-1">{tokenToggle}</div>
    </details>
  );
}
