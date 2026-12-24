"use client";

import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import {
  AlertCircle, AlertTriangle, FolderOpen, FolderSync, HelpCircle, Loader2, type AppIcon, Upload, Download, ClearAll, Folder,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FolderPickerDialog, type PickerFolder } from "@/components/files/folder-picker-dialog";
import { FilesSyncStatusLine } from "@/components/files-sync/files-sync-status-line";
import { MassDeleteQuestion, useInlineMassDeleteQuestions } from "@/components/files-sync/files-sync-prompts";
import { activityMessage, rootName, syncTimeOptions } from "@/components/files-sync/files-sync-text";
import { fileNodeKind } from "@/lib/jmap/filenode-kind";
import { findTrashFolder, trashSubtreeIds } from "@/lib/files-trash";
import { cn } from "@/lib/cn";
import { formatFileSize } from "@/lib/file-size";
import { getDesktopBridge } from "@/lib/desktop/bridge";
import type { DesktopOsStatus, FilesDriveState, FilesError, FilesRoot } from "@/lib/desktop/types";
import type { FilesSyncActivity, FilesSyncActivityKind } from "@/lib/files-sync/types";
import { filesQuotaLevel } from "@/lib/files-sync/drive-status";
import { requestFlush } from "@/lib/files-sync/flush-requests";
import { useAuthStore } from "@/stores/auth-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useFilesSyncStore } from "@/stores/files-sync-store";
import { OrgLockedNote } from "./org-locked-note";
import { SettingItem, SettingsSection, Select, ToggleSwitch } from "./settings-section";

/**
 * Settings > Files on this computer, in the desktop app only: the Files drive
 * (Windows), folders kept the same as a Files folder, and what happened lately.
 * Everything comes from stores/files-sync-store.ts and goes to the engine's
 * controller; the page never talks to the bridge.
 */
/** The account the page shows (files-p3-20): the one on screen unless the user picked another. */
const ViewedAccount = createContext<string | null>(null);

function useViewedAccount(): string | null {
  return useContext(ViewedAccount);
}

export function DesktopFilesSettings() {
  const available = useFilesSyncStore((s) => s.available);
  const drive = useFilesSyncStore((s) => s.drive);
  const current = useFilesSyncStore((s) => s.account);
  const accounts = useFilesSyncStore((s) => s.accounts);
  const [picked, setPicked] = useState<string | null>(null);
  // The page asks about a mass delete in the folder's row; the app-wide dialog waits.
  useInlineMassDeleteQuestions();
  if (!available) return null;
  const viewed = picked && accounts.some((entry) => entry.id === picked) ? picked : current;
  return (
    <ViewedAccount.Provider value={viewed}>
      <div className="space-y-8" data-testid="files-sync-settings">
        <AccountLine viewed={viewed} onPick={setPicked} />
        <StorageSection />
        {drive && <DriveSection drive={drive} />}
        <FoldersSection />
        <ActivitySection />
      </div>
    </ViewedAccount.Provider>
  );
}

/** Whose Files the page is about, and with several accounts a way to show another's (settings-p3-11). */
function AccountLine({ viewed, onPick }: { viewed: string | null; onPick: (account: string) => void }) {
  const tx = useTranslations("files_sync_extra.account");
  const accounts = useFilesSyncStore((s) => s.accounts);
  if (!viewed) return null;
  const label = accounts.find((entry) => entry.id === viewed)?.label ?? viewed;
  if (accounts.length < 2) {
    return <p className="text-sm text-muted-foreground break-words" data-testid="files-sync-account" dir="auto">{tx("of", { address: label })}</p>;
  }
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="files-sync-account">
      <label htmlFor="files-sync-account-choice" className="text-sm text-muted-foreground">{tx("choose")}</label>
      <select
        id="files-sync-account-choice"
        value={viewed}
        onChange={(event) => onPick(event.target.value)}
        className="rounded-md border border-border bg-background px-2 py-1 text-sm"
      >
        {accounts.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
      </select>
    </div>
  );
}

/**
 * What the account's Files take: the server's limit when it sets one (the same numbers the
 * Files screen's storage ring and Explorer show), else what the files take, with no total.
 */
