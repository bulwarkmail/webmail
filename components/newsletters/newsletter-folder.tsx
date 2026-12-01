"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useId,
  type ComponentProps,
} from "react";
import { useTranslations } from "next-intl";
import {
  BookOpen,
  Check,
  ChevronDown,
  Menu,
  RefreshCw,
  UserMinus,
} from "@/components/icons";
import { ToolbarButton, ToolbarSearch } from "@/components/ui/toolbar";
import { Avatar } from "@/components/ui/avatar";
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSeparator,
  type ContextMenuPosition,
} from "@/components/ui/context-menu";
import { anchorPosition } from "@/hooks/use-context-menu";
import { EmailList } from "@/components/email/email-list";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { parseUnsubscribeMailto } from "@/lib/validation";
import { cn } from "@/lib/utils";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { Email } from "@/lib/jmap/types";
import { useNewsletterFolder } from "@/hooks/use-newsletter-folder";

interface NewsletterFolderProps {
  client: IJMAPClient | null;
  onOpenIssue: (email: Email) => Promise<unknown>;
  onOpenFolders?: () => void;
  onPublicationChange?: () => void;
  localAccountId?: string;
  listProps?: Omit<
    ComponentProps<typeof EmailList>,
    "emails" | "onEmailSelect" | "isLoading"
  >;
}

