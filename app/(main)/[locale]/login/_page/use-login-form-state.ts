"use client";

import { useState, useEffect, useId, useRef } from "react";
import { normalizeServerInput } from "@/lib/auth/mail-server-address";
import { type SessionEndReason } from "@/lib/session-policy/sign-out-reason";
import { type WipeNote, type RefusedWait, consumeWipeNote, refusedWaits, onRefusedLoginsChanged } from "@/lib/devices/wipe-state";
import { consumeLost } from "@/lib/offline/lost";
import { useContextMenu } from "@/hooks/use-context-menu";
import { type OAuthMetadata } from "@/lib/oauth/discovery";
import type { LoginTarget } from "./use-login-target";
import type { LoginHandoff } from "./use-login-handoff";
import type { LoginConfig } from "./use-login-config";
import type { LoginServerState } from "./use-login-server-state";

/** The rest of the form's state: the code and token fields, remember me, the notices, the saved addresses, the provider's metadata, and the ids and refs the form ties together. */
export function useLoginFormState(page: LoginTarget & LoginHandoff & LoginConfig & LoginServerState) {
  const { accounts, allowCustomJmapEndpoint, autoServer, canLookUpServer, configuredServerUrl, configuredServers, customServerMode, error, handoffError, isMobileHandoff, jmapEndpoint, loginShowTokenLogin, lookupForAddress, oauthOnly, oauthPasswordFallbackEnabled, serverEditing, unsupportedMailProvider } = page;
  const [totpCode, setTotpCode] = useState("");
  const [showTotpField, setShowTotpField] = useState(false);
  // Access-token sign-in (Bearer auth) in place of username and password.
  // The mobile hand-off passes a password on to the app, so it has none.
  const [tokenMode, setTokenMode] = useState(false);
  const [accessToken, setAccessToken] = useState("");
  const signInWithToken = tokenMode && loginShowTokenLogin && !isMobileHandoff;
  const serverFieldOpen = customServerMode && (
    !canLookUpServer
    || serverEditing
    || signInWithToken
    || unsupportedMailProvider !== null
    || (lookupForAddress?.status === "failed" && !configuredServerUrl)
  );
  /** The server a sign-in goes to right now, in custom-server mode; null when there is none yet. */
  const customServer = serverFieldOpen ? normalizeServerInput(jmapEndpoint) : autoServer;
  // With OAUTH_ONLY, a configured password fallback swaps the SSO-only card
  // for the regular password form, which carries its own "or" + SSO button
  // back. Off (the default) keeps the SSO-only card exactly as before.
  const [passwordFallbackMode, setPasswordFallbackMode] = useState(false);
  const passwordFallbackAvailable = oauthOnly && oauthPasswordFallbackEnabled;
  const [rememberMe, setRememberMe] = useState(false);
  // Lite (no server session): "remember me" needs Stalwart's token login on the
  // target server. Probe it once per URL and hide the box when it is missing;
  // those sessions then only last as long as the tab (lib/auth/lite-tokens.ts).
  const [liteTokenLoginSupported, setLiteTokenLoginSupported] = useState<boolean | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  // Signed out by the organisation's idle timeout or maximum session length.
  const [sessionEnd, setSessionEnd] = useState<SessionEndReason | null>(null);
  // Offline outbox messages a sign-out deleted unsent (#523), named once.
  const [outboxLost, setOutboxLost] = useState<string[]>([]);
  // Unsent mail a wipe took with it: how many, never which.
  const [wipeLost, setWipeLost] = useState<WipeNote | null>(null);
  // Unsent mail that waits for a new password: how many and until when, never which.
  const [refusedWaiting, setRefusedWaiting] = useState<RefusedWait[]>([]);
  useEffect(() => {
    setOutboxLost(consumeLost());
    setWipeLost(consumeWipeNote());
    const read = () => setRefusedWaiting(refusedWaits());
    read();
    return onRefusedLoginsChanged(read);
  }, []);
  const [expiredDraftsUnsaved, setExpiredDraftsUnsaved] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  // Caps Lock, read from the keys typed into the password field.
  const [capsLockOn, setCapsLockOn] = useState(false);
  const [shakeError, setShakeError] = useState(false);
  // The theme menu: the app's menu, as everywhere else.
  const themeMenu = useContextMenu<null>();
  const showThemeMenu = themeMenu.contextMenu.isOpen;

  const [savedUsernames, setSavedUsernames] = useState<string[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [filteredSuggestions, setFilteredSuggestions] = useState<string[]>([]);
  const [selectedSuggestionIndex, setSelectedSuggestionIndex] = useState(-1);
  const [oauthMetadata, setOauthMetadata] = useState<OAuthMetadata | null>(null);
  const [oauthDiscoveryDone, setOauthDiscoveryDone] = useState(false);
  /** Which server the metadata above is for: a kept account may be on another one. */
  const [oauthDiscoveredFor, setOauthDiscoveredFor] = useState<string | null>(null);
  // The server refused the provider's metadata for naming another issuer: a
  // setting the admin has to fix, not an outage.
  const [oauthIssuerMismatch, setOauthIssuerMismatch] = useState(false);
  const [oauthLoading, setOauthLoading] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);

  // The auth store's error, else a failed hand-off to the app or provider sign-in that couldn't start.
  const shownError = error || handoffError;
  // The error box and the recent-accounts list, tied to the fields they
  // belong to so a screen reader reads them with the field.
  const formId = useId();
  const errorId = `${formId}-error`;
  const suggestionsId = `${formId}-suggestions`;
  const suggestionsHintId = `${formId}-suggestions-hint`;
  const capsLockId = `${formId}-caps-lock`;
  const suggestionId = (index: number) => `${formId}-suggestion-${index}`;
  // Which field the error is about. A wrong code with a code typed blames
  // the code; the server and network errors blame no field.
  const totpBlamed = error === "totp_required" || (error === "invalid_credentials" && showTotpField && !!totpCode);
  const credentialsBlamed = error === "invalid_credentials" && !totpBlamed;
  const tokenBlamed = error === "invalid_token";
  const errorProps = (blamed: boolean) =>
    blamed ? { "aria-invalid": true as const, "aria-describedby": errorId } : {};
  const suggestionsOpen = showSuggestions && filteredSuggestions.length > 0;
  // The server under a saved account only where it tells two of them apart:
  // on one server's own page it would be the same line on every row.
  const pendingServersShown = allowCustomJmapEndpoint || (configuredServers?.length ?? 0) > 1
    || new Set(accounts.filter((account) => account.awaitingSignIn).map((account) => account.serverUrl)).size > 1;
  const suggestionsRef = useRef<HTMLUListElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const justSelectedSuggestion = useRef(false);
  // A removal updated the list itself; the filter effect leaves it open.
  const justRemovedSuggestion = useRef(false);
  const totpInputRef = useRef<HTMLInputElement>(null);
  const tokenInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const prevError = useRef<string | null>(null);
  const themeMenuRef = useRef<HTMLDivElement>(null);
  const themeButtonRef = useRef<HTMLButtonElement>(null);
  // Captured by handleSubmit when in mobile handoff mode; consumed by the
  // isAuthenticated effect to build the deep-link fragment.
  const mobileHandoffPayloadRef = useRef<{ server_url: string; username: string; password: string } | null>(null);
  return { totpCode, setTotpCode, showTotpField, setShowTotpField, tokenMode, setTokenMode, accessToken, setAccessToken, signInWithToken, serverFieldOpen, customServer, passwordFallbackMode, setPasswordFallbackMode, passwordFallbackAvailable, rememberMe, setRememberMe, liteTokenLoginSupported, setLiteTokenLoginSupported, sessionExpired, setSessionExpired, sessionEnd, setSessionEnd, outboxLost, setOutboxLost, wipeLost, setWipeLost, refusedWaiting, setRefusedWaiting, expiredDraftsUnsaved, setExpiredDraftsUnsaved, showPassword, setShowPassword, capsLockOn, setCapsLockOn, shakeError, setShakeError, themeMenu, showThemeMenu, savedUsernames, setSavedUsernames, showSuggestions, setShowSuggestions, filteredSuggestions, setFilteredSuggestions, selectedSuggestionIndex, setSelectedSuggestionIndex, oauthMetadata, setOauthMetadata, oauthDiscoveryDone, setOauthDiscoveryDone, oauthDiscoveredFor, setOauthDiscoveredFor, oauthIssuerMismatch, setOauthIssuerMismatch, oauthLoading, setOauthLoading, demoLoading, setDemoLoading, shownError, formId, errorId, suggestionsId, suggestionsHintId, capsLockId, suggestionId, totpBlamed, credentialsBlamed, tokenBlamed, errorProps, suggestionsOpen, pendingServersShown, suggestionsRef, inputRef, justSelectedSuggestion, justRemovedSuggestion, totpInputRef, tokenInputRef, passwordInputRef, prevError, themeMenuRef, themeButtonRef, mobileHandoffPayloadRef };
}

export type LoginFormState = ReturnType<typeof useLoginFormState>;
