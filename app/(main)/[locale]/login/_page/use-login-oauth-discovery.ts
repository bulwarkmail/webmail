"use client";

import { useEffect } from "react";
import { apiFetch } from "@/lib/browser-navigation";
import { type OAuthMetadata } from "@/lib/oauth/discovery";
import type { LoginServerState } from "./use-login-server-state";
import type { LoginFormState } from "./use-login-form-state";

/** The provider's metadata for the selected server, looked up through this server. */
export function useLoginOAuthDiscovery(page: LoginServerState & LoginFormState) {
  const { effectiveOauthIssuerUrl, selectedServer, serverOauthEnabled, serverUrl, setOauthDiscoveredFor, setOauthDiscoveryDone, setOauthIssuerMismatch, setOauthMetadata } = page;
  useEffect(() => {
    if (!serverOauthEnabled || !serverUrl) return;
    setOauthDiscoveryDone(false);
    setOauthMetadata(null);
    setOauthIssuerMismatch(false);
    setOauthDiscoveredFor(null);
    const discovering = `${serverUrl}#${selectedServer?.id ?? ""}`;
    const controller = new AbortController();
    // Discover via our own origin rather than fetching the IdP's /.well-known/*
    // documents directly from the browser. A direct cross-origin discovery
    // fetch is subject to CORS, and providers like Authentik serve those
    // documents without Access-Control-Allow-Origin, so the browser blocks the
    // response and login breaks (issue #382). The proxy runs discovery server
    // side where CORS does not apply.
    const query = selectedServer?.id ? `?server_id=${encodeURIComponent(selectedServer.id)}` : "";
    apiFetch(`/api/auth/oauth/metadata${query}`, { signal: controller.signal })
      .then(async (res) => {
        if (res.ok) return { metadata: (await res.json()) as OAuthMetadata, issuerMismatch: false };
        const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
        return { metadata: null, issuerMismatch: body?.error === "issuer_mismatch" };
      })
      .then(({ metadata, issuerMismatch }) => {
        setOauthMetadata(metadata);
        setOauthIssuerMismatch(issuerMismatch);
        setOauthDiscoveryDone(true);
        setOauthDiscoveredFor(discovering);
      })
      .catch((err) => {
        if (err?.name === "AbortError") return;
        setOauthMetadata(null);
        setOauthDiscoveryDone(true);
        setOauthDiscoveredFor(discovering);
      });
    return () => controller.abort();
  }, [serverOauthEnabled, serverUrl, effectiveOauthIssuerUrl, selectedServer?.id, setOauthDiscoveredFor, setOauthDiscoveryDone, setOauthIssuerMismatch, setOauthMetadata]);
  return {  };
}

export type LoginOAuthDiscovery = ReturnType<typeof useLoginOAuthDiscovery>;