function StorageSection() {
  const t = useTranslations("files_storage");
  const quota = useFilesSyncStore((s) => s.quota);
  // Shown while the numbers load too, so a settings search for storage lands on it.
  if (!quota) {
    return (
      <SettingsSection id="storage" title={t("title")}>
        <div className="space-y-2" data-testid="files-sync-storage" aria-busy="true">
          <div className="h-2 w-full rounded-full bg-muted animate-pulse" />
          <div className="h-3 w-32 rounded bg-muted animate-pulse" />
        </div>
      </SettingsSection>
    );
  }
  const level = filesQuotaLevel(quota);
  const used = formatFileSize(quota.used);
  const percent = quota.total ? Math.min(100, (quota.used / quota.total) * 100) : 0;
  return (
    <SettingsSection id="storage" title={t("title")}>
      <div className="space-y-2" data-testid="files-sync-storage" data-quota-level={level}>
        <p className="text-sm text-foreground tabular-nums">
          {quota.total === null ? t("used", { used }) : t("used_of", { used, total: formatFileSize(quota.total) })}
        </p>
        {quota.total !== null ? (
          <div
            className="w-full bg-muted rounded-full h-1.5"
            role="progressbar"
            aria-label={t("title")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(percent)}
          >
            <div
              className={cn("h-1.5 rounded-full", level === "full" ? "bg-destructive" : level === "warn" ? "bg-warning" : "bg-success")}
              style={{ width: `${percent}%` }}
            />
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{t("no_limit")}</p>
        )}
        {level !== "ok" && (
          <p className={cn("text-xs", level === "full" ? "text-destructive" : "text-muted-foreground")}>
            {t(level === "full" ? "full" : "almost_full")}
          </p>
        )}
      </div>
    </SettingsSection>
  );
}

/** The app's own settings (start at login), as main has them now. Null until it answered, or outside the app. */
function useOsStatus(): DesktopOsStatus | null {
  const os = getDesktopBridge()?.os;
  const [status, setStatus] = useState<DesktopOsStatus | null>(null);
  useEffect(() => {
    if (!os) return;
    let stale = false;
    void os.getStatus().then((next) => { if (!stale) setStatus(next); }, () => {});
    const stop = os.onStatusChange(setStatus);
    return () => {
      stale = true;
      stop();
    };
  }, [os]);
  return status;
}

/** What went wrong turning something on, in words. */
function addErrorKey(error: FilesError): string | null {
  if (error === "cancelled") return null;
  if (error === "overlap" || error === "denied" || error === "policy") return `folders.add_failed.${error}`;
  return "folders.add_failed.failed";
}

