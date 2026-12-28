"use client";

import { useAuthGate } from "@/hooks/use-auth-gate";
import { useEffect, useRef, useCallback } from "react";
import { useFileStore, linkedPreviewResource } from "@/stores/file-store";
import { useRefreshGesture } from "@/hooks/use-refresh-gesture";
import { type FilesDeepLink, parseFilesPath } from "@/lib/deep-links";
import { consumePendingDeepLinkEntry, subscribePendingDeepLink } from "@/lib/deep-link-handoff";
import { toast } from "@/stores/toast-store";
import { useProInterfaceActive } from "@/components/pro/pro-interface-redirect";
import type { AccountEntry } from "@/stores/account-store";
import { useAuthStore } from "@/stores/auth-store";
import { isFilePreviewable } from "@/lib/file-preview";
import { getFilesSettings } from "@/components/files/files-settings";
import type { FilesShell } from "./use-files-shell";

/**
 * The login whose files the Pro tab opens without asking: the one chosen in
 * Settings > Files while it is signed in, else the only one there is. One that
 * waits for a new sign-in has no files to show; one still connecting counts, or a second
 * login would find the first one's files open instead of the choice.
 */
function loginToOpen(accounts: readonly AccountEntry[], activeAccountId: string | null): string | null {
  const usable = accounts.filter((account) => account.isConnected || !(account.awaitingSignIn || account.hasError));
  if (accounts.length === 0) return activeAccountId;
  const chosen = getFilesSettings().defaultAccount;
  // The chosen one waits for a sign-in: the choice shows it, rather than another account's files.
  if (chosen !== null && accounts.some((account) => account.id === chosen)) return usable.some((account) => account.id === chosen) ? chosen : null;
  return usable.length === 1 ? usable[0].id : null;
}

