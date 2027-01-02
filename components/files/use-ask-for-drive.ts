"use client";

import { useCallback, useEffect } from "react";
import { useAskInPlace, type AskInPlace, type AskInPlaceOptions } from "@/components/ui/ask-in-place";
import { isFullCatalogReady, waitForFullCatalog } from "@/i18n/catalog-ready";
import { useFileStore } from "@/stores/file-store";

const openDrive = () => useFileStore.getState().currentAccountId;

/**
 * `useAskInPlace` for the files of the login that is open. Every login has a trash, and ids
 * repeat between them: once another login's files are open the question is gone, and one
 * still waiting for its texts isn't asked.
 */
export function useAskForDrive(): AskInPlace {
  const drive = useFileStore((s) => s.currentAccountId);
  const { confirm: ask, dismiss, ...rest } = useAskInPlace();
  useEffect(() => dismiss, [drive, dismiss]);

  const confirm = useCallback(async (input: AskInPlaceOptions | (() => AskInPlaceOptions)) => {
    const asked = openDrive();
    if (!isFullCatalogReady()) await waitForFullCatalog();
    if (openDrive() !== asked) return false;
    return await ask(input) && openDrive() === asked;
  }, [ask]);

  return { confirm, dismiss, ...rest };
}
