"use client";

import { useEffect, useId, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import {
  AlertCircle,
  CornerDownLeft,
  History,
  Keyboard,
  Loader2,
  LogOut,
  Mail,
  Moon,
  PenSquare,
  Puzzle,
  Search,
  Settings,
  Sun,
  X,
  Calendar,
  ListCheck,
  Users,
  User,
  Folder,
} from "@/components/icons";
import type { AppIcon } from "@/components/icons";
import { lazyNamedIconComponent } from "@/components/icons/use-named-icon";
import { usePathname, useRouter } from "@/i18n/navigation";
import { useAuthStore } from "@/stores/auth-store";
import { useAccountStore } from "@/stores/account-store";
import { useGlobalSearchStore } from "@/stores/global-search-store";
import { usePolicyStore } from "@/stores/policy-store";
import { useThemeStore } from "@/stores/theme-store";
import { useSettingsStore } from "@/stores/settings-store";
import { usePluginActions } from "@/components/plugins/plugin-actions";
import { useOpenSettings } from "@/hooks/use-open-settings";
import { usePluginPages, pluginPageHref } from "@/hooks/use-plugin-pages";
import { runAction } from "@/lib/plugin-sandbox/actions";
import { isComposingKey } from "@/lib/composing-key";
import { currentAppContext } from "@/lib/plugin-sandbox/app-context";
import { navigateInApp } from "@/lib/plugin-sandbox/page-navigation";
import { parkAppCommand, requestAppCommand, type AppCommand } from "@/lib/app-commands";
import { commandMatches, useRegisteredCommandGroups } from "@/lib/command-registry";
import { mailKeyHint } from "@/lib/keyboard-shortcuts/key-table";
import { shortcutAlternatives } from "@/lib/shortcut-keys";
import { toUnicodeEmail } from "@/lib/idn";
import { shortcutKey } from "@/lib/keyboard";
import { isSingleKeyHint } from "@/lib/single-key-shortcuts";
import { useFocusTrap } from "@/hooks/use-focus-trap";
import { useMediaQuery } from "@/hooks/use-media-query";
import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/cn";
import { PaletteResultRow } from "@/components/global-search/palette-result-row";
import { SearchScopeChips } from "@/components/global-search/search-scope-chips";
import { useGlobalSearch } from "@/hooks/use-global-search";
import { openHit } from "@/lib/global-search/open-hit";
import { SEARCH_KINDS, type GlobalSearchHit } from "@/lib/global-search/types";
import { useProTabStore } from "@/stores/pro-tab-store";
import { useSearchHistoryStore } from "@/stores/search-history-store";

/** What each login is asked for, and how much of it is listed. */
const LOCAL_LIMIT = 10;
const REMOTE_LIMIT = 25;
const MAX_HITS_PER_KIND = 5;
/** Beside results, the commands are the shorter part. */
const MAX_COMMANDS_WITH_RESULTS = 6;

interface PaletteCommand {
  id: string;
  label: string;
  icon: AppIcon | ComponentType<{ className?: string }>;
  /** Muted text right after the label: where a folder is. */
  detail?: string;
  /** Shown at the end of the row: the plugin that added the entry. */
  source?: string;
  /** The heading of the group the command is listed under. */
  group: string;
  keywords?: readonly string[];
  /** Key hint at the end of the row (devices with a keyboard only). */
  shortcut?: string;
  run: () => void;
}

/** Whether Pro shows mail in front: the Mail tab, a message or a folder. */
function mailTabInFront(): boolean {
  const { tabs, focusedPaneId, activeTabId, activeSplitTabId } = useProTabStore.getState();
  const kind = tabs.find((tab) => tab.id === (focusedPaneId === "split" ? activeSplitTabId : activeTabId))?.kind;
  return kind === "mail" || kind === "email" || kind === "folder";
}

/** A row that isn't a command: a search used before, all results. */
function Row({ index, activeIndex, optionId, onActive, icon: Icon, onRun, children }: {
  index: number;
  activeIndex: number;
  optionId: (index: number) => string;
  onActive: (index: number) => void;
  icon: AppIcon;
  onRun: () => void;
  children: ReactNode;
}) {
  return (
    <li role="presentation">
      <div
        id={optionId(index)}
        role="option"
        aria-selected={index === activeIndex}
        data-index={index}
        onMouseMove={() => { if (index !== activeIndex) onActive(index); }}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onRun}
        className={cn(
          "mx-1 flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-sm max-sm:min-h-[44px]",
          index === activeIndex ? "bg-muted text-foreground" : "text-foreground/90",
        )}
      >
        <Icon className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">{children}</span>
      </div>
    </li>
  );
}

