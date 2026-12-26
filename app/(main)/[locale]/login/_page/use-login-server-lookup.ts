"use client";

import { useEffect, useCallback } from "react";
import { serverOfSignedInDomain } from "@/lib/auth/login-hint";
import { useAccountStore } from "@/stores/account-store";
import { requestServerDiscovery } from "@/components/auth/login-server-field";
import { normalizeServerInput } from "@/lib/auth/mail-server-address";
import type { LoginConfig } from "./use-login-config";
import type { LoginServerState } from "./use-login-server-state";
import type { LoginFormState } from "./use-login-form-state";

import { toAsciiDomain } from "@/lib/idn";
import type { PublicJmapServerEntry } from "@/lib/admin/jmap-servers";

/** Compare domains in ASCII form, so `bücher.de` matches a configured `xn--bcher-kva.de` and back. */
function domainKey(domain: string): string {
  return toAsciiDomain(domain) ?? domain.trim().toLowerCase();
}

function findServerByDomain(servers: PublicJmapServerEntry[], email: string | undefined): PublicJmapServerEntry | undefined {
  if (!email || !email.includes("@")) return undefined;
  const domain = email.split("@")[1]?.trim();
  if (!domain) return undefined;
  const key = domainKey(domain);
  return servers.find((s) => (s.domains ?? []).some((d) => domainKey(d) === key));
}

/** Finding the server: looked up from the address for a server of one's own, or picked from the configured list by the address's domain. */
export function useLoginServerLookup(page: LoginConfig & LoginServerState & LoginFormState) {
  const { canLookUpServer, configuredServerUrl, customServerMode, formData, hasServerList, jmapEndpoint, jmapServerAutoPickByDomain, jmapServers, loginHint, lookupForAddress, selectedServerId, serverChanging, serverFieldOpen, serverFocusRequest, serverInputRef, serverLookup, serverLookups, serverUrl, setDomainAutoLocked, setJmapEndpoint, setSelectedServerId, setServerEditing, setServerError, setServerFocusRequest, setServerLookup, typedDomain, unsupportedMailProvider } = page;
  // The field starts with the configured server, unless the lookup will fill it in.
  // Lite never looks up, so it starts with the configured server in custom-server mode too.
  useEffect(() => {
    if (canLookUpServer) return;
    if (serverUrl && !jmapEndpoint) {
      setJmapEndpoint(serverUrl);
    }
  }, [serverUrl, jmapEndpoint, canLookUpServer, setJmapEndpoint]);

  /**
   * One lookup per domain while the page is open. A domain an account here already
   * signs in at needs none: the second address there goes to the same server, and
   * Change still picks another. A lookup that couldn't be made isn't kept: the next
   * one asks again.
   */
  const lookUpServer = useCallback((domain: string, address: string): Promise<string | null> => {
    let pending = serverLookups.current.get(domain);
    if (!pending) {
      const known = serverOfSignedInDomain(useAccountStore.getState().accounts, domain);
      pending = known ? Promise.resolve(known) : requestServerDiscovery(address).catch(() => {
        serverLookups.current.delete(domain);
        return null;
      });
      serverLookups.current.set(domain, pending);
    }
    return pending;
  }, [serverLookups]);

  // Look the server up once the address is complete, after a pause in typing.
  const typedAddress = formData.username.trim();
  useEffect(() => {
    if (!typedDomain || unsupportedMailProvider || serverLookup?.domain === typedDomain) return;
    // An address handed over from the first screen is complete: no typing to wait for.
    const delay = loginHint && typedAddress === loginHint ? 0 : 600;
    const timer = setTimeout(() => {
      setServerLookup({ domain: typedDomain, status: "looking", url: null });
      lookUpServer(typedDomain, typedAddress).then((url) => {
        setServerLookup((current) => (current?.domain === typedDomain ? { domain: typedDomain, status: url ? "found" : "failed", url } : current));
      });
    }, delay);
    return () => clearTimeout(timer);
  }, [typedDomain, typedAddress, unsupportedMailProvider, serverLookup?.domain, lookUpServer, loginHint, setServerLookup]);

  useEffect(() => {
    if (serverFocusRequest) serverInputRef.current?.focus();
  }, [serverFocusRequest, serverInputRef]);

  // The field opens by itself when the lookup found nothing, usually after the user
  // already left the address field. Focus goes there, unless they are typing elsewhere.
  const serverFieldOpenedByLookup = canLookUpServer && lookupForAddress?.status === "failed" && !configuredServerUrl && !unsupportedMailProvider;
  useEffect(() => {
    if (!serverFieldOpenedByLookup) return;
    const active = document.activeElement;
    if (active && active.id === "username") return;
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
      if (!(active.id === "password" && !active.value)) return;
    }
    serverInputRef.current?.focus();
  }, [serverFieldOpenedByLookup, typedDomain, serverInputRef]);

  /**
   * The server to sign in to in custom-server mode, looked up now if need be.
   * Null after it opened the field and said what is missing there.
   */
  const resolveCustomServer = async (): Promise<string | null> => {
    setServerError(null);
    if (!serverFieldOpen) {
      if (typedDomain) {
        const url = await lookUpServer(typedDomain, typedAddress);
        setServerLookup({ domain: typedDomain, status: url ? "found" : "failed", url });
        if (url) return url;
      }
      if (configuredServerUrl && (typedDomain || typedAddress)) return configuredServerUrl;
    } else {
      const typed = normalizeServerInput(jmapEndpoint);
      if (typed) return typed;
      // The field opened because the lookup failed, and nothing was typed there: a
      // lookup that couldn't be made before may work by now.
      if (!jmapEndpoint.trim() && !serverChanging && typedDomain && !unsupportedMailProvider && lookupForAddress?.status === "failed") {
        const url = await lookUpServer(typedDomain, typedAddress);
        if (url) {
          setServerLookup({ domain: typedDomain, status: "found", url });
          setServerEditing(false);
          return url;
        }
      }
    }
    setServerEditing(true);
    setServerError(serverFieldOpen && jmapEndpoint.trim() ? "invalid" : "needed");
    setServerFocusRequest((n) => n + 1);
    return null;
  };

  // Initialize selected server when the server list arrives. Picks the first
  // entry; the auto-pick effect below may override based on the email domain.
  useEffect(() => {
    if (!hasServerList) return;
    if (selectedServerId && jmapServers.some((s) => s.id === selectedServerId)) return;
    setSelectedServerId(jmapServers[0].id);
  }, [hasServerList, jmapServers, selectedServerId, setSelectedServerId]);

  // Auto-pick by email domain. Locks the dropdown to the matched server until
  // the user clears the email or types a domain we don't recognize.
  useEffect(() => {
    if (!jmapServerAutoPickByDomain || !hasServerList) return;
    const match = findServerByDomain(jmapServers, formData.username);
    if (match) {
      if (selectedServerId !== match.id) setSelectedServerId(match.id);
      setDomainAutoLocked(true);
    } else {
      setDomainAutoLocked(false);
    }
  }, [jmapServerAutoPickByDomain, hasServerList, jmapServers, formData.username, selectedServerId, setDomainAutoLocked, setSelectedServerId]);
  return { typedAddress, resolveCustomServer };
}

export type LoginServerLookup = ReturnType<typeof useLoginServerLookup>;
