"use client";

import { Activity, use, useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import type { AppLockPhase } from "@/lib/app-lock/controller";
import {
  APP_LOCK_CHANNEL,
  APP_LOCK_KEY,
  APP_LOCK_SIGNAL_EVENT,
  headScriptFoundNoVault,
  readAppLockFile,
  type AppLockMessage,
} from "@/lib/app-lock/state";
import { appLockRequired } from "@/lib/app-lock/policy";
import { isDesktopApp } from "@/lib/desktop/bridge";
import { IS_LITE } from "@/lib/lite";
import { useAccountStore } from "@/stores/account-store";
import { toast } from "@/stores/toast-store";
import { useTranslations } from "next-intl";
import { ErrorState } from "@/components/error/error-fallbacks";

type AppLockController = typeof import("@/lib/app-lock/controller");

const LockScreen = dynamic<{ phase: AppLockPhase }>(
  () => import("./lock-screen").then((m) => m.LockScreen, () => LockLoadFailed),
  { ssr: false },
);

let loadedController: AppLockController | null = null;
let loadingController: Promise<AppLockController> | null = null;
/** Loading failed: the app stays hidden and LockLayer offers a reload, the only retry. */
let controllerFailed = false;
/**
 * The app can't go on without the lock's code any more, whatever the head script found: a lock was
 * turned on since it looked, or the code broke off as it started, and nobody knows how far it got.
 */
let codeRequired = false;
/** What the first render waits for. A failed load must not throw into it: see noLockAfterAll. */
let heldUntilLoaded: Promise<unknown> | null = null;
const pendingSubscriptions = new Map<() => void, (() => void) | undefined>();

function tellWaiting(): void {
  for (const listener of [...pendingSubscriptions.keys()]) listener();
}

/**
 * After a failed load. The head script's look for a vault may still be on its way, and nothing
 * tells when it is in: with no lock to load, the app goes on without its code, as on any start
 * without one. So a lock turned on later loads it anew, and if that fails too, the mail stays
 * hidden until a reload (codeRequired).
 */
function noLockAfterAll(): Promise<void> {
  return new Promise((resolve) => {
    const look = () => {
      if (!canSkipController()) {
        setTimeout(look, 250);
        return;
      }
      loadingController = null;
      heldUntilLoaded = null;
      controllerFailed = false;
      resolve();
      tellWaiting();
      tellServiceWorkerNoLock();
    };
    look();
  });
}

function loadController(): Promise<AppLockController> {
  if (loadedController) return Promise.resolve(loadedController);
  // Also one turned on between the head script's look and this page's start.
  if (readAppLockFile().on || appLockRequired()) codeRequired = true;
  if (!loadingController) {
    loadingController = import("@/lib/app-lock/controller").then(
      (mod) => {
        try {
          mod.bootAppLock();
        } catch (err) {
          codeRequired = true;
          throw err;
        }
        loadedController = mod;
        for (const [listener, existing] of [...pendingSubscriptions]) {
          if (!existing && pendingSubscriptions.has(listener)) {
            pendingSubscriptions.set(listener, mod.subscribeAppLockPhase(listener));
            listener();
          }
        }
        return mod;
      },
    ).catch((err: unknown) => {
      // Also when its start threw.
      controllerFailed = true;
      tellWaiting();
      throw err;
    });
    heldUntilLoaded = loadingController.catch(noLockAfterAll);
  }
  return loadingController;
}

function canSkipController(): boolean {
  return (
    typeof window !== "undefined" &&
    !codeRequired &&
    !readAppLockFile().on &&
    headScriptFoundNoVault() &&
    !appLockRequired() &&
    !isDesktopApp()
  );
}

/**
 * Tells the service worker that no lock is set, in place of the controller, which says it
 * where it runs (startAppLock). A worker that has heard nothing takes the lock for on and
 * shows notifications without sender and subject. Asked again as the word goes out: a lock
 * may be on by then, and from then on only the controller speaks. Stamped before that look,
 * so a word from a tab that turned the lock on meanwhile is the later one.
 */
function tellServiceWorkerNoLock(): void {
  const post = (worker: ServiceWorker | null | undefined) => {
    const at = Date.now();
    if (loadingController || !canSkipController()) return;
    worker?.postMessage({ type: "app-lock", state: "off", at });
  };
  try {
    const workers = navigator.serviceWorker;
    if (!workers) return;
    if (workers.controller) post(workers.controller);
    else void workers.ready.then((registration) => post(registration.active)).catch(() => {});
  } catch {
    // No service worker, no push notifications.
  }
}

type HeldSnapshot = AppLockPhase | "loading" | "held";
const serverPhase = (): AppLockPhase => "open";
const serverHeldSnapshot = (): HeldSnapshot => "open";
const neverChanges = () => () => {};
const onClient = () => true;
const inServerMarkup = () => false;

function getPhaseSnapshot(): AppLockPhase {
  return loadedController ? loadedController.getAppLockPhase() : "open";
}

/** Whether the lock's code is needed and couldn't be loaded. */
function getFailedSnapshot(): boolean {
  return controllerFailed && !canSkipController();
}

function getHeldSnapshot(): HeldSnapshot {
  if (!loadedController) return canSkipController() ? "open" : "loading";
  return loadedController.appLockHold() ? "held" : loadedController.getAppLockPhase();
}

function subscribePhase(listener: () => void): () => void {
  if (loadedController) return loadedController.subscribeAppLockPhase(listener);
  pendingSubscriptions.set(listener, undefined);
  return () => {
    const unsub = pendingSubscriptions.get(listener);
    pendingSubscriptions.delete(listener);
    unsub?.();
  };
}

/**
 * The app below the gate. While the lock holds, the first render suspends, and that keeps
 * the server's markup inert: nothing below hydrates, so no effect runs, no store fills and
 * no plugin frame starts, until someone unlocks in this same document. The server's markup
 * is the empty skeleton, never mail.
 *
 * Once it has hydrated there's no boundary left to suspend into, and suspending would stop
 * the lock screen from showing too. A hold that comes that late takes the app away instead.
 */
function Held({ children }: { children: React.ReactNode }) {
  const heldState = useSyncExternalStore(subscribePhase, getHeldSnapshot, serverHeldSnapshot);
  const hydrated = useSyncExternalStore(neverChanges, onClient, inServerMarkup);
  if (typeof window !== "undefined") {
    if (!loadedController) {
      if (!canSkipController()) {
        void loadController().catch(() => {});
        if (!hydrated && heldUntilLoaded) use(heldUntilLoaded);
        return null;
      }
    } else {
      loadedController.bootAppLock();
      const hold = loadedController.appLockHold();
      if (hold) {
        if (!hydrated) use(hold);
        return null;
      }
    }
  }
  return heldState === "locked-stay" ? null : children;
}

/**
 * Above everything that touches mail, and in every window: main, pop-outs, composers.
 *
 * Activity and not Suspense around the app: both can stay dehydrated while something
 * inside suspends, but React moves a big Suspense boundary out of the shell, even a
 * finished one. The whole app would come as a hidden segment that a script reveals, a
 * frame or up to 300 ms later, and the page has no skeleton until then. For everyone,
 * lock or no lock. An Activity's markup stays where it is
 * (scripts/boot-skeleton-guard checks the bytes).
 *
 * The phase lives in the two components below this one and not here: new props on a
 * dehydrated boundary would make React give up on it and throw the server's markup away.
 */
export function AppLockGate({ children }: { children: React.ReactNode }) {
  if (IS_LITE) return <>{children}</>;

  return (
    <>
      <Activity mode="visible">
        <Held>{children}</Held>
      </Activity>
      <LockLayer />
    </>
  );
}

/** In place of the lock's screen when its code couldn't be loaded, with the mail still hidden. */
function LockLoadFailed() {
  const t = useTranslations("errors");
  const tHint = useTranslations("login.error");
  const tUpdate = useTranslations("app_update");
  return (
    <div data-app-lock-overlay="" className="fixed inset-0 z-[100001] flex bg-background" data-testid="app-lock-load-failed">
      <div aria-hidden="true" data-window-drag-band="" />
      <ErrorState
        title={t("page_error_title")}
        description={tHint("connection_failed")}
        onRetry={() => window.location.reload()}
        retryLabel={tUpdate("reload")}
      />
    </div>
  );
}

/** The lock's life in this tab, and its screen. Hydrates with the page's shell, whatever Held does. */
function LockLayer() {
  const phase = useSyncExternalStore(subscribePhase, getPhaseSnapshot, serverPhase);
  const failed = useSyncExternalStore(subscribePhase, getFailedSnapshot, inServerMarkup);
  const t = useTranslations("appLock");
  const tSealing = useTranslations("appLockSealing");
  const tDocuments = useTranslations("documents");
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    let cancelled = false;
    let stopController: (() => void) | undefined;
    let stopAccounts: (() => void) | undefined;

    const activate = () => {
      void loadController().then((mod) => {
        if (cancelled || stopController) return;
        stopController = mod.startAppLock();
        mod.recheckAppLockSetup();
        stopAccounts = useAccountStore.subscribe(mod.recheckAppLockSetup);
      }, () => {});
    };

    const turnedOn = () => {
      codeRequired = true;
      activate();
    };

    // Also while it still loads for the first render: the head script may have answered since.
    if (loadingController || !canSkipController()) {
      activate();
    }
    tellServiceWorkerNoLock();
    // A new worker that takes over has heard nothing from this tab yet.
    const workers = typeof navigator !== "undefined" ? navigator.serviceWorker : undefined;
    workers?.addEventListener?.("controllerchange", tellServiceWorkerNoLock);

    const onStorage = (e: StorageEvent) => {
      if ((e.key === null || e.key === APP_LOCK_KEY) && readAppLockFile().on) turnedOn();
    };
    const onSignal = (e: Event) => {
      const msg = (e as CustomEvent<AppLockMessage>).detail;
      if (msg?.type === "enabled" || msg?.type === "lock" || readAppLockFile().on) turnedOn();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener(APP_LOCK_SIGNAL_EVENT, onSignal);

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      try {
        channel = new BroadcastChannel(APP_LOCK_CHANNEL);
        channel.onmessage = (e: MessageEvent<AppLockMessage>) => {
          if (e.data?.type === "enabled" || e.data?.type === "lock" || readAppLockFile().on) turnedOn();
        };
      } catch {
        // Storage event still covers cross-tab lock changes.
      }
    }

    const stopWatchAccounts = useAccountStore.subscribe(() => {
      if (appLockRequired() || readAppLockFile().on) turnedOn();
    });

    return () => {
      cancelled = true;
      stopController?.();
      stopAccounts?.();
      stopWatchAccounts();
      workers?.removeEventListener?.("controllerchange", tellServiceWorkerNoLock);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(APP_LOCK_SIGNAL_EVENT, onSignal);
      channel?.close();
    };
  }, []);

  useEffect(() => {
    if (!loadedController) return;
    if (phase === "open" && loadedController.takeDraftsSavedNotice()) toast.info(t("draft_saved_notice"));
    if (phase === "open" && loadedController.takeDocumentUnconfirmedNotice()) toast.warning(tDocuments("locked_unconfirmed"));
    // The lock before this unlock sealed with older encryption: said once, then forgotten.
    if (phase === "open" && loadedController.takeClassicalSealNotice()) {
      toast.info(tSealing("classical_notice"));
      void loadedController.classicalSealNoticeShown();
    }
  }, [phase, t, tSealing, tDocuments]);

  if (mounted && failed) return createPortal(<LockLoadFailed />, document.body);
  if (!mounted || phase === "open" || phase === "checking") return null;
  return createPortal(<LockScreen phase={phase} />, document.body);
}
