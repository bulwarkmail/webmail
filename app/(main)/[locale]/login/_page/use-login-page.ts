"use client";

import { useLoginShell } from "./use-login-shell";
import { useLoginTarget } from "./use-login-target";
import { useLoginHandoff } from "./use-login-handoff";
import { useLoginConfig } from "./use-login-config";
import { useLoginServerState } from "./use-login-server-state";
import { useLoginFormState } from "./use-login-form-state";
import { useLoginLiteProbes } from "./use-login-lite-probes";
import { useLoginServerLookup } from "./use-login-server-lookup";
import { useLoginFeedback } from "./use-login-feedback";
import { useLoginSignedIn } from "./use-login-signed-in";
import { useLoginSuggestions } from "./use-login-suggestions";
import { useLoginOAuthDiscovery } from "./use-login-oauth-discovery";
import { useLoginServerSso } from "./use-login-server-sso";
import { useLoginSsoTriggers } from "./use-login-sso-triggers";
import { useLoginChrome } from "./use-login-chrome";

/**
 * Everything the login page holds, in the order its hooks (and their effects)
 * run. Each hook sees what the ones before it hold.
 */
export function useLoginPage() {
  const shell = useLoginShell();
  const target = { ...shell, ...useLoginTarget(shell) };
  const handoff = { ...target, ...useLoginHandoff(target) };
  const config = { ...handoff, ...useLoginConfig(handoff) };
  const serverState = { ...config, ...useLoginServerState(config) };
  const formState = { ...serverState, ...useLoginFormState(serverState) };
  const liteProbes = { ...formState, ...useLoginLiteProbes(formState) };
  const serverLookup = { ...liteProbes, ...useLoginServerLookup(liteProbes) };
  const feedback = { ...serverLookup, ...useLoginFeedback(serverLookup) };
  const signedIn = { ...feedback, ...useLoginSignedIn(feedback) };
  const suggestions = { ...signedIn, ...useLoginSuggestions(signedIn) };
  const oauthDiscovery = { ...suggestions, ...useLoginOAuthDiscovery(suggestions) };
  const serverSso = { ...oauthDiscovery, ...useLoginServerSso(oauthDiscovery) };
  const ssoTriggers = { ...serverSso, ...useLoginSsoTriggers(serverSso) };
  return { ...ssoTriggers, ...useLoginChrome(ssoTriggers) };
}

export type LoginPage = ReturnType<typeof useLoginPage>;
