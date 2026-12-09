"use client";

import {
  APP_SEARCH_PAUSE_MS,
  PluginAppSearchResults,
  usePluginAppSearchResults,
} from "@/components/plugins/plugin-app-search-results";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import {
  fileNodeIdOnDrive,
  fileSearchHook,
  type FileSearchFolder,
  type ProvidedFileSearchResult,
} from "@/lib/plugin-file-search-results";

/** ms the search bar must rest before plugins are asked (APP_SEARCH_PAUSE_MS). */
export const FILE_SEARCH_PAUSE_MS = APP_SEARCH_PAUSE_MS;

/**
 * Plugins' results (onProvideFileSearchResults) for what is typed in the
 * Files search bar, for the open folder; see usePluginAppSearchResults. A new
 * folder clears the entries at once, as they name another folder's files.
 */
export function usePluginFileSearchResults(
  query: string,
  folder: FileSearchFolder,
  enabled: boolean,
): { results: ProvidedFileSearchResult[]; pending: boolean } {
  const scope = `${folder.id ?? ""}\u0000${folder.path}`;
  return usePluginAppSearchResults(fileSearchHook, query, scope, { folder }, enabled);
}

interface PluginFileSearchResultsProps {
  query: string;
  folder: FileSearchFolder;
  results: ProvidedFileSearchResult[];
  pending: boolean;
  /** The drive on screen, which opens an entry's file when it reads the file's account. */
  client: IJMAPClient | null;
  /** Opens a node of the drive by the id the Files store lists it under, as a recent file opens. */
  onOpenFile: (id: string) => void;
}

/**
 * The entries plugins returned for the Files search bar, above the folder's
 * list. A click on an entry naming a file the drive on screen reads opens it;
 * any other goes back to the plugin that gave the entry as onAction (surface
 * file-search-results) with the query and the folder.
 */
export function PluginFileSearchResults({ query, folder, results, pending, client, onOpenFile }: PluginFileSearchResultsProps) {
  const open = (r: ProvidedFileSearchResult) => {
    const id = r.file && client ? fileNodeIdOnDrive(r.file, client) : null;
    if (!id) return false;
    onOpenFile(id);
    return true;
  };
  return (
    <PluginAppSearchResults surface="file-search-results" results={results} pending={pending} context={{ query, folder }} onOpen={open} />
  );
}