function DriveSection({ drive }: { drive: FilesDriveState }) {
  const t = useTranslations("files_sync");
  const tx = useTranslations("files_sync_extra.drive");
  const rescued = useFilesSyncStore((s) => s.rescued);
  const osStatus = useOsStatus();
  const startAtLogin = osStatus?.settings.startAtLogin ?? null;
  // Turning it on needs the click it came from, as the drive does: called in the same handler.
  const setStartAtLogin = (on: boolean) => {
    void getDesktopBridge()?.os?.setSettings({ startAtLogin: on }).catch(() => null);
  };
  const account = useViewedAccount();
  const roots = useFilesSyncStore((s) => s.roots);
  const status = useFilesSyncStore((s) => s.status);
  const controller = useFilesSyncStore((s) => s.controller);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [letterError, setLetterError] = useState(false);

  const on = !drive.forcedOff && !!account && drive.wanted.includes(account);
  const driveRoot = roots.find((r) => r.kind === "drive" && r.account === account);
  const { letter } = drive;
  const letterValue = (letter.locked ? letter.letter : letter.chosen) ?? "none";
  const letters = [...new Set([...letter.available, letter.chosen, letter.letter].filter((l): l is string => !!l))].sort();

  const toggle = (next: boolean) => {
    if (!controller) return;
    setError(null);
    setBusy(true);
    // Off: what waits here goes up first, or the user keeps the drive (files-p3-2). Nothing
    // waiting answers at once. On: straight from the click, which turning it on needs.
    const apply = () => controller.setDriveEnabled(next, account ?? undefined).then(
      (result) => { if (!result.ok) setError(addErrorKey(result.error)); },
      () => setError("folders.add_failed.failed"),
    );
    // The drive needs the app running, as OneDrive does: it starts with Windows from now on (files-p3-4).
    if (next && startAtLogin === false) setStartAtLogin(true);
    const done = next || !driveRoot
      ? apply()
      : requestFlush({ rootId: driveRoot.id, kind: "drive", purpose: "turn-off" }).then((go) => (go ? apply() : undefined));
    void done.finally(() => setBusy(false));
  };
  const chooseLetter = (value: string) => {
    if (!controller) return;
    setError(null);
    setLetterError(false);
    // Its own words (files-p3-15). No real key press or click reached the app: nothing to say,
    // the list shows the letter in use again.
    void controller.setDriveLetter(value === "none" ? null : value).then(
      (result) => { if (!result.ok && result.error !== "gesture") setLetterError(true); },
      () => setLetterError(true),
    );
  };
  const driveStatus = driveRoot ? status[driveRoot.id] : undefined;
  const drivePaused = !!driveRoot && (driveRoot.paused || driveStatus?.state === "paused");

  return (
    <SettingsSection id="drive" title={t("drive.title")}>
      <SettingItem
        label={t("drive.label")}
        description={drive.supported ? t("drive.description") : t("drive.unsupported")}
        locked={drive.forcedOff}
      >
        <ToggleSwitch
          checked={on}
          disabled={!drive.supported || drive.forcedOff || !controller || !account || busy}
          testId="files-sync-drive-toggle"
          onChange={toggle}
        />
      </SettingItem>
      {/* On and not there yet (a sign-in, the policy allowing it again): "Starting…" (files-p3-19). */}
      {on && <FilesSyncStatusLine status={driveStatus} paused={driveRoot?.paused} />}
      {on && driveRoot && (
        <div className="flex flex-wrap items-center justify-between gap-2" data-testid="files-sync-drive-where">
          <p className="text-sm text-foreground min-w-0">
            {drive.letter.letter ? tx("where_letter", { letter: drive.letter.letter }) : tx("where")}
            <span className="block text-xs text-muted-foreground break-all" dir="auto">{driveRoot.path}</span>
          </p>
          <div className="flex gap-2 shrink-0">
            <Button size="sm" variant="outline" className="gap-1.5" disabled={!controller} onClick={() => { void controller?.openRoot(driveRoot.id); }} data-testid="files-sync-drive-open">
              <FolderOpen className="w-4 h-4" />{tx("open")}
            </Button>
            {driveStatus?.state !== "confirm-delete" && (
              <Button size="sm" variant="outline" disabled={!controller} onClick={() => { void controller?.setPaused(driveRoot.id, !drivePaused).catch(() => {}); }} data-testid="files-sync-drive-pause">
                {drivePaused ? t("folders.resume") : t("folders.pause")}
              </Button>
            )}
          </div>
        </div>
      )}
      {on && startAtLogin !== null && (
        <div className="ms-4 ps-3 border-s-2 border-s-border py-1 space-y-1">
          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
              checked={startAtLogin}
              onChange={(event) => setStartAtLogin(event.target.checked)}
              data-testid="files-sync-start-at-login"
            />
            <span className="min-w-0">
              <span className="block text-sm text-foreground">{tx("start_at_login")}</span>
              <span className="block text-xs text-muted-foreground">{tx("start_at_login_why")}</span>
            </span>
          </label>
          {!startAtLogin && (
            <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400" data-testid="files-sync-closed-warning">
              <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0" aria-hidden="true" />
              <span>{tx("closed_warning")}</span>
            </p>
          )}
        </div>
      )}
      {on && <p className="text-xs text-muted-foreground" data-testid="files-sync-drive-off-note">{tx("off_note")}</p>}
      {rescued && (
        <div role="status" className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3 space-y-2" data-testid="files-sync-rescued">
          <p className="text-sm text-foreground break-words" dir="auto">{tx("rescued", { count: rescued.count, folder: rescued.folder })}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => { void controller?.openRescue(); }}>{tx("rescued_open")}</Button>
            <Button size="sm" variant="ghost" onClick={() => controller?.dismissRescue()}>{tx("rescued_dismiss")}</Button>
          </div>
        </div>
      )}
      {on && driveRoot && status[driveRoot.id]?.state === "confirm-delete" && status[driveRoot.id]?.massDelete && (
        <MassDeleteQuestion root={driveRoot} status={status[driveRoot.id]} />
      )}
      {/* Forced off, a letter has nothing to point at (files-p3-18). */}
      {(on || letter.locked) && drive.supported && !drive.forcedOff && (
        <SettingItem label={t("drive.letter_label")} description={`${t("drive.letter_description")} ${tx("letter_note")}`} locked={letter.locked}>
          <Select
            value={letterValue}
            disabled={letter.locked || !controller}
            onChange={chooseLetter}
            options={[
              { value: "none", label: t("drive.letter_none") },
              ...letters.map((l) => ({ value: l, label: `${l}:` })),
            ]}
          />
        </SettingItem>
      )}
      {letterError && <p role="alert" className="text-sm text-destructive">{tx("letter_failed")}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
    </SettingsSection>
  );
}

