// Results plugins add to what is typed in the Files search bar through
// onProvideFileSearchResults, drawn as a block above the open folder's list
// (components/files/plugin-file-search-results.tsx). The Files user of the
// app search core (lib/plugin-app-search-results.ts): what is Files' own here
// is the hook, the folder the bar filters and the file node an entry names.

import { fileHooks } from './plugin-hooks';
import type { IJMAPClient } from './jmap/client-interface';
import type { ExternalFileSearchResult, SearchResultFile } from './plugin-types';
import { jmapId } from './plugin-search-results';
import { checkAppSearchResults, type AppSearchHook, type ProvidedAppSearchResult } from './plugin-app-search-results';

/** An entry as the host keeps it: checked, with the plugin that gave it. */
export interface ProvidedFileSearchResult extends ProvidedAppSearchResult {
  /** The file node a click opens in Files when the drive on screen reads it. */
  file?: SearchResultFile;
}

/** The folder the search bar filters: its id (null at the top of the drive) and its path. */
export interface FileSearchFolder {
  id: string | null;
  path: string;
}

/** The file node an entry names, or null for anything that is not one; a bad account drops the node. */
function file(value: unknown): SearchResultFile | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const id = jmapId(raw.id);
  if (!id) return null;
  if (raw.accountId === undefined) return { id };
  const accountId = jmapId(raw.accountId);
  return accountId ? { id, accountId } : null;
}

/**
 * One plugin's answer, checked as the app search core checks it
 * (lib/plugin-app-search-results.ts), with the file node an entry names. A bad
 * node drops the node, not the entry: a click then goes back to the plugin.
 */
export function checkFileSearchResults(pluginId: string, value: unknown): ProvidedFileSearchResult[] {
  return checkAppSearchResults(pluginId, value, (entry) => {
    const node = file(entry.file);
    return node ? { file: node } : {};
  });
}

/** The Files search bar's hook, as the app search core asks it. */
export const fileSearchHook: AppSearchHook<ProvidedFileSearchResult> = {
  get size() { return fileHooks.onProvideFileSearchResults.size; },
  ask: (context) => fileHooks.onProvideFileSearchResults.collect([] as ExternalFileSearchResult[], context),
  check: checkFileSearchResults,
};

/**
 * The id the Files store lists a named node under when the drive on screen
 * (`client`) reads its account, or null when it does not. Its own files
 * account (also when the entry names none) lists the node under its id; an
 * account shared with the user, read with the filenode capability, under
 * "<account>:<id>" (listAllFileNodesAcrossAccounts). Ids repeat across
 * accounts, so a node of any other account is never opened: the click goes
 * back to the plugin.
 */
export function fileNodeIdOnDrive(node: SearchResultFile, client: IJMAPClient): string | null {
  if (!node.accountId || node.accountId === client.getFilesAccountId()) return node.id;
  const shared = client.getSharedAccounts().some((a) => a.id === node.accountId && a.capabilities.filenode);
  return shared ? `${node.accountId}:${node.id}` : null;
}
