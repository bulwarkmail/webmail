"use client";

import { useSyncExternalStore } from "react";
import { createListeners } from "@/lib/listeners";

// The deferred host keeps subscriptions up to date across page changes.
// Only its prompt belongs to the current page, above the workspace.
const changes = createListeners();
let slot: HTMLDivElement | null = null;
const current = () => slot;

function mount(element: HTMLDivElement) {
  slot = element;
  changes.notify();
  return () => {
    if (slot !== element) return;
    slot = null;
    changes.notify();
  };
}

export function PushPromptSlot() {
  return <div ref={mount} data-push-prompt-slot="" className="shrink-0 empty:hidden" />;
}

export function usePushPromptSlot() {
  return useSyncExternalStore(changes.subscribe, current, () => null);
}