/** The action surface plugins declare palette entries on (api.ui.setActions). */
const surface = "command-palette";

/** A row of the palette, in the order the arrow keys walk them. */
type PaletteOption =
  | { kind: "command"; command: PaletteCommand }
  | { kind: "all" }
  | { kind: "hit"; hit: GlobalSearchHit }
  | { kind: "recent"; term: string };

/**
 * The palette modal itself, loaded on the first open so cold start stays small. One for
 * both layouts: the app's commands, and with something typed also the mail, contacts,
 * events and files of every account that match (#641). `proShell`: results and pages
 * open in tabs, and all results of a search have one of their own.
 */
export function CommandPalette({ proShell = false, onClose, onShowShortcuts }: { proShell?: boolean; onClose: () => void; onShowShortcuts: () => void }) {
  const t = useTranslations("command_palette");
  const tCommon = useTranslations("common");
  const tSidebar = useTranslations("sidebar");
  const tGlobalSearch = useTranslations("global_search");
  const tDocuments = useTranslations("documents");
  const router = useRouter();
  const openSettings = useOpenSettings();
  const pathname = usePathname();
  const listId = useId();
  const optionId = (index: number) => `${listId}-option-${index}`;
  const query = useGlobalSearchStore((s) => s.query);
  const setQuery = useGlobalSearchStore((s) => s.setQuery);
  const scope = useGlobalSearchStore((s) => s.scope);
  const setScope = useGlobalSearchStore((s) => s.setScope);
  const accountId = useGlobalSearchStore((s) => s.accountId);
  const setAccountId = useGlobalSearchStore((s) => s.setAccountId);
  // Null until the arrow keys or the pointer moved it (see `activeIndex`).
  const [active, setActive] = useState<number | null>(null);
  // What a plugin's entry is about (the open message, the composer with the
  // focus), read as the palette opens, before it takes the focus.
  const [appContext] = useState(() => currentAppContext() as unknown as Record<string, unknown>);
  const listRef = useRef<HTMLUListElement>(null);
  const recentSearches = useSearchHistoryStore((s) => s.recentSearches);
  const addRecentSearch = useSearchHistoryStore((s) => s.addRecentSearch);
  const { outcome, parsed, isSearching } = useGlobalSearch({
    query, scope, accountId, localLimit: LOCAL_LIMIT, remoteLimit: REMOTE_LIMIT,
  });

  const client = useAuthStore((s) => s.client);
  const supportsCalendar = client?.supportsCalendars?.() ?? false;
  const isFeatureEnabled = usePolicyStore((s) => s.isFeatureEnabled);
  const colorModeLocked = usePolicyStore((s) => s.getColorModePolicy().locked);
  const resolvedTheme = useThemeStore((s) => s.resolvedTheme);
  const pluginActions = usePluginActions(surface);
  const pluginPages = usePluginPages();
  const registeredGroups = useRegisteredCommandGroups();
  const accounts = useAccountStore((s) => s.accounts);
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  // A touch screen has no keyboard to use the shortcuts with (R8).
  const touch = useMediaQuery("(pointer: coarse)");
  // With single-key shortcuts off, "r" or "#" does nothing: no hint for it.
  const singleKeys = useSettingsStore((s) => s.singleKeyShortcuts !== false);
  const keySet = useSettingsStore((s) => s.keySet);
  const tasksAppShown = useSettingsStore((s) => s.enableCalendarTasks && s.showTasksApp);
  const hintKeys = (shortcut: string) => shortcutAlternatives(shortcut).filter((key) => singleKeys || !isSingleKeyHint(key));

  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useFocusTrap({ isActive: true, onEscape: onClose, restoreFocus: true, initialFocus: () => inputRef.current });

  const commands = useMemo<PaletteCommand[]>(() => {
    // In Pro the shell answers with a tab.
    const go = (href: string) => () => { if (!navigateInApp(href)) router.push(href); };
    // Compose and search belong to the mail page: run there, or open mail first.
    const onMail = (command: AppCommand) => () => {
      // Its search field is on the Mail tab, which may be behind another.
      if (proShell && command === "search") useProTabStore.getState().openTab("mail");
      if (requestAppCommand(command)) return;
      parkAppCommand(command);
      router.push("/");
    };
    const inMail = pathname === "/" || pathname === "" || pathname === "/mail" || pathname.startsWith("/mail/")
      || (proShell && mailTabInFront());
    const navigation = t("group_navigation");
    const actions = t("group_actions");
    const account = t("group_account");
    const general = t("group_general");
    const registered = registeredGroups.flatMap((group) =>
      group.commands.map((command) => ({
        kind: command.kind ?? "action",
        heading: command.kind === "place" ? group.placesLabel ?? group.label : command.kind === "general" ? general : actions,
        entry: {
          id: `app:${group.label}:${command.id}`,
          icon: command.icon ?? Puzzle,
          label: command.label,
          detail: command.detail,
          keywords: command.keywords,
          shortcut: command.shortcut,
          run: command.run,
        },
      })),
    );
    const registeredOf = (kind: "action" | "place" | "general") =>
      registered.filter((r) => r.kind === kind).map((r): PaletteCommand => ({ ...r.entry, group: r.heading }));
    const appActions = registeredOf("action");
    // An app reads by its name; "go to" still finds it.
    const app = (id: string, icon: AppIcon | ComponentType<{ className?: string }>, name: string, href: string, source?: string): PaletteCommand =>
      ({ id, group: navigation, icon, label: name, keywords: [t("go_to", { name })], source, run: go(href) });
    const apps: PaletteCommand[] = [app("go-mail", Mail, tSidebar("mail"), "/")];
    if (supportsCalendar && isFeatureEnabled("calendarEnabled")) {
      apps.push(app("go-calendar", Calendar, tSidebar("calendar"), "/calendar"));
      if (tasksAppShown && isFeatureEnabled("calendarTasksEnabled")) {
        apps.push(app("go-tasks", ListCheck, tSidebar("tasks"), "/tasks"));
      }
    }
    if ((client?.supportsContacts?.() ?? false) && isFeatureEnabled("contactsEnabled")) {
      apps.push(app("go-contacts", Users, tSidebar("contacts"), "/contacts"));
    }
    if ((client?.supportsFiles?.() ?? false) && isFeatureEnabled("filesEnabled")) {
      apps.push(app("go-files", Folder, tSidebar("files"), "/files"));
    }
    // Plugin pages sit next to the built-in apps in the rail and the tab bar.
    for (const page of pluginPages) {
      apps.push(app(`go-page:${page.pluginId}:${page.id}`, lazyNamedIconComponent(page.icon, Puzzle), page.title, pluginPageHref(page), page.pluginName));
    }
    apps.push({ ...app("go-settings", Settings, tSidebar("settings"), "/settings"), run: () => { if (!navigateInApp("/settings")) openSettings(); } });
    // "c" and "/" compose and search only in Mail; another app may give the
    // same keys its own meaning (Calendar: new event, search events), listed
    // with its own commands.
    const appKeys = new Set(appActions.map((c) => c.shortcut).filter(Boolean));
    const mailKey = (key: string | undefined) => (inMail && !appKeys.has(key) ? key : undefined);
    const mailActions: PaletteCommand[] = [
      { id: "compose", group: actions, icon: PenSquare, label: t("compose"), shortcut: mailKey(mailKeyHint("compose", keySet)), run: onMail("compose") },
      { id: "search", group: actions, icon: Search, label: t("search"), shortcut: mailKey(mailKeyHint("focus-search", keySet)), run: onMail("search") },
    ];
    // Actions first. In Mail, New message and Search lead, then what the open
    // message or folder offers; in another app its own actions lead (New event).
    const list: PaletteCommand[] = [
      ...(inMail ? [...mailActions, ...appActions] : [...appActions, ...mailActions]),
      ...apps,
      // Folders and pages to open, under their app's heading.
      ...registeredOf("place"),
      ...registeredOf("general"),
    ];
    // The theme policy can pin the color mode (#1280).
    if (!colorModeLocked) {
      list.push({
        id: "theme",
        group: general,
        icon: resolvedTheme === "dark" ? Sun : Moon,
        label: resolvedTheme === "dark" ? t("theme_light") : t("theme_dark"),
        run: () => useThemeStore.getState().setTheme(resolvedTheme === "dark" ? "light" : "dark"),
      });
    }
    if (!touch) {
      list.push({ id: "shortcuts", group: general, icon: Keyboard, label: t("shortcuts"), shortcut: "?", run: onShowShortcuts });
    }
    // Account: switch to each other signed-in account, sign out.
    for (const entry of accounts) {
      if (entry.id === activeAccountId) continue;
      const name = entry.label || toUnicodeEmail(entry.email || entry.username);
      list.push({
        id: `account:${entry.id}`,
        group: account,
        icon: User,
        label: t("switch_to", { account: name }),
        keywords: [tSidebar("switch_account"), entry.email],
        run: () => { void useAuthStore.getState().switchAccount(entry.id); },
      });
    }
    // It signs out of the open account only, as the account menu's entry says.
    const current = accounts.find((entry) => entry.id === activeAccountId);
    const currentName = current ? toUnicodeEmail(current.email || current.username) : "";
    list.push({
      id: "sign-out",
      group: account,
      icon: LogOut,
      label: currentName ? tSidebar("sign_out_of", { account: currentName }) : tSidebar("sign_out"),
      run: () => { void useAuthStore.getState().logout(); },
    });
    for (const action of pluginActions) {
      list.push({
        id: `plugin:${action.pluginId}:${action.id}`,
        group: t("group_plugins"),
        // Every row of the palette has an icon; a plugin command without one gets the plugin mark.
        icon: lazyNamedIconComponent(action.icon, Puzzle),
        label: action.label,
        source: action.pluginName,
        run: () => { void runAction(action, surface, appContext); },
      });
    }
    return list;
  }, [client, supportsCalendar, isFeatureEnabled, tasksAppShown, colorModeLocked, resolvedTheme, pluginActions, pluginPages, registeredGroups, accounts, activeAccountId, router, openSettings, pathname, proShell, t, tSidebar, onShowShortcuts, touch, appContext, keySet]);

  const needle = query.trim();
  const visible = needle
    ? commands.filter((c) => commandMatches(needle, c.label, [...(c.keywords ?? []), ...(c.detail ? [c.detail] : []), ...(c.source ? [c.source] : [])])).slice(0, MAX_COMMANDS_WITH_RESULTS)
    : commands;
  const kinds = needle ? SEARCH_KINDS.filter((kind) => parsed.scope === "all" || parsed.scope === kind) : [];
  const errors = kinds.flatMap((kind) => outcome.status[kind].errors);
  const options: PaletteOption[] = [
    ...visible.map((command): PaletteOption => ({ kind: "command", command })),
    ...(needle && proShell ? [{ kind: "all" } as const] : []),
    ...kinds.flatMap((kind) => outcome.hits[kind].slice(0, MAX_HITS_PER_KIND).map((hit): PaletteOption => ({ kind: "hit", hit }))),
    ...(needle ? [] : recentSearches.map((term): PaletteOption => ({ kind: "recent", term }))),
  ];
  // Enter runs the first row, but not a result nobody picked: they still come in and
  // move while the user types.
  const first = options.length === 0 || options[0].kind === "hit" ? -1 : 0;
  const activeIndex = active === null ? first : Math.min(active, options.length - 1);
  const typed = (value: string) => { setQuery(value); setActive(null); };
  const noHits = !kinds.some((kind) => outcome.hits[kind].length > 0);

  // Close when the page changes underneath (a "go to" command ran).
  const startPath = useRef(pathname);
  useEffect(() => {
    if (pathname !== startPath.current) onClose();
  }, [pathname, onClose]);

  useEffect(() => {
    if (activeIndex < 0) return;
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`);
    node?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex]);

  const run = (option: PaletteOption) => {
    if (option.kind === "recent") {
      typed(option.term);
      return;
    }
    onClose();
    if (option.kind === "command") {
      option.command.run();
      return;
    }
    addRecentSearch(needle);
    if (option.kind === "all") useProTabStore.getState().openSearchTab({ query: needle, scope, accountId, title: needle });
    else void openHit(option.hit, { proShell, navigate: (path) => router.push(path), blockedText: tDocuments("blocked_here") });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (isComposingKey(event)) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (options.length) setActive((activeIndex + 1) % options.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (options.length) setActive(activeIndex <= 0 ? options.length - 1 : activeIndex - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActive(Math.max(0, options.length - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (activeIndex >= 0) run(options[activeIndex]);
    } else if ((event.ctrlKey || event.metaKey) && shortcutKey(event) === "k") {
      event.preventDefault();
      onClose();
    }
  };

  const rowProps = { optionId, activeIndex, onActive: setActive };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center bg-black/50 p-4 pt-[12vh] max-sm:p-0 max-sm:pt-0"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("title")}
        className={cn(
          "w-full max-w-xl overflow-hidden rounded-lg border border-border bg-background text-foreground shadow-xl",
          "max-sm:h-full max-sm:max-w-none max-sm:rounded-none max-sm:border-0 max-sm:pt-[var(--app-top-inset)]",
          "flex flex-col",
        )}
      >
        <div className="flex items-center gap-2 border-b border-border px-3">
          <Search className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            data-global-search-input=""
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
            aria-label={t("title")}
            value={query}
            onChange={(e) => typed(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={t("placeholder_search")}
            autoComplete="off"
            spellCheck={false}
            className="h-12 flex-1 min-w-0 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus-inset"
          />
          {isSearching && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />}
          <span className="sr-only" role="status">{isSearching ? tGlobalSearch("searching") : ""}</span>
          <kbd className="hidden sm:inline-flex items-center rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">Esc</kbd>
          {/* Full screen on a phone: no backdrop to tap and no Escape key (R4). */}
          <IconButton label={tCommon("close")} size="icon-lg" className="sm:hidden -me-2" onClick={onClose}>
            <X />
          </IconButton>
        </div>
        {needle && (
          <div className="border-b border-border px-3 py-2">
            <SearchScopeChips
              scope={scope}
              onScopeChange={setScope}
              accounts={accounts.filter((a) => a.isConnected).map((a) => ({ localAccountId: a.id, label: a.label || a.email }))}
              accountId={accountId}
              onAccountChange={setAccountId}
            />
          </div>
        )}
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={t("title")}
          className="max-h-[60vh] max-sm:max-h-none max-sm:flex-1 overflow-y-auto py-1"
        >
          {needle && visible.length === 0 && noHits && !isSearching && (
            <li role="presentation" className="px-4 py-6 text-center text-sm">
              <p className="text-foreground">{tGlobalSearch("no_results", { query: needle })}</p>
              <p className="mt-1 text-xs text-muted-foreground">{tGlobalSearch("server_hint")}</p>
            </li>
          )}
          {visible.map((command, index) => {
            const Icon = command.icon;
            const showGroup = index === 0 || visible[index - 1].group !== command.group;
            return (
              <li key={command.id} role="presentation">
                {showGroup && (
                  <div aria-hidden="true" className="px-3 pt-2 pb-1 text-2xs font-semibold text-muted-foreground">
                    {command.group}
                  </div>
                )}
                <div
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === activeIndex}
                  data-index={index}
                  data-command-id={command.id}
                  onMouseMove={() => { if (index !== activeIndex) setActive(index); }}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => run({ kind: "command", command })}
                  className={cn(
                    "mx-1 flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-sm max-sm:min-h-[44px]",
                    index === activeIndex ? "bg-muted text-foreground" : "text-foreground/90",
                  )}
                >
                  <Icon className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
                  <span className="flex-1 min-w-0 truncate">
                    {command.label}
                    {command.detail && <>{" "}<span className="ms-1.5 text-muted-foreground">{command.detail}</span></>}
                  </span>
                  {command.source && (
                    <span className="flex-shrink-0 truncate max-w-[40%] text-xs text-muted-foreground">{command.source}</span>
                  )}
                  {command.shortcut && hintKeys(command.shortcut).length > 0 && (
                    // Key hints only where there is a keyboard (R8).
                    <span className="flex-shrink-0 flex items-center gap-1 pointer-coarse:hidden" aria-hidden="true">
                      {hintKeys(command.shortcut).map((key) => (
                        <kbd key={key} className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">{key}</kbd>
                      ))}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
          {needle && proShell && (
            <Row index={visible.length} {...rowProps} icon={CornerDownLeft} onRun={() => run({ kind: "all" })}>{tGlobalSearch("show_all")}</Row>
          )}
          {kinds.map((kind) => {
            const hits = outcome.hits[kind].slice(0, MAX_HITS_PER_KIND);
            const loading = outcome.status[kind].status === "loading";
            if (hits.length === 0 && !loading) return null;
            return (
              <li key={kind} role="group" aria-label={tGlobalSearch(`scope_${kind}`)}>
                <div aria-hidden="true" className="flex items-center gap-2 px-3 pt-2 pb-1 text-2xs font-semibold text-muted-foreground">
                  {tGlobalSearch(`scope_${kind}`)}
                  {loading && <Loader2 className="h-3 w-3 animate-spin" />}
                </div>
                {hits.map((hit) => {
                  const index = options.findIndex((option) => option.kind === "hit" && option.hit === hit);
                  return (
                    <div key={`${hit.localAccountId}-${hit.id}`} role="none" data-index={index}>
                      <PaletteResultRow
                        hit={hit}
                        onOpen={() => run({ kind: "hit", hit })}
                        id={optionId(index)}
                        selected={index === activeIndex}
                        tabIndex={-1}
                        onMouseMove={() => { if (index !== activeIndex) setActive(index); }}
                        className={index === activeIndex ? "bg-muted" : undefined}
                      />
                    </div>
                  );
                })}
              </li>
            );
          })}
          {!needle && recentSearches.length > 0 && (
            <li role="group" aria-label={tGlobalSearch("recent_searches")}>
              <div aria-hidden="true" className="px-3 pt-2 pb-1 text-2xs font-semibold text-muted-foreground">{tGlobalSearch("recent_searches")}</div>
              <ul role="none">
                {recentSearches.map((term, position) => (
                  <Row key={term} index={visible.length + position} {...rowProps} icon={History} onRun={() => run({ kind: "recent", term })}>{term}</Row>
                ))}
              </ul>
            </li>
          )}
          {errors.map((error) => (
            <li key={error.localAccountId} role="presentation" className="flex items-center gap-2 px-3 py-1.5 text-xs text-muted-foreground">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-500" aria-hidden="true" />
              {tGlobalSearch("account_error", { account: error.accountLabel })}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
