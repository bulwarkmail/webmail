import { isStandaloneDisplayMode } from "@/lib/standalone-display";

/** The protocol links this app opens, each with its page at /protocol/<scheme>. */
export type ProtocolScheme = "mailto" | "webcal";

/** The app's base path, taken from the protocol page's own address. */
export function protocolPathPrefix(scheme: ProtocolScheme): string {
  const marker = `/protocol/${scheme}`;
  const index = window.location.pathname.indexOf(marker);
  return index > 0 ? window.location.pathname.slice(0, index) : "";
}

/** Closes the tab the browser opened for the link, or goes back where the link was clicked. */
export function returnToSourcePage(): void {
  window.close();

  window.setTimeout(() => {
    if (window.history.length > 1) {
      window.history.back();
    }
  }, 150);
}

/** Opens the app for the link in a tab of its own; false when the browser blocked it. */
export function openFallbackAppTab(scheme: ProtocolScheme, raw: string): boolean {
  const url = `${protocolPathPrefix(scheme)}/protocol/${scheme}?url=${encodeURIComponent(raw)}&fallback=1`;
  const opened = window.open(url, "_blank");
  if (!opened) return false;
  opened.opener = null;
  return true;
}

/** Whether the link opened over a page in a browser tab, which should be given back. */
export function shouldOpenFallbackAppTab(): boolean {
  return !isStandaloneDisplayMode() && window.history.length > 1;
}
