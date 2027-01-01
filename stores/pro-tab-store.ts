import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { ComposerDraftData, EmailComposerProps } from '@/components/email/email-composer';
import type { ComposePrefill } from '@/lib/plugin-compose-gate';
import type { EmailWriteSource } from '@/stores/email/types';
import type { SearchScope } from '@/lib/global-search/query-parser';
import { useOfflineStore } from '@/lib/offline/state';
import { openComposerInWindow } from '@/lib/popout/compose-in-window';
import type { ComposePopoutPayload } from '@/lib/popout/compose-payload';
import { useAuthStore } from '@/stores/auth-store';
import type { OpenDraft } from '@/lib/desktop/window-restore';
import { documentKey, type DocumentRef, type OpenableDocument } from '@/lib/documents/types';
import { isEmbedded } from '@/lib/iframe-bridge';
import { isRecord } from '@/lib/is-record';
import { PRO_TABS_KEY, proTabStorage } from '@/lib/pro-tab-storage';
import { readStoredJson, writeStoredJson } from '@/lib/stored-record';
import { generateUUID } from '@/lib/uuid';

export type ProTabKind =
  | 'mail' | 'calendar' | 'tasks' | 'contacts' | 'files' | 'settings' | 'admin'
  | 'compose' | 'email' | 'folder' | 'search' | 'sidebar-app' | 'plugin-page' | 'document';

export type ProAppTabKind = Exclude<ProTabKind, 'compose' | 'email' | 'folder' | 'search' | 'sidebar-app' | 'plugin-page' | 'document'>;

export type ProPaneId = 'main' | 'split';

/** Which visual side of the shell the split pane renders on. Persisted, so a reload never flips the layout. */
export type ProSplitSide = 'left' | 'right';

export type ProComposerMode = 'compose' | 'reply' | 'replyAll' | 'forward';

export type ProReplyContext = NonNullable<EmailComposerProps['replyTo']>;

export interface ProComposeTabData {
  sessionId: number;
  mode: ProComposerMode;
  replyTo?: ProReplyContext;
  initialDraftText?: string;
  initialData?: ComposerDraftData | null;
  /** Fields a plugin filled in through onBeforeCompose; dropped on the first state save. */
  prefill?: ComposePrefill | null;
  /** Files from a share or a launch, attached when the composer opens. */
  initialFiles?: File[] | null;
  sourceEmailId?: string | null;
  /** The login and account of that message, for its $answered / $forwarded flag. */
  sourceEmailSource?: EmailWriteSource | null;
  title: string;
}

/** What a composer window starts from: the same as a compose tab. */
function composePayloadOf(data: ProComposeTabData): ComposePopoutPayload {
  return {
    mode: data.mode,
    replyTo: data.replyTo,
    initialDraftText: data.initialDraftText,
    initialData: data.initialData ?? null,
    prefill: data.prefill ?? null,
    ...(data.initialFiles?.length ? { initialFiles: data.initialFiles } : {}),
    sourceEmailId: data.sourceEmailId ?? null,
    sourceEmailSource: data.sourceEmailSource ?? null,
  };
}

export interface ProEmailTabData {
  accountId: string;
  emailId: string;
  mailboxId: string | null;
  title: string;
  /**
   * Connected-account id (login) whose client fetches this email, with
   * `accountId` the JMAP account there. Every opener names it - bare email
   * ids are ambiguous across logins (#847). Unset only in a tab kept from a
   * version that wrote none: it belongs to the only login there is, or to
   * none (components/pro/pro-tab-login.ts).
   */
  clientAccountId?: string;
}

export interface ProFolderTabData {
  /**
   * Connected-account id (login) the folder belongs to, whose client the
   * folder tab fetches through. Named when the tab is opened, the active
   * login too. Null only in a tab kept from a version that wrote none for
   * the active login (see ProEmailTabData.clientAccountId).
   */
  accountId: string | null;
  mailboxId: string;
  title: string;
}

export interface ProSearchTabData {
  /** The submitted query, exactly as typed (operators included). */
  query: string;
  scope: SearchScope;
  /** Connected-account id to restrict to; null = every login. */
  accountId: string | null;
  title: string;
}

/** An app of the user's or the organisation's from the rail, by its id there. */
export interface ProSidebarAppTabData {
  appId: string;
}

/** A page a plugin adds, and the path in it a link asked for. */
export interface ProPluginPageTabData {
  pluginId: string;
  pageId: string;
  path?: string;
}

export interface ProTab {
  id: string;
  kind: ProTabKind;
  /** i18n key under `sidebar.*` for built-in app tabs. Empty for compose/email/folder. */
  labelKey: string;
  title?: string;
  closeable: boolean;
  composeData?: ProComposeTabData;
  emailData?: ProEmailTabData;
  folderData?: ProFolderTabData;
  searchData?: ProSearchTabData;
  appData?: ProSidebarAppTabData;
  pageData?: ProPluginPageTabData;
  /** Without a name after a reload, until it is read again. */
  documentData?: DocumentRef & Partial<Pick<OpenableDocument, 'name' | 'type' | 'size'>>;
  /** Where the admin console is (`/admin/branding`), with the query and hash of a link into it. */
  adminPath?: string;
  /**
   * The saved draft a compose tab is on. It is all that is stored of the tab: after a
   * reload the tab has no composeData, and its body reads this draft again. A message's
   * tab has both for a reply docked under the message.
   */
  draft?: OpenDraft;
  /** The login a message written in this tab is saved and sent through, as its composer says. */
  login?: string;
  /** Which pane this tab lives in. Defaults to 'main' for the single-pane case. */
  paneId: ProPaneId;
}

/** The name of a tab after a reload, until it is read again (use-restored-tab-titles). */
export const TITLE_UNTIL_LOADED = '…';

/**
 * The tabs as browser storage may have them: which message, folder or draft each one
 * is, never a subject, a folder's name or any text of a mail. A search is what the
 * user typed, so it is kept, but not on a device whose mail is stored encrypted:
 * there it would stand in the clear beside it. A compose tab with nothing saved yet
 * has nothing to come back from.
 */