/**
 * The client of an account, connected now; the one on screen when the page
 * names none. Never another account's: its Files folder ids name other
 * folders, and a folder made there would be made in the wrong account.
 */
function clientOf(account: string | null) {
  const auth = useAuthStore.getState();
  if (!account) return auth.client;
  return auth.getAllConnectedClients().get(account) ?? (account === auth.activeAccountId ? auth.client : null);
}

/** The folders of the account's own Files, for the picker: no trash, nothing shared. */
async function loadFolders(account: string | null): Promise<PickerFolder[]> {
  const client = clientOf(account);
  if (!client) throw new Error("not signed in");
  const nodes = await client.listAllFileNodes();
  const inTrash = trashSubtreeIds(nodes, findTrashFolder(nodes)?.id);
  return nodes
    .filter((n) => fileNodeKind(n) === "directory" && !n.discoverableOnly && !n.isShared && !inTrash.has(n.id) && !n.id.includes(":"))
    .map((n) => ({ id: n.id, name: n.name, parentId: n.parentId ?? null }));
}

/** "Projects / 2026" for a folder, "My files" for the top. */
function folderLabel(folders: PickerFolder[], id: string | null, top: string): string {
  if (id === null) return top;
  const byId = new Map(folders.map((f) => [f.id, f]));
  const names: string[] = [];
  const seen = new Set<string>();
  for (let cur = byId.get(id); cur && !seen.has(cur.id); cur = cur.parentId ? byId.get(cur.parentId) : undefined) {
    seen.add(cur.id);
    names.unshift(cur.name);
  }
  return names.join(" / ") || top;
}