/** Starting Files for the account, refresh, and the links that open a folder, a shared item or a preview. */
export function useFilesLinks(shell: FilesShell) {
  const { accounts, activeAccountId, checkSupport, choosingLogin, client, filesBootstrapRef, initClient, initedAccountRef, isAuthenticated, isEmbedded, linkSegments, migrateLegacyFlatNodes, navigate, navigateByPath, openSharedNode, refresh, resources, setPreviewFile, supportsFiles, t, tDeepLink } = shell;
  useAuthGate();

  // The link still to follow, see "Deep links" below.
  const filesLinkRef = useRef<FilesDeepLink | null>(null);
  // The Pro tab on a login's drive. False when that login isn't connected.
  const openLogin = useCallback((login: string): boolean => {
    const store = useFileStore.getState();
    if (store.client && store.currentAccountId === login) return true;
    const { getClientForAccount, activeAccountId: active, client: activeClient } = useAuthStore.getState();
    const loginClient = getClientForAccount(login) ?? (login === active ? activeClient : null);
    if (!loginClient) return false;
    store.initClient(loginClient, login);
    // Asked again for this login: the start below then lists its files.
    useFileStore.setState({ supportsFiles: null });
    return true;
  }, []);

  // Initialize JMAP files client. In the Pro shell, all connected accounts
  // are surfaced as top-level folders at the root, so we *don't* auto-attach
  // to the active account - the user picks one explicitly.
  useEffect(() => {
    if (!isAuthenticated || !client) return;
    // Re-run when the ACTIVE account changes (Pro multi-account switch), not
    // just once - otherwise the previous account's files linger until a manual
    // Home click.
    if (initedAccountRef.current === activeAccountId) return;
    const switched = initedAccountRef.current !== undefined;
    initedAccountRef.current = activeAccountId;
    if (isEmbedded) {
      // Another login on top changes nothing here: this tab shows the login picked in it.
      const store = useFileStore.getState();
      if (switched && store.currentAccountId && useAuthStore.getState().getClientForAccount(store.currentAccountId)) return;
      const wanted = filesLinkRef.current?.login ?? (choosingLogin ? null : loginToOpen(accounts, activeAccountId));
      if (!wanted || !openLogin(wanted)) store.clearClient();
    } else {
      if (switched) {
        // Drop the previous account's attached view so its files don't linger,
        // and let the bootstrap effect below re-list for the new account.
        useFileStore.getState().clearClient();
        filesBootstrapRef.current = false;
      }
      initClient(client, activeAccountId);
    }
  }, [isAuthenticated, client, initClient, activeAccountId, isEmbedded, filesBootstrapRef, initedAccountRef, openLogin, accounts, choosingLogin]);

  // After a reload the logins connect one by one. The one a link is into, or the only
  // to open, may be the last. Not while the user went back to choose another.
  useEffect(() => {
    if (!isEmbedded || !isAuthenticated || !client) return;
    const wanted = filesLinkRef.current?.login ?? (choosingLogin || useFileStore.getState().currentAccountId ? undefined : loginToOpen(accounts, activeAccountId));
    if (wanted) openLogin(wanted);
  }, [isEmbedded, isAuthenticated, client, accounts, activeAccountId, openLogin, choosingLogin]);

  // Intercept browser refresh gestures (F5, Ctrl/Cmd+R, pull-to-refresh)
  // and refresh files via JMAP instead of reloading the page.
  const { indicator: refreshIndicator } = useRefreshGesture({
    enabled: isAuthenticated && !!client && supportsFiles === true,
    onRefresh: async () => {
      await refresh();
    },
  });

  // ---- Deep links (#733) ---------------------------------------------------
  // `/files/<folder>/<sub>` walks the drive to that folder; `?preview=<name>`
  // opens a file there once the listing arrives. The link is parked on mount
  // and claimed by whichever of the two paths below gets there first: the
  // bootstrap that runs after a capability check on a cold load, or the effect
  // for when the store already knows files are supported.
  // The file to preview once its listing arrives: `name`, and for a link
  // into a shared drive the id the link names (`?shared=`), see the preview
  // effect below.
  const pendingPreviewRef = useRef<{ name: string; sharedId?: string } | null>(null);
  useEffect(() => {
    // Inside the Pro shell the route is /pro, so the segments arrive through
    // the handoff the redirect parked rather than as route params.
    const entry = linkSegments ? { segments: linkSegments } : consumePendingDeepLinkEntry('files');
    if (!entry) return;
    const link = parseFilesPath(entry.segments, new URLSearchParams(entry.search ?? window.location.search));
    // Never overwrite with null: this effect re-runs (twice on mount under
    // StrictMode) and the handoff only yields its segments once.
    if (link) filesLinkRef.current = link;
    if (isEmbedded && link?.login) openLogin(link.login);
  }, [linkSegments, isEmbedded, openLogin]);

  const takeFilesLink = useCallback(() => {
    const link = filesLinkRef.current;
    filesLinkRef.current = null;
    if (link?.preview) pendingPreviewRef.current = { name: link.preview, sharedId: link.shared };
    return link;
  }, []);

  // A node of a drive shared with the user has no path under the user's own
  // root, so its link names it by id and the store opens where it is listed.
  // False when it is gone or no longer shared.
  const openSharedLink = useCallback(async (id: string): Promise<boolean> => {
    if (await openSharedNode(id, (name) => t("shared_files_from", { name }))) return true;
    toast.error(tDeepLink(pendingPreviewRef.current !== null ? "file_not_found" : "folder_not_found"));
    // Not a file of the same name in whatever folder is open instead.
    pendingPreviewRef.current = null;
    return false;
  }, [openSharedNode, t, tDeepLink]);
  const openSharedLinkRef = useRef(openSharedLink);
  openSharedLinkRef.current = openSharedLink;

  // Links arriving after mount are delivered live. The Pro shell keeps this
  // surface mounted for the whole session, and so does Next for the standard
  // page when a link changes only the query (`?shared=`), while the route is
  // read on mount only. The bootstrap has already run by then - walk the
  // drive directly and let the preview effect below claim `pendingPreviewRef`
  // once the listing lands. While the Pro interface is on, the standard
  // instance renders only during a cold-load redirect and must not steal the
  // link parked for the Pro one.
  const proInterfaceActive = useProInterfaceActive();
  const navigateByPathRef = useRef(navigateByPath);
  navigateByPathRef.current = navigateByPath;
  useEffect(() => {
    if (!isEmbedded && proInterfaceActive) return;
    return subscribePendingDeepLink('files', (segments, search) => {
      const link = parseFilesPath(segments, new URLSearchParams(search ?? window.location.search));
      if (!link) return;
      // Into another login's drive: its start below follows the link once it is open.
      if (isEmbedded && link.login && link.login !== useFileStore.getState().currentAccountId) {
        filesLinkRef.current = link;
        if (!openLogin(link.login)) {
          filesLinkRef.current = null;
          toast.error(tDeepLink(link.preview ? "file_not_found" : "folder_not_found"));
        }
        return;
      }
      if (link.preview) pendingPreviewRef.current = { name: link.preview, sharedId: link.shared };
      if (link.shared) void openSharedLinkRef.current(link.shared);
      else void navigateByPathRef.current(link.path);
    });
  }, [isEmbedded, proInterfaceActive, openLogin, tDeepLink]);

  // Check support and load the first listing after the client is initialized.
  // One effect, run once: `checkSupport` publishes `supportsFiles` before it
  // resolves, so splitting the cold path from the warm one would have them
  // race - the warm one following the deep link while the cold one, a tick
  // later, listed the root on top of it.
  const storeClient = useFileStore(s => s.client);
  // In the Pro shell each account picked starts its files anew.
  const startedClientRef = useRef(storeClient);
  useEffect(() => {
    if (isEmbedded && startedClientRef.current !== storeClient) {
      startedClientRef.current = storeClient;
      filesBootstrapRef.current = false;
    }
    if (filesBootstrapRef.current) return;
    if (!storeClient) return;
    filesBootstrapRef.current = true;

    void (async () => {
      const firstCheck = supportsFiles === null;
      if (firstCheck) {
        if (!await checkSupport()) return;
        // Upgrade any files created by older builds (flat path-encoded names)
        // into the real FileNode hierarchy before the first listing.
        await migrateLegacyFlatNodes();
      } else if (supportsFiles !== true) {
        return;
      }

      // A deep link replaces the root listing rather than following it -
      // listing the root first would strand the user there and rewrite the
      // URL they arrived on.
      const link = takeFilesLink();
      if (link?.shared && await openSharedLinkRef.current(link.shared)) return;
      if (link && !link.shared && link.path !== '/') await navigateByPath(link.path);
      else if (firstCheck) await navigate(null);
    })();
  }, [storeClient, supportsFiles, checkSupport, migrateLegacyFlatNodes, navigate, navigateByPath, takeFilesLink, filesBootstrapRef, isEmbedded]);

  // The preview waits for the folder listing: the modal is keyed by file name
  // and can only render once the file is in `resources` - found by the id a
  // link into a shared drive names it by (linkedPreviewResource).
  useEffect(() => {
    const pending = pendingPreviewRef.current;
    if (!pending) return;
    const resource = linkedPreviewResource(resources, pending, useFileStore.getState().currentParentId);
    if (!resource) return;
    pendingPreviewRef.current = null;
    if (!resource.isSymlink && isFilePreviewable(resource.name)) {
      setPreviewFile(resource.name);
    } else {
      toast.error(tDeepLink('file_not_found'));
    }
  }, [resources, tDeepLink, setPreviewFile]);
  // The login to open is known and still connects: no question, its files come next.
  const loginPending = isEmbedded && !choosingLogin && !storeClient && accounts.length > 0 && loginToOpen(accounts, activeAccountId) !== null;
  return { refreshIndicator, proInterfaceActive, storeClient, loginPending };
}

export type FilesLinks = ReturnType<typeof useFilesLinks>;