export function storedTabs(tabs: ProTab[]): ProTab[] {
  const encrypted = useOfflineStore.getState().enabled.length > 0;
  return tabs.flatMap((tab): ProTab[] => {
    const { id, kind, labelKey, closeable, paneId } = tab;
    const base = { id, kind, labelKey, closeable, paneId };
    const title = TITLE_UNTIL_LOADED;
    switch (kind) {
      case 'email':
        return tab.emailData ? [{ ...base, title, emailData: { ...tab.emailData, title }, ...(tab.draft ? { draft: tab.draft } : {}) }] : [];
      case 'folder':
        return tab.folderData ? [{ ...base, title, folderData: { ...tab.folderData, title } }] : [];
      case 'search':
        return tab.searchData && !encrypted ? [{ ...base, title: tab.searchData.query, searchData: { ...tab.searchData, title: tab.searchData.query } }] : [];
      case 'compose':
        return tab.draft ? [{ ...base, title, draft: tab.draft }] : [];
      case 'sidebar-app':
        return tab.appData ? [{ ...base, title, appData: tab.appData }] : [];
      case 'document': {
        if (!tab.documentData) return [];
        const { kind: documentKind, id: documentId, login, owner, messageId, preview } = tab.documentData;
        // An attachment's name is part of the mail: it is read from its message again.
        if (documentKind === 'attachment' && !messageId) return [];
        return [{ ...base, title, documentData: { kind: documentKind, id: documentId, login, owner, messageId, preview } }];
      }
      case 'plugin-page':
        // Not the path: it can name a record of the plugin's.
        return tab.pageData ? [{ ...base, title, pageData: { pluginId: tab.pageData.pluginId, pageId: tab.pageData.pageId } }] : [];
      case 'admin':
        // Its page, without the query: that can hold an activation code.
        return [{ ...base, ...(tab.adminPath ? { adminPath: tab.adminPath.split(/[?#]/, 1)[0] } : {}) }];
      default:
        return [base];
    }
  });
}

/** Takes a login's tabs out of the list the next start opens, which any window can have written. A reply through it, under another login's message, goes as well. */
function takeListedTabs(login: string): ProTab[] {
  const stored = readStoredJson<{ state?: { tabs?: unknown } }>(PRO_TABS_KEY);
  const tabs = stored?.state?.tabs;
  if (!Array.isArray(tabs)) return [];
  const isIts = (tab: ProTab) => isRecord(tab) && !!tab.closeable && loginOfTab(tab) === login;
  const isReply = (tab: ProTab) => isRecord(tab) && tab.kind === 'email' && loginOfReply(tab) === login;
  const taken = (tabs as ProTab[]).filter(isIts);
  if (taken.length > 0 || (tabs as ProTab[]).some(isReply)) {
    const left = (tabs as ProTab[]).filter((tab) => !isIts(tab)).map((tab) => (isReply(tab) ? { ...tab, draft: undefined } : tab));
    writeStoredJson(PRO_TABS_KEY, { ...stored, state: { ...stored!.state, tabs: left } });
  }
  return taken;
}

export interface OpenTabOptions {
  /**
   * The pane the tab opens in; the focused one when absent. 'split' makes a
   * split when there is none.
   */
  pane?: ProPaneId;
  /** Opens behind the tab in front, which stays there (a middle click on a message). */
  background?: boolean;
}

/** How far the divider goes to either side. */
export const MIN_SPLIT_RATIO = 0.2;

function splitRatioWithin(ratio: unknown): number {
  return typeof ratio === 'number' && Number.isFinite(ratio) ? Math.min(1 - MIN_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, ratio)) : 0.5;
}

/** How many closed tabs "Recently closed" has. */
export const MAX_CLOSED_TABS = 10;

/** A closed tab as it can be opened again: what it showed, never a text of its own. */
export type ClosedTab = Pick<ProTab, 'id' | 'kind' | 'labelKey' | 'title' | 'paneId' | 'emailData' | 'folderData' | 'searchData' | 'appData' | 'pageData' | 'documentData' | 'adminPath'>;

/**
 * The data half of the store - everything `normalizeProTabState` operates on.
 * Kept separate from the actions so the normalizer stays a pure function.
 */
export interface ProTabCoreState {
  tabs: ProTab[];
  /** Active tab in each pane. `split` is null when there is no split. */
  activeTabId: string;
  activeSplitTabId: string | null;
  /** When the user last clicked into a tab/body, which pane was it? */
  focusedPaneId: ProPaneId;
  splitSide: ProSplitSide;
  loadedTabIds: string[];
  /** Most-recently-activated tab ids, newest first (position 0). */
  tabHistory?: string[];
}

interface ProTabState extends ProTabCoreState {
  /** The tabs closed last, newest first. In memory only: their names are subjects. */
  closedTabs: ClosedTab[];
  /** The left side's share of the width while there are two panes. */
  splitRatio: number;
  setSplitRatio: (ratio: number) => void;
  openTab: (kind: ProAppTabKind) => string;
  /** A compose tab, or a window of its own with "Always write messages in a new window": then ''. */
  openComposeTab: (data: ProComposeTabData) => string;
  /** A compose tab, whatever that setting says. */
  openComposeTabHere: (data: ProComposeTabData) => string;
  openEmailTab: (data: ProEmailTabData, opts?: OpenTabOptions) => string;
  /**
   * Open a mailbox in its own tab (sidebar folder dragged onto a tab strip
   * or a pane). One tab per folder: opening an already-open folder focuses
   * its tab instead of duplicating it.
   */
  openFolderTab: (data: ProFolderTabData, opts?: OpenTabOptions) => string;
  /**
   * Opens a search-results tab (global search, #641). One tab per submitted
   * query: re-submitting an identical query focuses the existing tab.
   */
  openSearchTab: (data: ProSearchTabData, opts?: OpenTabOptions) => string;
  /** Refining the query inside a search tab renames and re-scopes that tab. */
  updateSearchTab: (id: string, data: Partial<ProSearchTabData>) => void;
  closeTab: (id: string) => void;
  /**
   * Request closing a tab, honouring any registered close interceptor (e.g. a
   * compose tab with unsaved changes that wants to show the "Save or discard
   * draft?" dialog first). Falls back to `closeTab` when none is registered.
   */
  requestCloseTab: (id: string) => void;
  /** Asks to close every other tab of the same pane; each may ask about its own unsaved text. */
  requestCloseOthers: (id: string) => void;
  /** Opens a tab closed before again, in front: the newest one without an `id`. False when there is none. */
  reopenClosedTab: (id?: string) => boolean;
  setActiveTab: (id: string) => void;
  /** The tab `by` places further along the focused pane's strip, round its ends. */
  activateNeighbor: (by: 1 | -1) => void;
  setFocusedPane: (paneId: ProPaneId) => void;
  setSplitSide: (side: ProSplitSide) => void;

  /**
   * Move a tab next to another tab. `edge` controls whether it lands before
   * or after the target - used by the tab bar's drop indicator. Reordering
   * works both within a pane and across panes (cross-pane drops move the
   * tab to the target pane).
   */
  reorderTab: (draggedId: string, targetTabId: string, edge: 'before' | 'after') => void;

  /**
   * Move a tab to a specific pane. Moving into `split` when no split exists
   * opens one (on `opts.side` if given, else the persisted side). Moving the
   * last main-pane tab into the split merges the panes instead of refusing -
   * no drag is ever a silent no-op.
   */
  moveTabToPane: (tabId: string, paneId: ProPaneId, opts?: { side?: ProSplitSide }) => void;

  updateTabTitle: (id: string, title: string) => void;
  /** "Next" in a message's tab: the tab shows that one. */
  showMessageInTab: (id: string, data: ProEmailTabData) => void;
  /** A reply under the message of its tab, and the end of it: sent, discarded or in a tab of its own. */
  dockReply: (id: string, data: ProComposeTabData) => void;
  undockReply: (id: string) => void;
  /** A folder's tab went to another folder of its account: "Go to Sent". */
  showFolderInTab: (id: string, mailboxId: string, title: string) => void;
  /**
   * Writes `login` into a message or folder tab that names none (one kept
   * from before tabs named their login). A tab that names one keeps it.
   */
  nameTabLogin: (id: string, login: string) => void;
  updateComposeDraft: (id: string, draft: ComposerDraftData) => void;
  /** The draft a compose tab was last saved as, for the tab to come back from. */
  noteComposeDraft: (id: string, draft: OpenDraft) => void;
  noteComposeLogin: (id: string, login: string | null) => void;
  /** A compose tab brought back by a reload has read its draft: what its composer starts from. */
  restoreComposeTab: (id: string, data: ProComposeTabData) => void;
  /**
   * Closes every tab that shows something of `login`, without asking: it was
   * signed out, its drafts are saved by then and nothing in them loads any more.
   */
  closeLoginTabs: (login: string) => void;
  /** The same, and answers them as they are stored, for {@link bringTabs} (lib/offline/beside-store.ts). */
  takeLoginTabs: (login: string) => ProTab[];
  /** Adds them behind the ones that are open. */
  bringTabs: (tabs: ProTab[]) => void;
  /** An app from the rail and a plugin's page have one tab each: opening them again goes there. */
  openSidebarAppTab: (appId: string, name: string) => string;
  openPluginPageTab: (page: ProPluginPageTabData, name: string) => string;
  /** Closes a plugin's own page tab if open and without a close guard, leaving closedTabs untouched. */
  closePluginPageTab: (pluginId: string, pageId: string) => void;
  /** A document has one tab: opening it again goes there. */
  openDocumentTab: (doc: NonNullable<ProTab['documentData']>, opts?: OpenTabOptions) => string;
  /** Its name and type, read again after a reload. */
  nameDocumentTab: (id: string, doc: OpenableDocument) => void;
  /** The admin console went to another of its pages. */
  showAdminPage: (path: string) => void;
  /** Closes an app's tab, if it is open: a policy turned the app off. */
  closeAppTab: (kind: ProAppTabKind) => void;
}

/** The login a tab's content belongs to. Null for apps, which show whichever login is picked in them. */
export function loginOfTab(tab: Pick<ProTab, 'kind' | 'emailData' | 'folderData' | 'searchData' | 'composeData' | 'draft' | 'login' | 'documentData'>): string | null {
  switch (tab.kind) {
    case 'email': return tab.emailData?.clientAccountId ?? null;
    case 'folder': return tab.folderData?.accountId ?? null;
    case 'search': return tab.searchData?.accountId ?? null;
    case 'document': return tab.documentData?.login ?? null;
    case 'compose': return loginOfReply(tab);
    default: return null;
  }
}

/** The login a message being written is saved and sent through. Null for a tab without one. */
function loginOfReply({ login, draft, composeData: data }: Pick<ProTab, 'composeData' | 'draft' | 'login'>): string | null {
  return login
    ?? draft?.localAccountId
    ?? data?.initialData?.draftLocalAccountId
    ?? data?.sourceEmailSource?.clientAccountId
    ?? data?.replyTo?.sourceClientAccountId
    ?? null;
}

/**
 * The tab that already has the draft `opening` starts from. Two composers on one
 * draft replace each other's version of it, and the one left over can still send it.
 */
function tabOnDraft(tabs: ProTab[], opening: ComposerDraftData | null | undefined): ProTab | undefined {
  if (!opening?.draftId) return undefined;
  // Unnamed says nothing, rather than that it is another one.
  const same = (a: string | null | undefined, b: string | null | undefined) => !a || !b || a === b;
  return tabs.find((tab) => {
    if (tab.kind !== 'compose' && !(tab.kind === 'email' && (tab.composeData || tab.draft))) return false;
    const started = tab.composeData?.initialData;
    const on = tab.draft ?? (started?.draftId ? { draftId: started.draftId, localAccountId: started.draftLocalAccountId, ownerAccountId: started.draftAccountId } : null);
    return !!on && on.draftId === opening.draftId
      && same(on.localAccountId, opening.draftLocalAccountId) && same(on.ownerAccountId, opening.draftAccountId);
  });
}

const HOME_TAB: ProTab = {
  id: 'home-mail',
  kind: 'mail',
  labelKey: 'mail',
  closeable: false,
  paneId: 'main',
};

/**
 * Module-level registry of tab close interceptors. Kept outside the persisted
 * Zustand state so functions are never serialised. A compose tab registers a
 * handler here so an external close request (tab-bar "X", middle-click) routes
 * through the composer's unsaved-changes guard instead of closing instantly.
 */
const closeInterceptors = new Map<string, () => void>();

export function registerProTabCloseInterceptor(id: string, fn: () => void): () => void {
  closeInterceptors.set(id, fn);
  return () => {
    if (closeInterceptors.get(id) === fn) closeInterceptors.delete(id);
  };
}

/**
 * The compose tab that was in front when the window narrowed below Pro's
 * width. The standard mail page picks its draft up when it mounts, so what the
 * user was typing stays on screen. Module state like the handoff of a deep
 * link: it has no business surviving a reload.
 */
let handedOffComposeTabId: string | null = null;

export function handOffComposeTab(id: string): void {
  handedOffComposeTabId = id;
}

/**
 * The handed-off tab's draft and the message it answers, closing the tab. Null
 * when there is none, or it was never edited.
 */
export function takeHandedOffComposeDraft(): { draft: ComposerDraftData; sourceEmailId?: string; sourceEmailSource?: EmailWriteSource } | null {
  const id = handedOffComposeTabId;
  handedOffComposeTabId = null;
  if (!id) return null;
  const { tabs, closeTab } = useProTabStore.getState();
  const data = tabs.find((tab) => tab.id === id)?.composeData;
  if (!data?.initialData) return null;
  closeTab(id);
  return { draft: data.initialData, sourceEmailId: data.sourceEmailId ?? undefined, sourceEmailSource: data.sourceEmailSource ?? undefined };
}

/**
 * The tab that was in front when the window narrowed, where the standard layout has no page
 * for it: a document, a message, a folder. `untouched` says whether the user has done
 * nothing there since; then it is in front again once the window is wide.
 */
let leftTab: { id: string; untouched: () => boolean } | null = null;

export function noteTabLeft(id: string, untouched: () => boolean): void {
  leftTab = { id, untouched };
}

export function takeTabLeft(): string | null {
  const left = leftTab;
  leftTab = null;
  return left && left.untouched() && useProTabStore.getState().tabs.some((tab) => tab.id === left.id) ? left.id : null;
}

function neighborInPane(tabs: ProTab[], removedId: string, paneId: ProPaneId): string | null {
  const inPane = tabs.filter((t) => t.paneId === paneId);
  const idx = inPane.findIndex((t) => t.id === removedId);
  if (idx === -1) return inPane[0]?.id ?? null;
  return (inPane[idx + 1] ?? inPane[idx - 1])?.id ?? null;
}

function pushTabHistory(history: string[] | undefined, id: string): string[] {
  return [id, ...(history ?? []).filter((entry) => entry !== id)];
}

/**
 * Pick the next active tab in `paneId` when `removedId` leaves it: prefer the
 * most recently activated remaining tab in that pane, falling back to a visual
 * neighbour when no activation history exists for the remaining tabs.
 */
function nextActiveInPane(
  tabs: ProTab[],
  history: string[] | undefined,
  removedId: string,
  paneId: ProPaneId,
): string | null {
  const inPaneIds = new Set(
    tabs.filter((t) => t.paneId === paneId && t.id !== removedId).map((t) => t.id),
  );
  if (inPaneIds.size === 0) return null;
  for (const id of history ?? []) {
    if (inPaneIds.has(id)) return id;
  }
  return neighborInPane(tabs, removedId, paneId);
}

/**
 * The single invariant enforcer. Every mutation builds its intended next
 * state and runs it through here; rehydration runs through here too. The
 * guarantees (see the Pro shell plan):
 *
 *   I1  At least one tab always exists (the pinned home Mail tab is
 *       recreated if the list somehow empties).
 *   I2  Every tab belongs to a pane; the split pane exists iff it has tabs.
 *   I3  Each pane's active tab id points at a tab in that pane.
 *   I4  If main empties while split has tabs, the split pane *becomes* the
 *       main pane (pane merge) - callers never have to special-case it.
 *   I5  `focusedPaneId` points at an existing pane.
 *   I6  `loadedTabIds` contains both active tabs and only existing tabs.
 *   I7  The Mail tab is the first of its pane.
 *
 * Pure function - exported for direct unit/property testing.
 */
export function normalizeProTabState(input: ProTabCoreState): ProTabCoreState {
  let tabs = input.tabs.map((t) => (t.paneId ? t : { ...t, paneId: 'main' as const }));

  // I1: never empty.
  if (tabs.length === 0) {
    return {
      tabs: [HOME_TAB],
      activeTabId: HOME_TAB.id,
      activeSplitTabId: null,
      focusedPaneId: 'main',
      splitSide: input.splitSide === 'left' ? 'left' : 'right',
      loadedTabIds: [HOME_TAB.id],
      tabHistory: [HOME_TAB.id],
    };
  }

  let activeTabId = input.activeTabId;
  let activeSplitTabId = input.activeSplitTabId;

  // I4: main never sits empty next to a populated split - the split pane
  // takes over as main. The user's split-side focus carries across.
  if (!tabs.some((t) => t.paneId === 'main')) {
    tabs = tabs.map((t) => (t.paneId === 'split' ? { ...t, paneId: 'main' as const } : t));
    if (activeSplitTabId) activeTabId = activeSplitTabId;
    activeSplitTabId = null;
  }

  // I7: Mail stands first in its strip.
  const mail = tabs.find((t) => t.kind === 'mail');
  const first = mail && tabs.find((t) => t.paneId === mail.paneId);
  if (mail && first && first !== mail) tabs = tabs.flatMap((t) => (t === first ? [mail, first] : t === mail ? [] : [t]));

  const mainTabs = tabs.filter((t) => t.paneId === 'main');
  const splitTabs = tabs.filter((t) => t.paneId === 'split');
  const hasSplit = splitTabs.length > 0;

  // I3: per-pane active ids must exist in their pane.
  if (!mainTabs.some((t) => t.id === activeTabId)) {
    activeTabId = mainTabs[0].id;
  }
  if (!hasSplit) {
    activeSplitTabId = null;
  } else if (!splitTabs.some((t) => t.id === activeSplitTabId)) {
    activeSplitTabId = splitTabs[0].id;
  }

  // I5.
  const focusedPaneId: ProPaneId =
    input.focusedPaneId === 'split' && hasSplit ? 'split' : 'main';

  // I6: prune ghosts, keep both actives renderable.
  const ids = new Set(tabs.map((t) => t.id));
  let loadedTabIds = input.loadedTabIds.filter((id) => ids.has(id));
  if (!loadedTabIds.includes(activeTabId)) loadedTabIds = [...loadedTabIds, activeTabId];
  if (activeSplitTabId && !loadedTabIds.includes(activeSplitTabId)) {
    loadedTabIds = [...loadedTabIds, activeSplitTabId];
  }

  // Prune ghosts and duplicates from MRU history; ensure active tabs are tracked.
  const seenHistory = new Set<string>();
  const tabHistory: string[] = [];
  for (const id of input.tabHistory ?? []) {
    if (ids.has(id) && !seenHistory.has(id)) {
      seenHistory.add(id);
      tabHistory.push(id);
    }
  }
  if (!seenHistory.has(activeTabId)) {
    tabHistory.unshift(activeTabId);
    seenHistory.add(activeTabId);
  }
  if (activeSplitTabId && !seenHistory.has(activeSplitTabId)) {
    if (focusedPaneId === 'split') {
      tabHistory.unshift(activeSplitTabId);
    } else {
      tabHistory.push(activeSplitTabId);
    }
  }

  return {
    tabs,
    activeTabId,
    activeSplitTabId,
    focusedPaneId,
    splitSide: input.splitSide === 'left' ? 'left' : 'right',
    loadedTabIds,
    tabHistory,
  };
}

/**
 * Whether a tab has something to close. Mail always stays, but alone beside another pane it
 * can be put back there, and its side closes.
 */
export function canCloseTab(tab: Pick<ProTab, 'id' | 'closeable' | 'paneId'>, tabs: ProTab[]): boolean {
  return tab.closeable || (tabs.length > 1 && tabs.every((other) => other.id === tab.id || other.paneId !== tab.paneId));
}

/** True when the (normalized) state currently renders two panes. */
export function hasSplitPane(state: Pick<ProTabCoreState, 'tabs'>): boolean {
  return state.tabs.some((t) => t.paneId === 'split');
}

function core(state: ProTabState): ProTabCoreState {
  return {
    tabs: state.tabs,
    activeTabId: state.activeTabId,
    activeSplitTabId: state.activeSplitTabId,
    focusedPaneId: state.focusedPaneId,
    splitSide: state.splitSide,
    loadedTabIds: state.loadedTabIds,
    tabHistory: state.tabHistory,
  };
}

/** Mark a tab active (and focused) in whichever pane it lives in. */
function withTabActivated(state: ProTabCoreState, tab: ProTab): ProTabCoreState {
  return {
    ...state,
    ...(tab.paneId === 'main'
      ? { activeTabId: tab.id, focusedPaneId: 'main' as const }
      : { activeSplitTabId: tab.id, focusedPaneId: 'split' as const }),
    loadedTabIds: state.loadedTabIds.includes(tab.id)
      ? state.loadedTabIds
      : [...state.loadedTabIds, tab.id],
    tabHistory: pushTabHistory(state.tabHistory, tab.id),
  };
}

export function isSameEmailTab(a: ProEmailTabData, b: ProEmailTabData): boolean {
  if (a.emailId !== b.emailId || a.clientAccountId !== b.clientAccountId) return false;
  if (a.accountId === b.accountId) return true;

  // A folder can leave the login's own account implicit, while search
  // results name it. Only the tab's login can tell us what that means.
  const login = a.clientAccountId;
  const owner = a.accountId || b.accountId;
  if (!login || !owner || (a.accountId && b.accountId)) return false;
  const auth = useAuthStore.getState();
  const client = auth.getClientForAccount(login) ?? (login === auth.activeAccountId ? auth.client : null);
  return client?.getAccountId() === owner;
}

export const useProTabStore = create<ProTabState>()(
  persist(
    (set, get) => {
      /** Apply a mutation to the core state and commit the normalized result. */
      const commit = (mutate: (s: ProTabCoreState) => ProTabCoreState) => {
        set(normalizeProTabState(mutate(core(get()))));
      };

      /** What to open has a tab already: it comes to the front where it is, or over to the side it was asked for. Behind the tab in front, it stays there. */
      const showExisting = (tab: ProTab, opts?: OpenTabOptions) => {
        if (opts?.background) return tab.id;
        if (opts?.pane && opts.pane !== tab.paneId && opts.pane !== get().focusedPaneId) get().moveTabToPane(tab.id, opts.pane);
        else commit((s) => withTabActivated(s, tab));
        return tab.id;
      };

      /** Adds a tab at the end of the strip, in front unless it opens in the background. */
      const addTab = (tab: ProTab, opts?: OpenTabOptions) => {
        // Behind the others only where there are others: a new pane shows its first tab.
        const background = opts?.background && get().tabs.some((t) => t.paneId === tab.paneId);
        commit((s) => (background ? { ...s, tabs: [...s.tabs, tab] } : withTabActivated({ ...s, tabs: [...s.tabs, tab] }, tab)));
      };

      /** Removes a closeable tab and activates the next tab in its pane the same way manual closing does. */
      const removeCloseableTab = (id: string, recordClosed: boolean) => {
        const state = core(get());
        const tab = state.tabs.find((t) => t.id === id);
        if (!tab || !tab.closeable || !canCloseTab(tab, state.tabs)) return;

        closeInterceptors.delete(id);
        if (recordClosed && tab.kind !== 'compose') {
          const { kind, labelKey, title, paneId, emailData, folderData, searchData, appData, pageData, documentData, adminPath } = tab;
          set({ closedTabs: [{ id, kind, labelKey, title, paneId, emailData, folderData, searchData, appData, pageData, documentData, adminPath }, ...get().closedTabs].slice(0, MAX_CLOSED_TABS) });
        }

        commit((s) => ({
          ...s,
          tabs: s.tabs.filter((t) => t.id !== id),
          // If the closed tab was active, activate the most recently used
          // remaining tab in its pane (falling back to a neighbour when no
          // history exists). normalize() covers the emptied-pane cases.
          activeTabId: tab.paneId === 'main' && s.activeTabId === id
            ? (nextActiveInPane(s.tabs, s.tabHistory, id, 'main') ?? s.activeTabId)
            : s.activeTabId,
          activeSplitTabId: tab.paneId === 'split' && s.activeSplitTabId === id
            ? nextActiveInPane(s.tabs, s.tabHistory, id, 'split')
            : s.activeSplitTabId,
          tabHistory: (s.tabHistory ?? []).filter((entry) => entry !== id),
        }));
      };

      return {
        tabs: [HOME_TAB],
        activeTabId: HOME_TAB.id,
        activeSplitTabId: null,
        focusedPaneId: 'main',
        splitSide: 'right',
        loadedTabIds: [HOME_TAB.id],
        tabHistory: [HOME_TAB.id],
        closedTabs: [],
        splitRatio: 0.5,

        setSplitRatio: (ratio) => {
          const next = splitRatioWithin(ratio);
          if (next !== get().splitRatio) set({ splitRatio: next });
        },

        openTab: (kind) => {
          const state = core(get());
          // Embedded in another site the console has a window of its own (lib/admin/open-console.ts).
          if (kind === 'admin' && isEmbedded()) return state.activeTabId;
          // App tabs are singletons across the whole workspace: opening one
          // that already exists focuses it wherever it lives (fixes the
          // duplicate-Settings-tab bug), it never creates a second copy.
          const existing = state.tabs.find((tab) => tab.kind === kind);
          if (existing) return showExisting(existing);
          const newTab: ProTab = {
            id: generateUUID(),
            kind,
            labelKey: kind,
            closeable: true,
            paneId: state.focusedPaneId,
          };
          commit((s) => withTabActivated({ ...s, tabs: [...s.tabs, newTab] }, newTab));
          return newTab.id;
        },

        openComposeTab: (data) => {
          const existing = tabOnDraft(get().tabs, data.initialData);
          if (existing) return showExisting(existing);
          // "Always write messages in a new window": the window instead of a tab, and the
          // tab after all when the window doesn't show it.
          const addTab = () => get().openComposeTabHere(data);
          if (openComposerInWindow(composePayloadOf(data), { notShown: addTab })) return '';
          return addTab();
        },

        openComposeTabHere: (data) => {
          const newTab: ProTab = {
            id: generateUUID(),
            kind: 'compose',
            labelKey: '',
            title: data.title,
            closeable: true,
            composeData: data,
            paneId: get().focusedPaneId,
          };
          commit((s) => withTabActivated({ ...s, tabs: [...s.tabs, newTab] }, newTab));
          return newTab.id;
        },

        openEmailTab: (data, opts) => {
          const state = core(get());

          // Same email already open anywhere: focus it, never open twice.
          // Of the same login: ids and account ids repeat across servers.
          const existing = state.tabs.find(
            (tab) => tab.kind === 'email' && tab.emailData && isSameEmailTab(tab.emailData, data),
          );
          if (existing) return showExisting(existing, opts);

          const newTab: ProTab = {
            id: generateUUID(),
            kind: 'email',
            labelKey: '',
            title: data.title,
            closeable: true,
            emailData: data,
            paneId: opts?.pane ?? state.focusedPaneId,
          };
          addTab(newTab, opts);
          return newTab.id;
        },

        openFolderTab: (data, opts) => {
          const state = core(get());

          // Same folder already open anywhere: focus it, never open twice.
          const existing = state.tabs.find(
            (tab) => tab.kind === 'folder'
              && tab.folderData?.mailboxId === data.mailboxId
              && (tab.folderData?.accountId ?? null) === (data.accountId ?? null)
          );
          if (existing) return showExisting(existing, opts);

          const newTab: ProTab = {
            id: generateUUID(),
            kind: 'folder',
            labelKey: '',
            title: data.title,
            closeable: true,
            folderData: data,
            paneId: opts?.pane ?? state.focusedPaneId,
          };
          addTab(newTab, opts);
          return newTab.id;
        },

        openSearchTab: (data, opts) => {
          const state = core(get());

          // Same query already open: focus it, never open twice.
          const existing = state.tabs.find(
            (tab) => tab.kind === 'search'
              && tab.searchData?.query === data.query
              && tab.searchData?.scope === data.scope
              && (tab.searchData?.accountId ?? null) === (data.accountId ?? null)
          );
          if (existing) return showExisting(existing, opts);

          const newTab: ProTab = {
            id: generateUUID(),
            kind: 'search',
            labelKey: '',
            title: data.title,
            closeable: true,
            searchData: data,
            paneId: opts?.pane ?? state.focusedPaneId,
          };
          addTab(newTab, opts);
          return newTab.id;
        },

        updateSearchTab: (id, data) => {
          set({
            tabs: get().tabs.map((tab) => {
              if (tab.id !== id || tab.kind !== 'search' || !tab.searchData) return tab;
              const searchData = { ...tab.searchData, ...data };
              return { ...tab, searchData, title: searchData.title };
            }),
          });
        },

        requestCloseTab: (id) => {
          const interceptor = closeInterceptors.get(id);
          if (interceptor) {
            interceptor();
            return;
          }
          get().closeTab(id);
        },

        closeTab: (id) => {
          const state = core(get());
          const tab = state.tabs.find((t) => t.id === id);
          if (!tab || !canCloseTab(tab, state.tabs)) return;
          if (!tab.closeable) {
            // Mail alone on its side: back to the others, behind the one in front there.
            commit((s) => ({
              ...s,
              tabs: s.tabs.map((t) => ({ ...t, paneId: 'main' as const })),
              activeTabId: (tab.paneId === 'main' ? s.activeSplitTabId : s.activeTabId) ?? s.activeTabId,
              activeSplitTabId: null,
              focusedPaneId: 'main',
            }));
            return;
          }

          removeCloseableTab(id, true);
        },

        requestCloseOthers: (id) => {
          const { tabs, requestCloseTab } = get();
          const kept = tabs.find((tab) => tab.id === id);
          if (!kept) return;
          get().setActiveTab(id);
          for (const tab of tabs) if (tab.id !== id && tab.closeable && tab.paneId === kept.paneId) requestCloseTab(tab.id);
        },

        reopenClosedTab: (id) => {
          const { closedTabs, tabs } = get();
          const closed = id ? closedTabs.find((tab) => tab.id === id) : closedTabs[0];
          if (!closed) return false;
          set({ closedTabs: closedTabs.filter((tab) => tab !== closed) });
          // The other pane may be gone since.
          const pane: ProPaneId = closed.paneId === 'split' && hasSplitPane({ tabs }) ? 'split' : 'main';
          if (closed.emailData) get().openEmailTab(closed.emailData, { pane });
          else if (closed.folderData) get().openFolderTab(closed.folderData, { pane });
          else if (closed.searchData) get().openSearchTab(closed.searchData, { pane });
          else if (closed.appData) get().openSidebarAppTab(closed.appData.appId, closed.title ?? '');
          else if (closed.documentData) {
            // Closed before its name was read again: it is read now, as after a reload (useRestoredTabTitles).
            const name = closed.documentData.name ?? (closed.title === TITLE_UNTIL_LOADED ? undefined : closed.title);
            get().openDocumentTab({ ...closed.documentData, name }, { pane });
          }
          else if (closed.pageData) get().openPluginPageTab(closed.pageData, closed.title ?? '');
          else {
            get().openTab(closed.kind as ProAppTabKind);
            if (closed.adminPath) get().showAdminPage(closed.adminPath);
          }
          return true;
        },

        activateNeighbor: (by) => {
          const { tabs, focusedPaneId, activeTabId, activeSplitTabId, setActiveTab } = get();
          const strip = tabs.filter((tab) => tab.paneId === focusedPaneId);
          const at = strip.findIndex((tab) => tab.id === (focusedPaneId === 'split' ? activeSplitTabId : activeTabId));
          if (strip.length > 1) setActiveTab(strip[(at + by + strip.length) % strip.length].id);
        },

        setActiveTab: (id) => {
          const state = core(get());
          const tab = state.tabs.find((t) => t.id === id);
          if (!tab) return;
          if (tab.paneId === 'main'
            && state.activeTabId === id && state.focusedPaneId === 'main') return;
          if (tab.paneId === 'split'
            && state.activeSplitTabId === id && state.focusedPaneId === 'split') return;
          commit((s) => withTabActivated(s, tab));
        },

        setFocusedPane: (paneId) => {
          const state = core(get());
          if (state.focusedPaneId === paneId) return;
          commit((s) => {
            const focusedTabId = paneId === 'split' ? s.activeSplitTabId : s.activeTabId;
            return {
              ...s,
              focusedPaneId: paneId,
              tabHistory: focusedTabId ? pushTabHistory(s.tabHistory, focusedTabId) : s.tabHistory,
            };
          });
        },

        setSplitSide: (side) => {
          if (get().splitSide === side) return;
          commit((s) => ({ ...s, splitSide: side }));
        },

        reorderTab: (draggedId, targetTabId, edge) => {
          const state = core(get());
          if (draggedId === targetTabId) return;
          const dragged = state.tabs.find((t) => t.id === draggedId);
          const target = state.tabs.find((t) => t.id === targetTabId);
          if (!dragged || !target) return;

          commit((s) => {
            const rest = s.tabs.filter((t) => t.id !== draggedId);
            const insertAt = rest.findIndex((t) => t.id === targetTabId) + (edge === 'after' ? 1 : 0);
            const moved: ProTab = dragged.paneId === target.paneId
              ? dragged
              : { ...dragged, paneId: target.paneId };
            const tabs = [...rest];
            tabs.splice(insertAt, 0, moved);

            let next: ProTabCoreState = { ...s, tabs };
            if (dragged.paneId !== target.paneId) {
              // The old pane needs a new active tab if the dragged one was
              // active there (its neighbour in the pre-move list); the new
              // pane activates the dragged tab.
              if (dragged.paneId === 'main' && s.activeTabId === draggedId) {
                next = { ...next, activeTabId: nextActiveInPane(s.tabs, s.tabHistory, draggedId, 'main') ?? s.activeTabId };
              }
              if (dragged.paneId === 'split' && s.activeSplitTabId === draggedId) {
                next = { ...next, activeSplitTabId: nextActiveInPane(s.tabs, s.tabHistory, draggedId, 'split') };
              }
              next = withTabActivated(next, moved);
            }
            return next;
          });
        },

        moveTabToPane: (tabId, paneId, opts) => {
          const state = core(get());
          const tab = state.tabs.find((t) => t.id === tabId);
          if (!tab) return;
          if (tab.paneId === paneId) return;

          const openingSplit = paneId === 'split' && !hasSplitPane(state);

          commit((s) => {
            const tabs = s.tabs.map((t) => (t.id === tabId ? { ...t, paneId } : t));
            const moved = { ...tab, paneId };
            let next: ProTabCoreState = {
              ...s,
              tabs,
              splitSide: openingSplit ? (opts?.side ?? s.splitSide) : s.splitSide,
            };
            // Hand the vacated pane to a neighbour (from the pre-move list)
            // before activating the moved tab in its new pane. If the
            // vacated pane emptied, normalize() collapses/merges as needed.
            if (tab.paneId === 'main' && s.activeTabId === tabId) {
              next = { ...next, activeTabId: nextActiveInPane(s.tabs, s.tabHistory, tabId, 'main') ?? s.activeTabId };
            }
            if (tab.paneId === 'split' && s.activeSplitTabId === tabId) {
              next = { ...next, activeSplitTabId: nextActiveInPane(s.tabs, s.tabHistory, tabId, 'split') };
            }
            return withTabActivated(next, moved);
          });
        },

        showMessageInTab: (id, data) => {
          set({ tabs: get().tabs.map((tab) => (tab.id === id && tab.kind === 'email' ? { ...tab, title: data.title, emailData: data } : tab)) });
        },

        dockReply: (id, data) => {
          set({ tabs: get().tabs.map((tab) => (tab.id === id && tab.kind === 'email' ? { ...tab, composeData: data, draft: undefined, login: undefined } : tab)) });
        },

        undockReply: (id) => {
          set({ tabs: get().tabs.map((tab) => (tab.id === id && tab.kind === 'email' ? { ...tab, composeData: undefined, draft: undefined, login: undefined } : tab)) });
        },

        showFolderInTab: (id, mailboxId, title) => {
          const tab = get().tabs.find((candidate) => candidate.id === id);
          if (!tab?.folderData || (tab.folderData.mailboxId === mailboxId && tab.title === title)) return;
          set({ tabs: get().tabs.map((other) => (other === tab ? { ...tab, title, folderData: { ...tab.folderData!, mailboxId, title } } : other)) });
        },

        updateTabTitle: (id, title) => {
          set({
            tabs: get().tabs.map((tab) => (tab.id === id
              ? { ...tab, title, ...(tab.emailData ? { emailData: { ...tab.emailData, title } } : {}) }
              : tab)),
          });
        },

        nameTabLogin: (id, login) => {
          const tab = get().tabs.find((candidate) => candidate.id === id);
          if (!tab || !login) return;
          const unnamedEmail = tab.kind === 'email' && !!tab.emailData && !tab.emailData.clientAccountId;
          const unnamedFolder = tab.kind === 'folder' && !!tab.folderData && !tab.folderData.accountId;
          if (!unnamedEmail && !unnamedFolder) return;
          set({
            tabs: get().tabs.map((candidate) => {
              if (candidate.id !== id) return candidate;
              if (unnamedEmail) return { ...candidate, emailData: { ...candidate.emailData!, clientAccountId: login } };
              return { ...candidate, folderData: { ...candidate.folderData!, accountId: login } };
            }),
          });
        },

        openSidebarAppTab: (appId, name) => {
          const existing = get().tabs.find((tab) => tab.appData?.appId === appId);
          if (existing) return showExisting(existing);
          const newTab: ProTab = { id: generateUUID(), kind: 'sidebar-app', labelKey: '', title: name, closeable: true, appData: { appId }, paneId: get().focusedPaneId };
          addTab(newTab);
          return newTab.id;
        },

        openPluginPageTab: (page, name) => {
          const existing = get().tabs.find((tab) => tab.pageData?.pluginId === page.pluginId && tab.pageData.pageId === page.pageId);
          if (existing) {
            if (page.path !== undefined && page.path !== existing.pageData?.path) {
              set({ tabs: get().tabs.map((tab) => (tab.id === existing.id ? { ...tab, pageData: page } : tab)) });
            }
            return showExisting(existing);
          }
          const newTab: ProTab = { id: generateUUID(), kind: 'plugin-page', labelKey: '', title: name, closeable: true, pageData: page, paneId: get().focusedPaneId };
          addTab(newTab);
          return newTab.id;
        },

        closePluginPageTab: (pluginId, pageId) => {
          const tab = get().tabs.find(
            (candidate) =>
              candidate.kind === 'plugin-page' &&
              candidate.closeable &&
              !candidate.composeData &&
              !candidate.draft &&
              candidate.pageData?.pluginId === pluginId &&
              candidate.pageData?.pageId === pageId,
          );
          if (!tab || closeInterceptors.has(tab.id)) return;
          removeCloseableTab(tab.id, false);
        },

        openDocumentTab: (doc, opts) => {
          const existing = get().tabs.find((tab) => tab.documentData && documentKey(tab.documentData) === documentKey(doc));
          if (existing) return showExisting(existing, opts);
          const newTab: ProTab = {
            id: generateUUID(), kind: 'document', labelKey: '', title: doc.name ?? TITLE_UNTIL_LOADED, closeable: true, documentData: doc,
            paneId: opts?.pane ?? get().focusedPaneId,
          };
          addTab(newTab, opts);
          return newTab.id;
        },

        nameDocumentTab: (id, doc) => {
          set({ tabs: get().tabs.map((tab) => (tab.id === id && tab.kind === 'document' ? { ...tab, title: doc.name, documentData: doc } : tab)) });
        },

        showAdminPage: (path) => {
          const tab = get().tabs.find((candidate) => candidate.kind === 'admin');
          if (tab && tab.adminPath !== path) set({ tabs: get().tabs.map((other) => (other === tab ? { ...tab, adminPath: path } : other)) });
        },

        closeAppTab: (kind) => {
          const tab = get().tabs.find((candidate) => candidate.kind === kind);
          if (tab) get().closeTab(tab.id);
        },

        takeLoginTabs: (login) => {
          const taken = storedTabs(get().tabs.filter((tab) => tab.closeable && loginOfTab(tab) === login));
          // Another window may have written the list for the next start.
          const listed = takeListedTabs(login);
          get().closeLoginTabs(login);
          return [...taken, ...listed.filter((tab) => !taken.some((other) => other.id === tab.id))];
        },

        bringTabs: (tabs) => {
          const missing = tabs.filter((tab) => !get().tabs.some((other) => other.id === tab.id));
          if (missing.length > 0) commit((s) => ({ ...s, tabs: [...s.tabs, ...missing] }));
        },

        closeLoginTabs: (login) => {
          // Nor can they come back: the account is no longer here.
          if (get().closedTabs.some((tab) => loginOfTab(tab) === login)) {
            set({ closedTabs: get().closedTabs.filter((tab) => loginOfTab(tab) !== login) });
          }
          const gone = new Set(get().tabs.filter((tab) => tab.closeable && loginOfTab(tab) === login).map((tab) => tab.id));
          // A reply sent through it, under a message of another account.
          for (const tab of get().tabs) if (!gone.has(tab.id) && tab.kind === 'email' && loginOfReply(tab) === login) get().undockReply(tab.id);
          if (gone.size === 0) return;
          for (const id of gone) closeInterceptors.delete(id);
          commit((s) => {
            const tabs = s.tabs.filter((tab) => !gone.has(tab.id));
            // The tab used before it comes to the front, as when one is closed.
            const next = (pane: ProPaneId) => (s.tabHistory ?? []).find((id) => tabs.some((tab) => tab.id === id && tab.paneId === pane)) ?? null;
            return {
              ...s,
              tabs,
              activeTabId: gone.has(s.activeTabId) ? next('main') ?? s.activeTabId : s.activeTabId,
              activeSplitTabId: s.activeSplitTabId && gone.has(s.activeSplitTabId) ? next('split') : s.activeSplitTabId,
            };
          });
        },

        noteComposeDraft: (id, draft) => {
          const tab = get().tabs.find((candidate) => candidate.id === id);
          if (!tab || (tab.kind !== 'compose' && !tab.composeData)) return;
          const { draftId, localAccountId, ownerAccountId } = tab.draft ?? {};
          if (draftId === draft.draftId && localAccountId === draft.localAccountId && ownerAccountId === draft.ownerAccountId) return;
          set({ tabs: get().tabs.map((candidate) => (candidate.id === id ? { ...candidate, draft } : candidate)) });
        },

        noteComposeLogin: (id, login) => {
          const tab = get().tabs.find((candidate) => candidate.id === id);
          if (!tab || (tab.kind !== 'compose' && !tab.composeData) || (tab.login ?? null) === login) return;
          set({ tabs: get().tabs.map((candidate) => (candidate.id === id ? { ...candidate, login: login ?? undefined } : candidate)) });
        },

        restoreComposeTab: (id, data) => {
          set({
            tabs: get().tabs.map((tab) => (tab.id === id && !!tab.draft && !tab.composeData
              ? { ...tab, ...(tab.kind === 'compose' ? { title: data.title } : {}), composeData: data }
              : tab)),
          });
        },

        updateComposeDraft: (id, draft) => {
          set({
            tabs: get().tabs.map((tab) => {
              if (tab.id !== id || !tab.composeData) return tab;
              // The draft now carries the user's own text: a remount must not
              // apply the plugin's prefill over it again.
              return { ...tab, composeData: { ...tab.composeData, initialData: draft, prefill: null } };
            }),
          });
        },
      };
    },
    {
      name: PRO_TABS_KEY,
      version: 5,
      storage: createJSONStorage(() => proTabStorage),
      // Which tabs were loaded is not stored: after a reload only the ones in
      // front are, and the others when they are opened.
      partialize: (state) => ({
        tabs: storedTabs(state.tabs),
        activeTabId: state.activeTabId,
        activeSplitTabId: state.activeSplitTabId,
        focusedPaneId: state.focusedPaneId,
        splitSide: state.splitSide,
        splitRatio: state.splitRatio,
        tabHistory: state.tabHistory,
      }),
      // Any stored copy is taken as it is: normalize() on rehydrate repairs
      // what an older version left out (zustand drops a copy of another
      // version when there is no migrate).
      migrate: (persisted) => persisted as Partial<ProTabCoreState>,
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        const normalized = normalizeProTabState({
          tabs: Array.isArray(state.tabs) ? state.tabs.filter((tab) => tab.kind !== 'admin' || !isEmbedded()) : [],
          activeTabId: state.activeTabId,
          activeSplitTabId: state.activeSplitTabId ?? null,
          focusedPaneId: state.focusedPaneId ?? 'main',
          splitSide: state.splitSide ?? 'right',
          loadedTabIds: [],
          tabHistory: Array.isArray(state.tabHistory) ? state.tabHistory : [],
        });
        state.tabs = normalized.tabs;
        state.activeTabId = normalized.activeTabId;
        state.activeSplitTabId = normalized.activeSplitTabId;
        state.focusedPaneId = normalized.focusedPaneId;
        state.splitSide = normalized.splitSide;
        state.splitRatio = splitRatioWithin(state.splitRatio);
        state.loadedTabIds = normalized.loadedTabIds;
        state.tabHistory = normalized.tabHistory;
      },
    },
  ),
);

// Turned on just now: the stored copy loses its searches at once, not at the next tab change.
useOfflineStore.subscribe((state, prev) => {
  if (state.enabled !== prev.enabled && state.enabled.length > 0) useProTabStore.setState({});
});