function FoldersSection() {
  const t = useTranslations("files_sync");
  const tx = useTranslations("files_sync_extra.folders");
  const tFiles = useTranslations("files");
  const account = useViewedAccount();
  /** The folder on this computer, picked first (settings-p3-4). */
  const [chosen, setChosen] = useState<{ token: string; name: string } | null>(null);
  const roots = useFilesSyncStore((s) => s.roots);
  const controller = useFilesSyncStore((s) => s.controller);
  const forcedOff = useFilesSyncStore((s) => s.folderSyncForcedOff);
  const [folders, setFolders] = useState<PickerFolder[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<FilesRoot | null>(null);

  const folderRoots = roots.filter((r) => r.kind === "folder" && (!account || r.account === account));

  // The account shown when the folders arrive: another one picked meanwhile
  // must not be offered the first one's folders (a pick adds it under the
  // account on screen). Taken over at commit, so a render React throws away
  // doesn't count as on screen.
  const accountRef = useRef(account);
  useLayoutEffect(() => { accountRef.current = account; });
  const showFiles = () => {
    const forAccount = account;
    setLoading(true);
    loadFolders(forAccount).then(
      (list) => { if (accountRef.current === forAccount) setFolders(list); },
      () => { if (accountRef.current === forAccount) setError("folders.load_failed"); },
    ).finally(() => setLoading(false));
  };
  const openPicker = () => {
    setError(null);
    const choose = controller?.chooseFolder;
    if (!choose) {
      // An older shell: the Files folder first, then its OS picker from that button's click.
      showFiles();
      return;
    }
    // The folder on this computer first, as OneDrive asks, straight from this click; then the
    // Files folder, with one of the same name ready (settings-p3-4).
    setChosen(null);
    void choose().then((result) => {
      if (!result.ok) {
        const key = addErrorKey(result.error);
        if (key) setError(key);
        return;
      }
      setChosen(result.value);
      showFiles();
    }, () => setError("folders.add_failed.failed"));
  };
  // Called from the picker's button: without a folder picked first, the OS folder picker needs
  // that click, so nothing is awaited before addFolder.
  const pick = (remoteId: string | null) => {
    if (!controller) return;
    const label = folderLabel(folders ?? [], remoteId, tFiles("my_files"));
    const token = chosen?.token;
    setChosen(null);
    void controller.addFolder(remoteId, label, { ...(account ? { account } : {}), ...(token ? { chosen: token } : {}) }).then(
      (result) => { if (!result.ok) setError(addErrorKey(result.error)); },
      () => setError("folders.add_failed.failed"),
    );
  };
  const createFolder = async (parentId: string | null, name: string): Promise<PickerFolder | null> => {
    const client = clientOf(account);
    if (!client) return null;
    const node = await client.createFileDirectory(name, parentId);
    const folder: PickerFolder = { id: node.id, name: node.name, parentId: node.parentId ?? null };
    setFolders((prev) => (prev ? [...prev, folder] : [folder]));
    return folder;
  };
  // A Files folder named like the one on this computer, at the top: ready to pick.
  const sameName = chosen && folders
    ? folders.find((folder) => folder.parentId === null && folder.name.localeCompare(chosen.name, undefined, { sensitivity: "accent" }) === 0)?.id ?? null
    : undefined;

  return (
    <SettingsSection id="folders" title={t("folders.title")} description={t("folders.description")}>
      {forcedOff && (
        <div className="space-y-1" data-testid="files-sync-folders-locked">
          <OrgLockedNote />
          <p className="text-sm text-muted-foreground">{t("folders.forced_off")}</p>
        </div>
      )}
      {folderRoots.length === 0 ? (
        !forcedOff && <p className="text-sm text-muted-foreground">{t("folders.empty")}</p>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border">
          {folderRoots.map((root) => (
            <FolderRow key={root.id} root={root} onRemove={() => setRemoving(root)} />
          ))}
        </ul>
      )}
      {!forcedOff && (
        <div className="flex items-center gap-3">
          <Button size="sm" variant="outline" className="gap-1.5" onClick={openPicker} disabled={loading || !controller} data-testid="files-sync-add-folder">
            {loading ? <Loader2 className="w-4 h-4 animate-spin motion-reduce:animate-none" /> : <FolderSync className="w-4 h-4" />}
            {loading ? t("folders.loading") : t("folders.add")}
          </Button>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
      {folders && (
        <FolderPickerDialog
          isOpen
          onClose={() => { setFolders(null); setChosen(null); }}
          onPick={pick}
          title={chosen ? tx("pick_title_known", { name: chosen.name }) : t("folders.pick_title")}
          confirmText={chosen ? tx("pick_confirm_known") : t("folders.pick_confirm")}
          folders={folders}
          // Nothing is "where it is now": every folder, My files too, can be picked.
          currentId="#none"
          initialSelectedId={chosen ? sameName : undefined}
          onCreateFolder={createFolder}
          newFolderName={chosen?.name ?? ""}
        />
      )}
      <ConfirmDialog
        isOpen={!!removing}
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          if (!removing || !controller) return;
          const rootId = removing.id;
          // What waits here goes up first; whatever can't stays in the folder (files-p3-2).
          void requestFlush({ rootId, kind: "folder", purpose: "stop-folder" }).then((go) => {
            if (go) return controller.removeRoot(rootId);
          }).catch(() => {});
        }}
        title={t("folders.remove_title")}
        message={t("folders.remove_message")}
        confirmText={t("folders.remove_confirm")}
        variant="destructive"
      />
    </SettingsSection>
  );
}

function FolderRow({ root, onRemove }: { root: FilesRoot; onRemove: () => void }) {
  const t = useTranslations("files_sync");
  const tx = useTranslations("files_sync_extra");
  const status = useFilesSyncStore((s) => s.status[root.id]);
  const controller = useFilesSyncStore((s) => s.controller);
  const paused = root.paused || status?.state === "paused";
  const blocked = status?.state === "blocked";
  // Waiting for the mass-delete answer: its two buttons are the way on (files-p3-17).
  const asking = status?.state === "confirm-delete";
  const open = () => { void controller?.openRoot(root.id); };
  return (
    <li className="p-3" data-files-sync-root={root.id}>
      <div className="flex flex-col gap-2 @lg:flex-row @lg:items-start @lg:justify-between">
        <div className="flex items-start gap-2.5 min-w-0">
          <FolderSync className="w-4 h-4 mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div className="min-w-0 space-y-0.5">
            <button type="button" className="text-start text-sm font-medium text-primary hover:underline break-all" dir="auto" onClick={open} disabled={!controller}>{root.path}</button>
            <p className="text-xs text-muted-foreground break-words">{t("folders.paired_with", { folder: root.remoteLabel })}</p>
            <FilesSyncStatusLine status={status} paused={root.paused} />
          </div>
        </div>
        <div className="flex flex-wrap gap-2 shrink-0">
          <Button size="sm" variant="outline" className="gap-1.5" disabled={!controller} onClick={open}>
            <FolderOpen className="w-4 h-4" />{tx("drive.open")}
          </Button>
          {!blocked && !asking && (
            <Button
              size="sm"
              variant="outline"
              disabled={!controller}
              onClick={() => { void controller?.setPaused(root.id, !paused).catch(() => {}); }}
            >
              {paused ? t("folders.resume") : t("folders.pause")}
            </Button>
          )}
          {/* The button says what happens, as the question does (files-p3-16). */}
          <Button size="sm" variant="outline" onClick={onRemove}>{tx("folders.stop")}</Button>
        </div>
      </div>
      {status?.state === "confirm-delete" && status.massDelete && <MassDeleteQuestion root={root} status={status} />}
    </li>
  );
}

const ERROR_KINDS: ReadonlySet<FilesSyncActivityKind> = new Set(["error", "too-large"]);

function ActivityMark({ item }: { item: FilesSyncActivity }) {
  const t = useTranslations("files_sync");
  let mark: { icon: AppIcon; label: string; className: string } | null = null;
  if (ERROR_KINDS.has(item.kind)) mark = { icon: AlertCircle, label: t("activity.mark_error"), className: "text-destructive" };
  else if (item.kind === "conflict") mark = { icon: AlertTriangle, label: t("activity.mark_conflict"), className: "text-amber-600 dark:text-amber-400" };
  else if (item.kind === "mass-delete") mark = { icon: HelpCircle, label: t("activity.mark_question"), className: "text-amber-600 dark:text-amber-400" };
  else if (item.direction === "up") mark = { icon: Upload, label: t("activity.to_files"), className: "text-muted-foreground" };
  else if (item.direction === "down") mark = { icon: Download, label: t("activity.to_computer"), className: "text-muted-foreground" };
  if (!mark) return <span className="w-3.5 shrink-0" aria-hidden="true" />;
  const Icon = mark.icon;
  return (
    <span role="img" aria-label={mark.label} title={mark.label} className="inline-flex shrink-0 mt-0.5">
      <Icon className={cn("w-3.5 h-3.5", mark.className)} aria-hidden="true" />
    </span>
  );
}

/** More names this computer can't hold than this, one after another: one line with "Show" (files-p3-12). */
const DISK_NAME_GROUP = 3;

type ActivityRow = { kind: "line"; item: FilesSyncActivity } | { kind: "disk-names"; key: string; items: FilesSyncActivity[] };

/** Runs of "is called … on this computer" (a first sync has many) become one row. */
function activityRows(items: FilesSyncActivity[]): ActivityRow[] {
  const rows: ActivityRow[] = [];
  let run: FilesSyncActivity[] = [];
  const flush = () => {
    if (run.length > DISK_NAME_GROUP) rows.push({ kind: "disk-names", key: run[0].id, items: run });
    else for (const item of run) rows.push({ kind: "line", item });
    run = [];
  };
  for (const item of items) {
    if (item.kind === "renamed-for-disk" && (run.length === 0 || run[0].rootId === item.rootId)) {
      run.push(item);
      continue;
    }
    flush();
    if (item.kind === "renamed-for-disk") run.push(item);
    else rows.push({ kind: "line", item });
  }
  flush();
  return rows;
}

function ActivitySection() {
  const t = useTranslations("files_sync");
  const tx = useTranslations("files_sync_extra");
  const format = useFormatter();
  const timeFormat = useSettingsStore((s) => s.timeFormat);
  const allActivity = useFilesSyncStore((s) => s.activity);
  const allRoots = useFilesSyncStore((s) => s.roots);
  const status = useFilesSyncStore((s) => s.status);
  const controller = useFilesSyncStore((s) => s.controller);
  const account = useViewedAccount();
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const roots = useMemo(() => allRoots.filter((root) => !account || root.account === account), [allRoots, account]);
  const activity = useMemo(() => {
    const ids = new Set(roots.map((root) => root.id));
    return allActivity.filter((entry) => !account || (entry.account ? entry.account === account : ids.has(entry.rootId)));
  }, [allActivity, roots, account]);
  const items = useMemo(() => [...activity].sort((a, b) => b.at - a.at), [activity]);
  const rows = useMemo(() => activityRows(items), [items]);
  const rootById = useMemo(() => new Map(roots.map((r) => [r.id, r])), [roots]);
  // Files that stay here until they're removed or fit (files-p3-13): on top, not lost in the list.
  const cantSync = roots.flatMap((root) => (status[root.id]?.cantSync ?? []).map((entry) => ({ root, ...entry })));

  const message = (item: FilesSyncActivity) => activityMessage(t, item, formatFileSize, tx);
  const time = (at: number) => format.dateTime(new Date(at), syncTimeOptions(at, Date.now(), timeFormat));

  const line = (item: FilesSyncActivity) => {
    const root = rootById.get(item.rootId);
    const marked = ERROR_KINDS.has(item.kind) || item.kind === "conflict" || item.kind === "mass-delete";
    return (
      <li
        key={item.id}
        className={cn("flex items-start gap-2 px-3 py-2 text-sm", ERROR_KINDS.has(item.kind) && "bg-destructive/5", item.kind === "conflict" && "bg-amber-500/5")}
        data-activity-kind={item.kind}
      >
        <ActivityMark item={item} />
        <time dateTime={new Date(item.at).toISOString()} className="text-xs text-muted-foreground tabular-nums shrink-0 mt-0.5">
          {time(item.at)}
        </time>
        {root && (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground shrink-0 max-w-[30%] mt-0.5">
            <Folder className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{rootName(root, t("drive.root_name"))}</span>
          </span>
        )}
        <span className={cn("min-w-0 flex-1 break-words", marked && "font-medium")} dir="auto">{message(item)}</span>
      </li>
    );
  };

  return (
    <SettingsSection id="activity" title={t("activity.title")}>
      {cantSync.length > 0 && (
        <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 space-y-1" data-testid="files-sync-cant-sync">
          <p className="flex items-center gap-1.5 text-sm font-medium text-destructive">
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />{tx("cant_sync.title")}
          </p>
          <ul className="space-y-1">
            {cantSync.map((entry) => (
              <li key={`${entry.root.id}:${entry.path}`} className="text-sm text-foreground break-words" dir="auto">
                {t("activity.too-large", { path: entry.path, detail: formatFileSize(entry.limit) })}
              </li>
            ))}
          </ul>
        </div>
      )}
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("activity.empty")}</p>
      ) : (
        <ul className="max-h-96 overflow-y-auto divide-y divide-border/60 rounded-md border border-border" data-testid="files-sync-activity">
          {rows.map((row) => {
            if (row.kind === "line") return line(row.item);
            const shown = open.has(row.key);
            const toggle = () => setOpen((prev) => {
              const next = new Set(prev);
              if (next.has(row.key)) next.delete(row.key);
              else next.add(row.key);
              return next;
            });
            return (
              <li key={row.key} data-activity-kind="renamed-for-disk-group">
                <div className="flex items-start gap-2 px-3 py-2 text-sm">
                  <span className="w-3.5 shrink-0" aria-hidden="true" />
                  <time dateTime={new Date(row.items[0].at).toISOString()} className="text-xs text-muted-foreground tabular-nums shrink-0 mt-0.5">
                    {time(row.items[0].at)}
                  </time>
                  <span className="min-w-0 flex-1 break-words">{tx("activity.disk_group", { count: row.items.length })}</span>
                  <Button size="sm" variant="ghost" className="h-6 px-2 shrink-0" aria-expanded={shown} onClick={toggle}>
                    {shown ? tx("activity.hide") : tx("activity.show")}
                  </Button>
                </div>
                {shown && <ul className="divide-y divide-border/60 border-t border-border/60">{row.items.map(line)}</ul>}
              </li>
            );
          })}
        </ul>
      )}
      {items.length > 0 && (
        <div>
          <Button
            size="sm"
            variant="outline"
            className="gap-1.5"
            disabled={!controller}
            onClick={() => controller?.clearActivity(account ?? undefined)}
            data-testid="files-sync-clear-activity"
          >
            <ClearAll className="w-4 h-4" />{t("activity.clear")}
          </Button>
        </div>
      )}
    </SettingsSection>
  );
}
