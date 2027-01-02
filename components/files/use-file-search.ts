"use client";

import { useEffect, useMemo, useState } from "react";
import { APP_SEARCH_PAUSE_MS } from "@/components/plugins/plugin-app-search-results";
import { useBrowserOnline } from "@/hooks/use-browser-online";
import { debug } from "@/lib/debug";
import { findTrashFolder } from "@/lib/files-trash";
import { findInsideFiles, loadFileListing, nodesById, type FilesFoundInside } from "@/lib/global-search/providers/files";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { fileNodeKind } from "@/lib/jmap/filenode-kind";
import type { FileNode } from "@/lib/jmap/types";
import { wordMatcher } from "@/lib/word-matcher";
import { isSharedFilesPage, nodeToResource, useFileStore, type FileResource } from "@/stores/file-store";

const PAGE = 50;

export interface FoundFile {
  resource: FileResource;
  /** The names of the folders it is in, from the top of its drive. */
  folders: string[];
}

export interface FileSearch {
  /** Found by name, in the folders below the open one. */
  named: FoundFile[];
  /** Found by what is in them. */
  inside: FoundFile[];
  /** Still waiting for the server. */
  pending: boolean;
  /** Only names were searched: no connection, or a server that doesn't search inside files. */
  namesOnly: boolean;
  /** The search inside files broke off. */
  failed: boolean;
  hasMore: boolean;
  more: () => void;
  retry: () => void;
}

interface FileSearchOptions {
  query: string;
  client: IJMAPClient | null;
  /** The login whose drive `client` reads. */
  login: string | null;
  /** The open folder, null at the top of the drive. */
  folderId: string | null;
  /** What the list above shows already. */
  listed: ReadonlySet<string>;
  /** The files of the open folder, by name filter or not. */
  resources: readonly FileResource[];
  showHidden: boolean;
  enabled: boolean;
}

/**
 * The folder names above `node` up to the top of its drive, or null when it
 * isn't somewhere below `folderId`, is in the trash, or stands in a hidden
 * folder that isn't shown.
 */
function foldersAbove(node: FileNode, byId: ReadonlyMap<string, FileNode>, folderId: string | null, trashId: string | undefined, showHidden: boolean): string[] | null {
  if (node.discoverableOnly || node.id === trashId || fileNodeKind(node) === "symlink") return null;
  const names: string[] = [];
  let below = folderId === null;
  let hidden = node.name.startsWith(".");
  const seen = new Set([node.id]);
  for (let at = node.parentId ? byId.get(node.parentId) : undefined; at && !seen.has(at.id); at = at.parentId ? byId.get(at.parentId) : undefined) {
    if (at.id === trashId) return null;
    seen.add(at.id);
    names.unshift(at.name);
    if (at.id === folderId) below = true;
    // Being in a hidden folder already, its files show.
    if (folderId === null || !below) hidden ||= at.name.startsWith(".");
  }
  return below && (showHidden || !hidden) ? names : null;
}

/**
 * What the Files search finds beyond the open folder's list: names in the
 * folders below at once, from the listing, and what is inside files once
 * typing pauses, from the server.
 */
export function useFileSearch({ query, client, login, folderId, listed, resources, showHidden, enabled }: FileSearchOptions): FileSearch {
  const text = enabled && client ? query.trim() : "";
  const online = useBrowserOnline();
  // New with every listing of the drive, so also after a change made elsewhere.
  const version = useFileStore((s) => s.allFolders);
  const page = isSharedFilesPage(folderId);
  const scope = `${login ?? ""}\u0000${folderId ?? ""}`;
  const key = `${scope}\u0000${text}`;

  const [listing, setListing] = useState<{ client: IJMAPClient; nodes: FileNode[] } | null>(null);
  const [answer, setAnswer] = useState<(Omit<FilesFoundInside, "nodes"> & { scope: string; key: string }) | null>(null);
  const [paging, setPaging] = useState({ key: "", pages: 1 });
  const [attempt, setAttempt] = useState(0);
  const limit = PAGE * (paging.key === key ? paging.pages : 1);

  const active = text !== "";
  useEffect(() => {
    if (!active || !client) return;
    let live = true;
    loadFileListing({ localAccountId: login ?? "", client }).then(
      (nodes) => { if (live) setListing({ client, nodes }); },
      // The search inside files needs the listing too and says so.
      () => {},
    );
    return () => { live = false; };
  }, [active, client, login, version]);

  useEffect(() => {
    if (!text || !client) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      findInsideFiles({ localAccountId: login ?? "", client }, text, {
        ...(page ? { accountId: folderId?.split(":")[0] } : { folderId }), limit, signal: controller.signal,
      }).then(({ nodes, ...rest }) => {
        if (controller.signal.aborted) return;
        setListing({ client, nodes });
        setAnswer({ ...rest, scope, key });
      }, (error: unknown) => {
        if (controller.signal.aborted) return;
        debug.warn("files", "Search inside files failed; showing names only", error);
        setAnswer({ found: [], hasMore: false, supported: true, failed: true, scope, key });
      });
    }, APP_SEARCH_PAUSE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [text, client, login, folderId, page, limit, scope, key, version, online, attempt]);

  const nodes = listing?.client === client ? listing.nodes : null;
  // While the text changes, what was found for the last one stays until the next answer.
  const shown = active && answer?.scope === scope ? answer : null;

  return useMemo(() => {
    const named: FoundFile[] = [];
    const inside: FoundFile[] = [];
    if (active && nodes) {
      const byId = nodesById(nodes);
      const trashId = findTrashFolder(nodes)?.id;
      const matches = wordMatcher(text);
      const onPage = page ? new Set(resources.map((r) => r.id)) : null;
      const place = (node: FileNode) => (listed.has(node.id) || (onPage && !onPage.has(node.id)) ? null
        : foldersAbove(node, byId, page ? null : folderId, trashId, showHidden));
      for (const node of nodes) {
        if (!matches(node.name)) continue;
        const folders = place(node);
        if (folders) named.push({ resource: nodeToResource(node), folders });
      }
      named.sort((a, b) => Number(b.resource.isDirectory) - Number(a.resource.isDirectory) || a.resource.name.localeCompare(b.resource.name, undefined, { numeric: true, sensitivity: "base" }));
      for (const node of shown?.found ?? []) {
        if (matches(node.name)) continue;
        const folders = place(byId.get(node.id) ?? node);
        if (folders) inside.push({ resource: nodeToResource(byId.get(node.id) ?? node), folders });
      }
    }
    return {
      named: named.slice(0, limit),
      inside,
      pending: active && answer?.key !== key,
      namesOnly: !!shown && !shown.supported,
      failed: !!shown?.failed,
      hasMore: named.length > limit || !!shown?.hasMore,
      more: () => setPaging((p) => ({ key, pages: p.key === key ? p.pages + 1 : 2 })),
      retry: () => { setAnswer(null); setAttempt((n) => n + 1); },
    };
  }, [active, nodes, text, page, resources, listed, folderId, showHidden, shown, limit, answer, key]);
}
