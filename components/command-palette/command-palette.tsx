"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentType } from "react";
import { useTranslations } from "next-intl";
import {
  Keyboard,
  LogOut,
  Mail,
  Moon,
  PenSquare,
  Puzzle,
  Search,
  Settings,
  Sun,
  X,
  iconForName, Calendar, ListCheck, Users, User, Folder,
} from "@/components/icons";
import type { AppIcon } from "@/components/icons";
import { usePathname, useRouter } from "@/i18n/navigation";
import { useAuthStore } from "@/stores/auth-store";
import { useAccountStore } from "@/stores/account-store";
import { useGlobalSearchStore } from "@/stores/global-search-store";
import { useCalendarStore } from "@/stores/calendar-store";
import { usePolicyStore } from "@/stores/policy-store";
import { useThemeStore } from "@/stores/theme-store";
import { useSettingsStore } from "@/stores/settings-store";
import { usePluginActions } from "@/components/plugins/plugin-actions";
import { usePluginPages, pluginPageHref } from "@/hooks/use-plugin-pages";
import { LazyKeyboardShortcutsModal } from "@/components/lazy-keyboard-shortcuts-modal";
import { lazyComponent } from "@/lib/lazy-component";
import { isContextMenuOpen } from "@/components/ui/context-menu";
import { runAction } from "@/lib/plugin-sandbox/actions";
import { currentAppContext } from "@/lib/plugin-sandbox/app-context";
import { COMMAND_PALETTE_OPEN_EVENT, KEYBOARD_SHORTCUTS_OPEN_EVENT, parkAppCommand, requestAppCommand, type AppCommand } from "@/lib/app-commands";
import { commandMatches, useRegisteredCommandGroups } from "@/lib/command-registry";
import { shortcutAlternatives } from "@/lib/shortcut-keys";
import { toUnicodeEmail } from "@/lib/idn";
import { isEditableEventTarget, isKeyboardLayerOpen, shortcutKey } from "@/lib/keyboard";
import { isSingleKeyHint, isSingleKeyShortcutOff } from "@/lib/single-key-shortcuts";
import { useFocusTrap } from "@/hooks/use-focus-trap";
import { useMediaQuery } from "@/hooks/use-media-query";
import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/cn";

// "Search everything" draws nothing until it opens; its code comes with the first open.
const GlobalSearchPalette = lazyComponent(() => import("@/components/global-search/global-search-palette").then((m) => m.GlobalSearchPalette));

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

/** The action surface plugins declare palette entries on (api.ui.setActions). */
const surface = "command-palette";

/** Surfaces where the palette does not take Ctrl+K: the Pro shell uses it for global search. */
const isProShell = (pathname: string) => pathname === "/pro" || pathname.startsWith("/pro/");

/**
 * The command palette (Ctrl+K / ⌘K): a searchable list of the app's own
 * commands and of the entries plugins declare for `command-palette`.
 * Mounted once in the locale layout; it only listens while signed in.
 */
