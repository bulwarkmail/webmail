"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { AppWindow, Columns2, ExternalLink, type AppIcon } from "@/components/icons";
import { knownWopiStatus } from "@/hooks/use-wopi-status";
import { fileExtension } from "@/lib/file-name-rules";
import { useIsEmbedded } from "@/hooks/use-is-embedded";
import { usePaneId } from "@/hooks/use-pane-context";
import { usePopoutsAvailable } from "@/hooks/use-popouts-available";
import { getDesktopBridge } from "@/lib/desktop/bridge";
import { previewsAsDocument, type OpenDocumentOptions } from "@/lib/documents/open-document";
import { documentWindowsAvailable } from "@/lib/popout/support";

/** Where a file can open besides its usual place, as a menu lists it. */
export interface DocumentPlaceEntry {
  key: "tab" | "side" | "window";
  label: string;
  icon: AppIcon;
  options: Pick<OpenDocumentOptions, "place" | "tab">;
}

/**
 * Tabs offers a tab and the other pane. Editable office files also have the
 * browser tab offered in the other layouts. Attachments are read-only.
 */
export function useDocumentPlaces(): (file: { name: string; type?: string; inEditor: boolean; readOnly?: boolean }) => DocumentPlaceEntry[] {
  const t = useTranslations("documents");
  const tTabs = useTranslations("pro_tabs");
  const inPro = useIsEmbedded();
  const pane = usePaneId();
  const windows = usePopoutsAvailable("compose");
  return useCallback(({ name, type, inEditor, readOnly }) => {
    if (!inEditor && !previewsAsDocument(name, type)) return [];
    const places: DocumentPlaceEntry[] = inPro ? [
      { key: "tab", label: tTabs("open_in_tab"), icon: AppWindow, options: { place: "here", tab: { pane: pane ?? undefined } } },
      { key: "side", label: tTabs("open_to_side"), icon: Columns2, options: { place: "here", tab: { pane: pane === "split" ? "main" : "split" } } },
    ] : [];
    if (!windows || !documentWindowsAvailable()) return places;
    const edits = inEditor && !readOnly && knownWopiStatus()?.editExtensions.includes(fileExtension(name));
    if (inPro && (!edits || getDesktopBridge())) return places;
    if (getDesktopBridge()) return [{ key: "window", label: t(edits ? "edit_in_window" : "view_in_window"), icon: ExternalLink, options: { place: "window" } }];
    return [...places, { key: "window", label: t(edits ? "edit_in_browser_tab" : "view_in_browser_tab"), icon: ExternalLink, options: { place: "browser-tab" } }];
  }, [inPro, pane, windows, t, tTabs]);
}
