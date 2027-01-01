"use client";

import { createContext, useContext, useId, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { useNoThirdPartyTraffic } from "@/hooks/use-third-party-mode";
import { usePushAccount } from "@/hooks/use-push-account";
import { Bell, X } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Spinner } from "@/components/ui/spinner";
import { useAuthStore } from "@/stores/auth-store";
import { loginIdOfClient, pushFilterFor } from "@/stores/login-notification-filters";
import { useSettingsStore } from "@/stores/settings-store";
import { enableWebPush, isWebPushSupported, hasStoredPushSubscription, isLegacyPushDismissed, PUSH_REGISTRATION_CHANGE } from "@/lib/web-push";
import { webPushErrorKey } from "@/lib/web-push-errors";
import { productName } from "@/lib/product-name";
import { useConfig } from "@/hooks/use-config";
import { useDevicePolicy } from "@/hooks/use-device-policy";
import { isPWAInstallPromptVisible } from "@/components/pwa-install-prompt";
import { hasStoredFlag, storeFlag } from "@/lib/stored-record";

function dismissedKey(loginId: string): string {
  return `bulwark.push.onboarding.dismissed.v2.${loginId}`;
}

function isExcludedPath(pathname: string): boolean {
  return /(^|\/)settings(?:\/|$)/.test(pathname)
    || /(^|\/)setup(?:\/|$)/.test(pathname)
    || /(^|\/)login(?:\/|$)/.test(pathname);
}

// A dismissal lasts across routes. Only a known account can be dismissed.
interface PromptSession {
  excluded: boolean;
  hidden: ReadonlySet<string>;
  hide: (id: string) => void;
}

const PromptContext = createContext<PromptSession | null>(null);

export function PushPromptProvider({ children }: { children: ReactNode }) {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  // Folder and message links change the path without changing whether the
  // page can offer notifications. Only pass that distinction to the slot.
  const excluded = isExcludedPath(usePathname() ?? "");
  const session = useMemo<PromptSession>(() => ({
    excluded,
    hidden,
    hide(id) {
      setHidden((old) => old.has(id) ? old : new Set(old).add(id));
    },
  }), [excluded, hidden]);
  return <PromptContext.Provider value={session}>{children}</PromptContext.Provider>;
}

export function PushPromptSlot() {
  const session = useContext(PromptContext);
  const login = useAuthStore((state) => state.activeAccountId);
  if (!session) return null;
  return <PagePrompt key={login} session={session} />;
}

function watchBrowser(check: () => void) {
  const controller = new AbortController();
  const { signal } = controller;
  window.addEventListener(PUSH_REGISTRATION_CHANGE, check, { signal });
  window.addEventListener("storage", check, { signal });
  document.addEventListener("visibilitychange", check, { signal });
  // Some browsers support notifications but not this Permissions query.
  void navigator.permissions?.query({ name: "notifications" }).then((status) => {
    status.addEventListener("change", check, { signal });
    if (!signal.aborted) check();
  }).catch(() => {});
  return () => controller.abort();
}

function PagePrompt({ session }: { session: PromptSession }) {
  // The relay can disappear when the organisation blocks third-party traffic.
  useNoThirdPartyTraffic();
  const account = usePushAccount();
  const { accountId, loginId, isAuthenticated, isDemoMode, policyReady, relayBaseUrl } = account;
  const scopeId = loginId ?? accountId;
  const enabled = useSettingsStore((state) => state.emailNotificationsEnabled);
  const { noNotificationPrompt } = useDevicePolicy();
  const ready = !!accountId && !!scopeId && isAuthenticated && policyReady;
  // A late client or policy must not push the page down. A different login
  // gets its own first frame, even when the Tabs shell stays mounted.
  const [canShow, setCanShow] = useState(() => ready && !isPWAInstallPromptVisible());
  const eligible = ready && canShow && !isDemoMode && enabled && !!relayBaseUrl
    && !noNotificationPrompt && !session.hidden.has(scopeId) && isWebPushSupported();
  const show = useSyncExternalStore(
    eligible ? watchBrowser : skipWatch,
    () => eligible && Notification.permission !== "denied"
      && !hasStoredFlag(dismissedKey(scopeId))
      && !isLegacyPushDismissed(accountId)
      && hasStoredPushSubscription(scopeId, accountId) === false,
    () => false,
  );
  useLayoutEffect(() => {
    // While the login is unresolved, only this mounted page waits.
    if (!ready) setCanShow(false);
    else if (!show && !session.hidden.has(scopeId)) session.hide(scopeId);
  }, [ready, show, session, scopeId]);

  if (!show || !scopeId || session.excluded) return null;
  return <Question key={scopeId} account={account} onDismiss={() => session.hide(scopeId)} />;
}