export function NewsletterFolder({
  client,
  onOpenIssue,
  onOpenFolders,
  onPublicationChange,
  localAccountId,
  listProps,
}: NewsletterFolderProps) {
  const t = useTranslations("newsletters");
  const tSidebar = useTranslations("sidebar");
  const [publicationPosition, setPublicationPosition] =
    useState<ContextMenuPosition | null>(null);
  const publicationTriggerRef = useRef<HTMLButtonElement>(null);
  const publicationMenuRef = useRef<HTMLDivElement>(null);
  const closePublicationMenu = useCallback(
    () => setPublicationPosition(null),
    [],
  );
  useEffect(() => {
    if (!publicationPosition) return;
    const doc = publicationTriggerRef.current?.ownerDocument ?? document;
    const dismissOutside = (event: Event) => {
      const path = event.composedPath();
      const trigger = publicationTriggerRef.current;
      const menu = publicationMenuRef.current;
      if ((trigger && path.includes(trigger)) || (menu && path.includes(menu)))
        return;
      closePublicationMenu();
    };
    // Keep the trigger inside the popup's interaction boundary. It must reach
    // its click handler while open so that a second click can toggle it closed.
    doc.addEventListener("pointerdown", dismissOutside, true);
    doc.addEventListener("mousedown", dismissOutside, true);
    const dismissFrameFocus = () => {
      if (doc.activeElement?.tagName === "IFRAME") closePublicationMenu();
    };
    doc.defaultView?.addEventListener("blur", dismissFrameFocus);
    return () => {
      doc.removeEventListener("pointerdown", dismissOutside, true);
      doc.removeEventListener("mousedown", dismissOutside, true);
      doc.defaultView?.removeEventListener("blur", dismissFrameFocus);
    };
  }, [publicationPosition, closePublicationMenu]);
  const panelId = useId();
  const {
    issues,
    loading,
    routingError,
    loadError,
    view,
    publication,
    query,
    setQuery,
    current,
    groups,
    matchingGroups,
    shownIssues,
    processing,
    confirm,
    setConfirm,
    setup,
    refresh,
    openIssue,
    prepareUnsubscribe,
    unsubscribe,
    choosePublication: selectPublication,
    showSubscriptions: selectSubscriptions,
    setView,
  } = useNewsletterFolder({ client, localAccountId, onOpenIssue });
  const mailto =
    confirm?.method.kind === "mailto"
      ? parseUnsubscribeMailto(confirm.method.url)
      : null;
  const choosePublication = (id: string) => {
    closePublicationMenu();
    selectPublication(id);
    onPublicationChange?.();
  };
  const showSubscriptions = () => {
    selectSubscriptions();
    onPublicationChange?.();
  };

  return (
    <div
      id={view === "subscriptions" ? "message-list" : undefined}
      tabIndex={-1}
      className="flex min-h-0 flex-1 flex-col bg-background text-foreground overflow-hidden"
    >
      <div className="flex min-w-0 min-h-0 flex-1 flex-col">
        <div
          className="flex h-14 shrink-0 items-center gap-1 border-b border-border px-3"
          data-newsletter-toolbar=""
        >
          {onOpenFolders && (
            <ToolbarButton label={tSidebar("folders")} onClick={onOpenFolders}>
              <Menu />
            </ToolbarButton>
          )}
          <ToolbarSearch
            className="min-w-0 flex-1"
            aria-label={t("search")}
            placeholder={t("search")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onClear={() => setQuery("")}
            clearLabel={tSidebar("clear_search")}
          />
          <ToolbarButton
            label={t("refresh")}
            disabled={loading}
            onClick={() => void refresh()}
          >
            <RefreshCw className={cn("size-4", loading && "animate-spin")} />
          </ToolbarButton>
        </div>
        <div
          className="flex shrink-0 items-stretch gap-1 border-b border-border px-2"
          role="tablist"
          aria-label={t("title")}
          onKeyDown={(event) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
              return;
            const tabs = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>(
                '[role="tab"]',
              ),
            );
            const currentIndex = tabs.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            if (currentIndex < 0) return;
            event.preventDefault();
            const rtl =
              getComputedStyle(event.currentTarget).direction === "rtl";
            const next =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? tabs.length - 1
                  : (currentIndex +
                      ((event.key === "ArrowRight") !== rtl ? 1 : -1) +
                      tabs.length) %
                    tabs.length;
            tabs[next].focus();
          }}
        >
          <div
            className={cn(
              "relative -mb-px flex min-w-0 flex-1 items-center border-b-2",
              view === "issues" ? "border-primary" : "border-transparent",
            )}
          >
            <button
              id={`${panelId}-issues-tab`}
              type="button"
              role="tab"
              aria-selected={view === "issues"}
              aria-controls={`${panelId}-issues`}
              tabIndex={view === "issues" ? 0 : -1}
              onClick={() => setView("issues")}
              className={cn(
                "flex min-w-0 flex-1 items-center gap-2 rounded-t-md px-3 py-2.5 text-sm focus-visible:outline-hidden focus-inset hover:bg-muted/40 transition-colors",
                view === "issues"
                  ? "font-medium text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <span className="truncate">
                {current?.name ?? t("all_issues")}
              </span>
              <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
                {current?.issues.length ?? issues.length}
              </span>
            </button>
            <button
              type="button"
              aria-label={t("choose_publication")}
              title={t("choose_publication")}
              aria-haspopup="menu"
              aria-expanded={publicationPosition !== null}
              ref={publicationTriggerRef}
              onClick={(event) => {
                const position = anchorPosition(event.currentTarget);
                setPublicationPosition((current) =>
                  current ? null : position,
                );
              }}
              className="me-1 grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-inset"
            >
              <ChevronDown className="size-4" />
            </button>
          </div>
          <button
            id={`${panelId}-subscriptions-tab`}
            type="button"
            role="tab"
            aria-selected={view === "subscriptions"}
            aria-controls={`${panelId}-subscriptions`}
            tabIndex={view === "subscriptions" ? 0 : -1}
            onClick={showSubscriptions}
            className={cn(
              "relative -mb-px flex shrink-0 items-center gap-2 rounded-t-md border-b-2 px-3 py-2.5 text-sm focus-visible:outline-hidden focus-inset transition-colors",
              view === "subscriptions"
                ? "border-primary font-medium text-foreground"
                : "border-transparent text-muted-foreground hover:bg-muted/40 hover:text-foreground",
            )}
          >
            {t("publications")}
            <span className="text-xs font-normal tabular-nums text-muted-foreground">
              {groups.length}
            </span>
          </button>
        </div>
        {publicationPosition !== null && (
          <ContextMenu
            ref={publicationMenuRef}
            isOpen
            position={publicationPosition}
            onClose={closePublicationMenu}
            label={t("choose_publication")}
          >
            <ContextMenuItem
              label={t("all_issues")}
              icon={publication === "all" ? Check : BookOpen}
              badge={String(issues.length)}
              onClick={() => choosePublication("all")}
            />
            <ContextMenuSeparator />
            {groups.map((group) => (
              <ContextMenuItem
                key={group.id}
                label={group.name}
                hint={group.address}
                icon={publication === group.id ? Check : BookOpen}
                badge={group.unread ? String(group.unread) : undefined}
                onClick={() => choosePublication(group.id)}
              />
            ))}
          </ContextMenu>
        )}
        {routingError && (
          <div
            role="alert"
            className="border-b border-border p-4 text-sm bg-muted"
          >
            <p className="font-medium">{t("routing_error")}</p>
            <p className="text-muted-foreground">{routingError}</p>
            <button className="underline mt-2" onClick={() => void setup()}>
              {t("retry")}
            </button>
          </div>
        )}
        {loadError && (
          <div role="alert" className="p-4 text-sm">
            {t("load_error")}{" "}
            <button onClick={() => void refresh()} className="underline">
              {t("retry")}
            </button>
          </div>
        )}
        {view === "subscriptions" ? (
          <div
            id={`${panelId}-subscriptions`}
            role="tabpanel"
            aria-labelledby={`${panelId}-subscriptions-tab`}
            className="min-h-0 flex-1 overflow-y-auto"
            aria-busy={loading}
          >
            <div className="divide-y divide-border">
              {matchingGroups.map((group) => (
                <article
                  key={group.id}
                  className="group flex items-center gap-2 px-3 py-3 hover:bg-muted/40 transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => choosePublication(group.id)}
                    className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-start focus-visible:outline-hidden focus-inset"
                    aria-label={t("read_publication", { name: group.name })}
                  >
                    <Avatar
                      name={group.name}
                      email={group.address}
                      size="md"
                      className="shrink-0"
                    />
                    <span className="block min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-foreground">
                        {group.name}
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                        {group.address}
                      </span>
                      <span className="mt-1 block truncate text-xs text-muted-foreground">
                        {group.unsubscribeRequested
                          ? t("requested")
                          : t("issue_count", { count: group.issues.length })}
                      </span>
                    </span>
                  </button>
                  <ToolbarButton
                    label={t(
                      group.unsubscribeRequested
                        ? "request_again"
                        : "unsubscribe",
                    )}
                    disabled={processing}
                    onClick={() => void prepareUnsubscribe(group)}
                    className="shrink-0 text-muted-foreground"
                  >
                    <UserMinus className="size-4" />
                  </ToolbarButton>
                </article>
              ))}
              {!matchingGroups.length && (
                <p className="p-8 text-sm text-muted-foreground">
                  {t(query ? "no_matches" : "empty")}
                </p>
              )}
            </div>
          </div>
        ) : (
          <div
            id={`${panelId}-issues`}
            role="tabpanel"
            aria-labelledby={`${panelId}-issues-tab`}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <EmailList
              {...listProps}
              emails={shownIssues}
              onEmailSelect={(email) => void openIssue(email)}
              isLoading={loading}
              hasMore={false}
              className="flex-1 min-h-0"
            />
          </div>
        )}
      </div>
      <ConfirmDialog
        isOpen={!!confirm}
        onClose={() => {
          if (!processing) setConfirm(null);
        }}
        onConfirm={() => void unsubscribe()}
        title={t("confirm_title", { name: confirm?.group.name ?? "" })}
        message={t(
          confirm?.method.kind === "website"
            ? "website_hint"
            : "confirm_message",
        )}
        details={
          confirm && (
            <div className="text-xs text-muted-foreground break-all">
              {mailto ? (
                <>
                  <p>{mailto.to[0]}</p>
                  {mailto.subject && <p>{mailto.subject}</p>}
                  {mailto.body && (
                    <p className="whitespace-pre-wrap">{mailto.body}</p>
                  )}
                </>
              ) : (
                new URL(confirm.method.url).hostname
              )}
            </div>
          )
        }
        confirmText={t(
          processing
            ? "sending"
            : confirm?.method.kind === "website"
              ? "open_website"
              : "unsubscribe",
        )}
      />
    </div>
  );
}