export function CommandPaletteHost() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const searchOpen = useGlobalSearchStore((s) => s.isOpen);
  const proShell = isProShell(pathname);
  const enabled = isAuthenticated && !proShell;

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (shortcutKey(event) !== "k") return;
      if (isEditableEventTarget(event)) return;
      event.preventDefault();
      setOpen((v) => !v);
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(COMMAND_PALETTE_OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(COMMAND_PALETTE_OPEN_EVENT, onOpen);
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) setOpen(false);
  }, [enabled]);

  // `?` opens the keyboard shortcuts in every app (R8), on the app's own
  // section. Captured before the apps' own key handlers, so Mail's doesn't
  // open a second copy.
  useEffect(() => {
    if (!isAuthenticated) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const question = shortcutKey(event) === "?";
      if (!question || isEditableEventTarget(event) || isContextMenuOpen()) return;
      // Another dialog, a menu or a popup is open: the key belongs to it.
      if (event.defaultPrevented || isKeyboardLayerOpen()) return;
      // Turned off with the other single-key shortcuts; the menu and the
      // command palette still open the help.
      if (isSingleKeyShortcutOff(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setShowShortcuts(true);
    };
    const onOpen = () => setShowShortcuts(true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener(KEYBOARD_SHORTCUTS_OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener(KEYBOARD_SHORTCUTS_OPEN_EVENT, onOpen);
    };
  }, [isAuthenticated]);

  return (
    <>
      {open && <CommandPalette onClose={() => setOpen(false)} onShowShortcuts={() => setShowShortcuts(true)} />}
      {/* "Search everything" in the standard shell; the Pro shell mounts its own. */}
      {enabled && searchOpen && <GlobalSearchPalette proShell={false} />}
      <LazyKeyboardShortcutsModal isOpen={showShortcuts} onClose={() => setShowShortcuts(false)} />
    </>
  );
}

function CommandPalette({ onClose, onShowShortcuts }: { onClose: () => void; onShowShortcuts: () => void }) {
  const t = useTranslations("command_palette");
  const tCommon = useTranslations("common");
  const tSidebar = useTranslations("sidebar");
  const tGlobalSearch = useTranslations("global_search");
  const router = useRouter();
  const pathname = usePathname();
  const listId = useId();
  const optionId = (index: number) => `${listId}-option-${index}`;
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  // What a plugin's entry is about (the open message, the composer with the
  // focus), read as the palette opens, before it takes the focus.
  const [appContext] = useState(() => currentAppContext() as unknown as Record<string, unknown>);
  const listRef = useRef<HTMLUListElement>(null);

  const client = useAuthStore((s) => s.client);
  const supportsCalendar = useCalendarStore((s) => s.supportsCalendar);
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
  const tasksAppShown = useSettingsStore((s) => s.enableCalendarTasks && s.showTasksApp);
  const hintKeys = (shortcut: string) => shortcutAlternatives(shortcut).filter((key) => singleKeys || !isSingleKeyHint(key));

  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useFocusTrap({ isActive: true, onEscape: onClose, restoreFocus: true, initialFocus: () => inputRef.current });

  const commands = useMemo<PaletteCommand[]>(() => {
    const go = (href: string) => () => router.push(href);
    // Compose and search belong to the mail page: run there, or open mail first.
    const onMail = (command: AppCommand) => () => {
      if (requestAppCommand(command)) return;
      parkAppCommand(command);
      router.push("/");
    };
    const inMail = pathname === "/" || pathname === "" || pathname === "/mail" || pathname.startsWith("/mail/");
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
    const app = (id: string, icon: AppIcon, name: string, href: string, source?: string): PaletteCommand =>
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
      apps.push(app(`go-page:${page.pluginId}:${page.id}`, iconForName(page.icon) ?? Puzzle, page.title, pluginPageHref(page), page.pluginName));
    }
    apps.push(app("go-settings", Settings, tSidebar("settings"), "/settings"));
    // "c" and "/" compose and search only in Mail; another app may give the
    // same keys its own meaning (Calendar: new event, search events), listed
    // with its own commands.
    const appKeys = new Set(appActions.map((c) => c.shortcut).filter(Boolean));
    const mailKey = (key: string) => (inMail && !appKeys.has(key) ? key : undefined);
    const mailActions: PaletteCommand[] = [
      { id: "compose", group: actions, icon: PenSquare, label: t("compose"), shortcut: mailKey("c"), run: onMail("compose") },
      { id: "search", group: actions, icon: Search, label: t("search"), shortcut: mailKey("/"), run: onMail("search") },
      {
        id: "search-everything",
        group: actions,
        icon: Search,
        label: tGlobalSearch("title"),
        keywords: [tSidebar("contacts"), tSidebar("calendar"), tSidebar("files")],
        run: () => useGlobalSearchStore.getState().openPalette(),
      },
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
        icon: iconForName(action.icon) ?? Puzzle,
        label: action.label,
        source: action.pluginName,
        run: () => { void runAction(action, surface, appContext); },
      });
    }
    return list;
  }, [client, supportsCalendar, isFeatureEnabled, tasksAppShown, colorModeLocked, resolvedTheme, pluginActions, pluginPages, registeredGroups, accounts, activeAccountId, router, pathname, t, tSidebar, tGlobalSearch, onShowShortcuts, touch, appContext]);

  // Mail lists its folders (places under their own heading): say they are found here too.
  const hasFolders = registeredGroups.some((g) => g.placesLabel && g.commands.some((c) => c.kind === "place"));
  const needle = query.trim();
  const visible = needle
    ? commands.filter((c) => commandMatches(needle, c.label, [...(c.keywords ?? []), ...(c.detail ? [c.detail] : []), ...(c.source ? [c.source] : [])]))
    : commands;
  const activeIndex = visible.length === 0 ? -1 : Math.min(active, visible.length - 1);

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

  const runCommand = useCallback((command: PaletteCommand) => {
    onClose();
    command.run();
  }, [onClose]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (visible.length) setActive((activeIndex + 1) % visible.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (visible.length) setActive((activeIndex - 1 + visible.length) % visible.length);
    } else if (event.key === "Home") {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActive(Math.max(0, visible.length - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (activeIndex >= 0) runCommand(visible[activeIndex]);
    } else if ((event.ctrlKey || event.metaKey) && shortcutKey(event) === "k") {
      event.preventDefault();
      onClose();
    }
  };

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
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
            aria-label={t("title")}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setActive(0); }}
            onKeyDown={onKeyDown}
            placeholder={hasFolders ? t("placeholder_folders") : t("placeholder")}
            autoComplete="off"
            spellCheck={false}
            className="h-12 flex-1 min-w-0 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus-inset"
          />
          <kbd className="hidden sm:inline-flex items-center rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[0.625rem] text-muted-foreground">Esc</kbd>
          {/* Full screen on a phone: no backdrop to tap and no Escape key (R4). */}
          <IconButton label={tCommon("close")} size="icon-lg" className="sm:hidden -me-2" onClick={onClose}>
            <X />
          </IconButton>
        </div>
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={t("title")}
          className="max-h-[60vh] max-sm:max-h-none max-sm:flex-1 overflow-y-auto py-1"
        >
          {visible.length === 0 && (
            <li role="presentation" className="px-4 py-6 text-center text-sm text-muted-foreground">{t("no_results")}</li>
          )}
          {visible.map((command, index) => {
            const Icon = command.icon;
            const showGroup = index === 0 || visible[index - 1].group !== command.group;
            return (
              <li key={command.id} role="presentation">
                {showGroup && (
                  <div aria-hidden="true" className="px-3 pt-2 pb-1 text-[0.6875rem] font-semibold text-muted-foreground">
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
                  onClick={() => runCommand(command)}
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
                        <kbd key={key} className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[0.625rem] text-muted-foreground">{key}</kbd>
                      ))}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