function skipWatch() { return () => {}; }

function Question({ account, onDismiss }: { account: ReturnType<typeof usePushAccount>; onDismiss: () => void }) {
  const { accountId, loginId, client, username, relayBaseUrl } = account;
  const scopeId = loginId ?? accountId;
  const headingId = useId();
  const tPush = useTranslations("settings.notifications.push");
  const tInstall = useTranslations("pwa_install");
  const appName = productName(useConfig().appName);

  const [isEnabling, setIsEnabling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handleEnable = async () => {
    if (!client) return;
    setIsEnabling(true);
    setError(null);
    try {
      const targetLoginId = loginId ?? loginIdOfClient(client);
      await enableWebPush({
        client,
        loginId: targetLoginId ?? undefined,
        relayBaseUrl,
        accountLabel: username ?? undefined,
        // The login's own, not what is on screen while its settings load.
        ...pushFilterFor(targetLoginId),
      });
      onDismiss();
    } catch (err) {
      if (Notification.permission === "denied") {
        onDismiss();
        return;
      }
      // Readable text for what a user can act on.
      const key = webPushErrorKey(err);
      setError(key ? tPush(key) : err instanceof Error ? err.message : "Failed to enable push");
    } finally {
      setIsEnabling(false);
    }
  };

  const handleDismissForever = () => {
    if (scopeId) storeFlag(dismissedKey(scopeId), true);
    onDismiss();
  };

  return (
    <div role="region" aria-labelledby={headingId} data-push-prompt-slot="" className="shrink-0 max-h-[30dvh] overflow-y-auto border-b border-border bg-background px-3 py-2 sm:px-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Bell className="size-5 shrink-0 text-muted-foreground max-md:hidden" />
        <div className="min-w-0 flex-1">
          <h2 id={headingId} className="text-sm font-medium">{tPush("title", { appName })}</h2>
          <p className="text-xs text-muted-foreground">{tPush("description")}</p>
          {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
        </div>
        <IconButton label={tPush("dismiss_aria")} onClick={onDismiss} disabled={isEnabling} className="md:hidden self-start text-muted-foreground">
          <X />
        </IconButton>
        <div className="flex flex-wrap items-center gap-1 max-md:w-full">
          <Button type="button" size="sm" className="h-auto min-h-9 gap-2 py-1.5" onClick={() => void handleEnable()} disabled={isEnabling}>
            {isEnabling && <Spinner size="sm" className="text-current" />}
            {tPush("enable")}
          </Button>
          <Button type="button" variant="ghost" size="sm" className="h-auto min-h-9 py-1.5 max-md:hidden" onClick={onDismiss} disabled={isEnabling}>
            {tInstall("not_now")}
          </Button>
          <Button type="button" variant="ghost" size="sm" className="h-auto min-h-9 py-1.5 text-muted-foreground max-md:px-1 max-md:text-xs" onClick={handleDismissForever} disabled={isEnabling}>
            {tInstall("dont_remind")}
          </Button>
        </div>
        <IconButton label={tPush("dismiss_aria")} onClick={onDismiss} disabled={isEnabling} className="hidden md:inline-flex self-start text-muted-foreground">
          <X />
        </IconButton>
      </div>
    </div>
  );
}
