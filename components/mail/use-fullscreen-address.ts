"use client";

import { useEffect } from "react";
import { type ThreadGroup, type Email } from "@/lib/jmap/types";

export interface FullscreenAddressInput {
  /** The address is left as loaded while the page applies the link it was loaded on. */
  addressHeld: boolean;
  conversationThread: ThreadGroup | null;
  fullscreenReading: boolean;
  isEmbedded: boolean;
  proInterfaceActive: boolean;
  selectedEmail: Email | null;
  setFullscreenReading: React.Dispatch<React.SetStateAction<boolean>>;
  showComposer: boolean;
}

/**
 * Fullscreen reading and the address: left once nothing is open, and kept in
 * the address as `?view=fullscreen`.
 */
export function useFullscreenAddress({
  addressHeld, conversationThread, fullscreenReading, isEmbedded, proInterfaceActive, selectedEmail, setFullscreenReading,
  showComposer,
}: FullscreenAddressInput) {
  // Leaving fullscreen reading: once nothing is open in the viewer any more
  // (message closed, composer closed), fall back to the normal layout.
  useEffect(() => {
    if (fullscreenReading && !selectedEmail && !showComposer && !conversationThread) {
      setFullscreenReading(false);
    }
  }, [fullscreenReading, selectedEmail, showComposer, conversationThread, setFullscreenReading]);

  // Keep the `?view=fullscreen` marker in step with the toggle. The history
  // keeper only rewrites the URL when the nav snapshot (mailbox/message)
  // changes, so toggling fullscreen on an open message would otherwise leave
  // the address bar - and any reload of it - on the normal view.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (isEmbedded || proInterfaceActive || addressHeld) return;
    const { pathname, search } = window.location;
    const params = new URLSearchParams(search);
    const has = params.get("view") === "fullscreen";
    const want = fullscreenReading && /\/mail\/message\//.test(pathname);
    if (want === has) return;
    if (want) params.set("view", "fullscreen");
    else params.delete("view");
    const qs = params.toString();
    window.history.replaceState(window.history.state, "", `${pathname}${qs ? `?${qs}` : ""}`);
  }, [addressHeld, fullscreenReading, isEmbedded, proInterfaceActive, selectedEmail]);
  return {  };
}
