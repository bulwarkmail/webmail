import { apiFetch } from "@/lib/browser-navigation";
import { buildMobileHandoffUrl, desktopHandoffTarget } from "@/lib/auth/mobile-handoff";
import { confirmMobileHandoffCodeUrl } from "@/lib/auth/mobile-handoff-client";
import { clearMobileHandoff } from "@/lib/auth/parked-sign-in";

/** The provider's answer on the callback address. */
export interface AuthorizationAnswer {
  code: string;
  state: string;
  /** RFC 9207: the issuer that answered, so the server can refuse a code from another one. */
  iss: string | null;
}

/** A sign-in started for the mobile or desktop app, waiting for the user to confirm the handoff (lib/auth/mobile-handoff.ts). */
export interface PendingHandoff {
  url: string | null;
  resolveUrl?: () => Promise<string | null>;
  username: string;
  /** The desktop app's: what ends it, if the user says no or leaves. */
  desktop?: { code: string; target: string; state: string };
}

/** Hand the answer to a server route that redeems the code with the verifier it kept. */
function postAnswer(path: string, { code, state, iss }: AuthorizationAnswer): Promise<Response> {
  return apiFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ code, state, ...(iss ? { iss } : {}) }),
  });
}

/**
 * Step-up re-auth for device pairing: the server confirms the fresh sign-in
 * (sets the short-lived pairing proof cookie), and the Security settings
 * resume the QR generation when they see the flag. False when it failed.
 */
export async function confirmPairReauth(answer: AuthorizationAnswer): Promise<boolean> {
  try {
    const res = await postAnswer("/api/auth/reauth/sso/complete", answer);
    if (!res.ok) return false;
    try {
      sessionStorage.setItem("pair_reauth_done", "1");
    } catch { /* ignore */ }
    return true;
  } catch {
    return false;
  }
}

/** The one-time code a sign-in for the installed web app ends with, or null. */
export async function redeemWebAppCode(answer: AuthorizationAnswer): Promise<string | null> {
  const res = await postAnswer("/api/auth/sso/complete", answer);
  const data = res.ok ? await res.json() : null;
  return typeof data?.web_app_code === "string" ? data.web_app_code : null;
}

/**
 * The server-side sign-in for the mobile or desktop app: the server's answer
 * becomes what the consent screen shows and where a yes goes. The tokens
 * are read out of the answer here rather than through loginWithServerSso,
 * which would sign this browser in; the server's mobile-flow branch (keyed
 * on the pending cookie) skips the refresh-token cookie for the same reason.
 * Null when the sign-in failed. `onAnswered` runs when the user says yes.
 */
export async function mobileHandoffFrom(
  answer: AuthorizationAnswer,
  target: string,
  mobileState: string | null,
  onAnswered: () => void,
): Promise<PendingHandoff | null> {
  try {
    const res = await postAnswer("/api/auth/sso/complete", answer);
    if (!res.ok) return null;
    const data = await res.json();
    if (typeof data.mobile_handoff_code === "string" && data.mobile_handoff_code) {
      // The app sent a PKCE challenge: the server kept the tokens and
      // the link carries only a one-time code (bulwarkmail.org/docs/development/mobile-handoff).
      // The code starts working when the user confirms.
      const handoffCode: string = data.mobile_handoff_code;
      const handoffState = typeof data.mobile_state === "string" ? data.mobile_state : mobileState ?? "";
      clearMobileHandoff();
      const desktopTarget = desktopHandoffTarget(target);
      return {
        url: null,
        resolveUrl: () => {
          onAnswered();
          return confirmMobileHandoffCodeUrl({
            target,
            code: handoffCode,
            state: handoffState,
          });
        },
        ...(desktopTarget ? { desktop: { code: handoffCode, target: desktopTarget, state: handoffState } } : {}),
        // Who is being handed over, where the server could say. Its address otherwise.
        username: desktopTarget && typeof data.account === "string" && data.account
          ? data.account
          : typeof data.server_url === "string" ? data.server_url : "",
      };
    }
    const serverUrl = data.server_url as string | undefined;
    const accessToken = data.access_token as string | undefined;
    const tokenEndpoint = data.token_endpoint as string | undefined;
    const clientId = data.client_id as string | undefined;
    if (!serverUrl || !accessToken || !tokenEndpoint || !clientId) return null;
    const fragment = new URLSearchParams({
      flow: "oauth",
      server_url: serverUrl,
      access_token: accessToken,
      token_endpoint: tokenEndpoint,
      client_id: clientId,
      state: mobileState ?? "",
    });
    if (typeof data.refresh_token === "string") {
      fragment.set("refresh_token", data.refresh_token);
    }
    if (typeof data.expires_in === "number") {
      fragment.set("expires_in", String(data.expires_in));
    }
    clearMobileHandoff();
    // Shown to the user first; the navigation happens on their confirmation.
    return {
      url: buildMobileHandoffUrl(target, Object.fromEntries(fragment)),
      // The complete route names the account's server, not the user.
      username: typeof data.username === "string" ? data.username : serverUrl,
    };
  } catch {
    return null;
  }
}
