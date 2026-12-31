import { act, useEffect, type ReactNode } from "react";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToPipeableStream } from "react-dom/server";
import { hydrateRoot, createRoot, type Root } from "react-dom/client";

/**
 * The gate against real React: the server's stream, then hydration. The controller is
 * a stand-in, since what's tested here is what the gate does with a hold and a phase
 * (lib/app-lock/__tests__/controller.test.ts tests the decisions themselves).
 */
const lock = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    phase: "open" as string,
    hold: null as { promise: Promise<void>; release: () => void } | null,
    setPhase(next: string) {
      state.phase = next;
      for (const listener of [...listeners]) listener();
    },
    takeHold() {
      let release = () => {};
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      state.hold = { promise, release };
    },
    open() {
      const held = state.hold;
      state.hold = null;
      state.setPhase("open");
      held?.release();
    },
    listeners,
    /** The controller's "a lock fell back to older encryption" notice, due once. */
    classicalNotice: false,
    noticeShown: 0,
    toasts: [] as string[],
    onBoot: null as (() => void) | null,
    started: 0,
  };
  return state;
});

vi.mock("@/stores/toast-store", () => ({
  toast: {
    info: (message: string) => {
      lock.toasts.push(message);
    },
  },
}));

const controllerStub = vi.hoisted(() => () => ({
  appLockHold: () => lock.hold?.promise ?? null,
  bootAppLock: () => {
    const run = lock.onBoot;
    lock.onBoot = null;
    run?.();
  },
  getAppLockPhase: () => lock.phase,
  recheckAppLockSetup: () => {},
  startAppLock: () => {
    lock.started += 1;
    return () => {};
  },
  subscribeAppLockPhase: (listener: () => void) => {
    lock.listeners.add(listener);
    return () => lock.listeners.delete(listener);
  },
  takeDraftsSavedNotice: () => false,
  takeDocumentUnconfirmedNotice: () => false,
  takeClassicalSealNotice: () => {
    const due = lock.classicalNotice;
    lock.classicalNotice = false;
    return due;
  },
  classicalSealNoticeShown: async () => {
    lock.noticeShown += 1;
  },
}));
vi.mock("@/lib/app-lock/controller", controllerStub);
vi.mock("../lock-screen", () => ({
  LockScreen: ({ phase }: { phase: string }) => <div data-testid="lock-screen">{phase}</div>,
}));

import { AppLockGate } from "../app-lock-gate";
import { APP_LOCK_KEY, APP_LOCK_SIGNAL_EVENT } from "@/lib/app-lock/state";

/** Well over the size at which React moves a Suspense boundary out of the shell. */
const ROWS = Array.from({ length: 600 }, (_, i) => `row ${i} of a page skeleton, as long as a real one`);

let effects = 0;

function App() {
  useEffect(() => {
    effects += 1;
  }, []);
  return <main data-testid="app">{ROWS.map((row) => <p key={row}>{row}</p>)}</main>;
}

const page = (app: ReactNode = <App />) => <AppLockGate>{app}</AppLockGate>;

/** What the server sends, first byte to last, as the page's real stream does. */
async function stream(tree: ReactNode): Promise<string> {
  vi.stubGlobal("window", undefined);
  try {
    return await new Promise<string>((resolve, reject) => {
      let html = "";
      const out = new PassThrough();
      out.on("data", (chunk) => { html += chunk; });
      out.on("end", () => resolve(html));
      const { pipe } = renderToPipeableStream(tree, {
        onShellReady: () => pipe(out),
        onError: reject,
      });
    });
  } finally {
    vi.unstubAllGlobals();
  }
}

/** The markup to hydrate: the gate alone, since a test can't hydrate a whole document. */
const serverHtml = () => stream(page());

/**
 * A whole page, <html> and all, as the root layout renders it. It has to be: React only
 * moves a boundary out of a shell that has a document around it.
 */
const serverDocument = () => stream(<html><head /><body>{page()}</body></html>);

let root: Root | null = null;
let recoverable: unknown[] = [];

/** Hydrates the server's markup and lets everything that can finish, finish. */
async function hydrate(html: string): Promise<HTMLElement> {
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.appendChild(container);
  await act(async () => {
    root = hydrateRoot(container, page(), { onRecoverableError: (e) => { recoverable.push(e); } });
  });
  return container;
}

const lockScreen = () => document.querySelector('[data-testid="lock-screen"]');

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  lock.phase = "open";
  lock.hold = null;
  lock.listeners.clear();
  lock.classicalNotice = false;
  lock.noticeShown = 0;
  lock.toasts = [];
  lock.onBoot = null;
  lock.started = 0;
  effects = 0;
  recoverable = [];
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("what the server sends", () => {
  it("has the app in the shell, not in a hidden segment a script reveals later", async () => {
    const html = await serverDocument();
    expect(html).toContain("row 0 of a page skeleton");
    expect(html).not.toContain('<template id="B:');
    expect(html).not.toMatch(/<div hidden id="S:/);
    expect(html).not.toContain("$RC");
  });

  it("the page is on screen as soon as its bytes are, before any script ran", async () => {
    const parsed = new DOMParser().parseFromString(await serverDocument(), "text/html");
    const app = parsed.querySelector('[data-testid="app"]');
    expect(app).not.toBeNull();
    expect(app?.closest("[hidden]")).toBeNull();
  });
});

describe("with no lock", () => {
  it("hydrates the server's markup where it is, with no mismatch and the effects run", async () => {
    const html = await serverHtml();
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);
    const fromServer = container.querySelector('[data-testid="app"]');
    await act(async () => {
      root = hydrateRoot(container, page(), { onRecoverableError: (e) => { recoverable.push(e); } });
    });
    expect(recoverable).toEqual([]);
    expect(container.querySelector('[data-testid="app"]')).toBe(fromServer);
    expect(effects).toBe(1);
    expect(lockScreen()).toBeNull();
  });
});

describe("while the lock holds", () => {
  it("nothing below hydrates: no effect runs, and the server's markup stays", async () => {
    const html = await serverHtml();
    lock.phase = "locked";
    lock.takeHold();
    const container = await hydrate(html);
    expect(effects).toBe(0);
    expect(container.querySelector('[data-testid="app"]')).not.toBeNull();
    expect(lockScreen()?.textContent).toBe("locked");
    expect(recoverable).toEqual([]);
  });

  it("an unlock hydrates that same markup in this document", async () => {
    const html = await serverHtml();
    lock.phase = "locked";
    lock.takeHold();
    const container = await hydrate(html);
    const fromServer = container.querySelector('[data-testid="app"]');
    await act(async () => lock.open());
    expect(effects).toBe(1);
    expect(container.querySelector('[data-testid="app"]')).toBe(fromServer);
    expect(lockScreen()).toBeNull();
    expect(recoverable).toEqual([]);
  });

  it("an unlock after a lock that fell back to older encryption says so once, and only then is it forgotten", async () => {
    const html = await serverHtml();
    lock.phase = "locked";
    lock.takeHold();
    await hydrate(html);
    lock.classicalNotice = true;
    expect(lock.noticeShown).toBe(0);
    await act(async () => lock.open());
    expect(lock.toasts).toEqual(["classical_notice"]);
    expect(lock.noticeShown).toBe(1);
    await act(async () => lock.setPhase("locked"));
    await act(async () => lock.setPhase("open"));
    expect(lock.toasts).toEqual(["classical_notice"]);
  });

  it("a phase change shows on the lock screen and leaves the held app alone", async () => {
    const html = await serverHtml();
    lock.phase = "checking";
    lock.takeHold();
    const container = await hydrate(html);
    const fromServer = container.querySelector('[data-testid="app"]');
    expect(lockScreen()).toBeNull();
    await act(async () => lock.setPhase("locked"));
    expect(lockScreen()?.textContent).toBe("locked");
    expect(effects).toBe(0);
    expect(container.querySelector('[data-testid="app"]')).toBe(fromServer);
    await act(async () => lock.setPhase("locked-stay"));
    expect(lockScreen()?.textContent).toBe("locked-stay");
    expect(effects).toBe(0);
  });
});

describe("once it has hydrated", () => {
  it("a late hold takes the app away and the lock screen still comes up, and an unlock brings it back", async () => {
    const container = await hydrate(await serverHtml());
    expect(effects).toBe(1);
    await act(async () => {
      lock.takeHold();
      lock.setPhase("locked");
    });
    expect(lockScreen()?.textContent).toBe("locked");
    expect(container.querySelector('[data-testid="app"]')).toBeNull();
    await act(async () => lock.open());
    expect(lockScreen()).toBeNull();
    expect(container.querySelector('[data-testid="app"]')).not.toBeNull();
  });

  it("a page that couldn't reload has the app gone from the screen", async () => {
    const container = await hydrate(await serverHtml());
    await act(async () => lock.setPhase("locked-stay"));
    expect(container.querySelector('[data-testid="app"]')).toBeNull();
    expect(lockScreen()?.textContent).toBe("locked-stay");
  });
});

/**
 * What the service worker hears (public/sw.js shows push notifications by it). With no lock
 * the controller, which tells it otherwise, never runs.
 */
describe("what the service worker is told about the lock", () => {
  const NO_VAULT = "__bulwarkNoAppLockVault";
  const page = window as unknown as Record<string, unknown>;
  let told: unknown[] = [];
  let workers: EventTarget & { controller: unknown; ready?: Promise<unknown> };
  const worker = { postMessage: (message: { type: string; state: string; at: number }) => told.push([message.type, message.state, typeof message.at]) };
  const off = ["app-lock", "off", "number"];

  beforeEach(() => {
    told = [];
    page[NO_VAULT] = true;
    workers = Object.assign(new EventTarget(), { controller: worker });
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: workers });
  });
  afterEach(() => {
    delete page[NO_VAULT];
    delete (navigator as { serviceWorker?: unknown }).serviceWorker;
    localStorage.clear();
    vi.doUnmock("@/lib/app-lock/policy");
  });

  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  async function open(): Promise<void> {
    vi.resetModules();
    const { AppLockGate: FreshAppLockGate } = await import("../app-lock-gate");
    const container = document.createElement("div");
    document.body.appendChild(container);
    await act(async () => {
      root = createRoot(container);
      root.render(<FreshAppLockGate><App /></FreshAppLockGate>);
    });
    await settle();
  }
  const newWorker = () => act(async () => { workers.dispatchEvent(new Event("controllerchange")); });
  const turnOn = () => localStorage.setItem("bulwark-app-lock", JSON.stringify({ on: true, locked: false }));

  it("is off when none is set, without loading the lock's code, and says so to a new worker too", async () => {
    await open();
    expect(told).toEqual([off]);
    await newWorker();
    expect(told).toEqual([off, off]);
    expect(lock.started).toBe(0);
    await act(async () => root?.unmount());
    root = null;
    await newWorker();
    expect(told).toHaveLength(2);
  });

  it("is off for a worker that only gets ready later, unless a lock was turned on by then", async () => {
    for (const on of [false, true]) {
      told = [];
      let ready: () => void = () => {};
      workers = Object.assign(new EventTarget(), { controller: null, ready: new Promise((resolve) => { ready = () => resolve({ active: worker }); }) });
      Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: workers });
      await open();
      expect(told).toEqual([]);
      if (on) turnOn();
      ready();
      await settle();
      expect(told).toEqual(on ? [] : [off]);
      await act(async () => root?.unmount());
      root = null;
    }
  });

  it("carries the time from before the look at the lock, so a lock turned on meanwhile is the later word", async () => {
    await open();
    let clock = 1_000;
    const read = Storage.prototype.getItem;
    const now = vi.spyOn(Date, "now").mockImplementation(() => clock);
    const look = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key: string) {
      if (key === "bulwark-app-lock") clock += 1;
      return read.call(this, key);
    });
    const post = vi.spyOn(worker, "postMessage");
    try {
      workers.dispatchEvent(new Event("controllerchange"));
      expect(clock).toBeGreaterThan(1_000);
      expect(post).toHaveBeenCalledExactlyOnceWith({ type: "app-lock", state: "off", at: 1_000 });
    } finally {
      for (const spy of [now, look, post]) spy.mockRestore();
    }
  });

  it("is left to the lock's code with a lock on", async () => {
    turnOn();
    await open();
    await newWorker();
    expect(told).toEqual([]);
    expect(lock.started).toBe(1);
  });

  it("is left to the lock's code with a lock required", async () => {
    vi.doMock("@/lib/app-lock/policy", () => ({ appLockRequired: () => true }));
    await open();
    await newWorker();
    expect(told).toEqual([]);
    expect(lock.started).toBe(1);
  });

  it("is left to the lock's code once another tab turned the lock on, also after it is off again", async () => {
    await open();
    told = [];
    turnOn();
    await newWorker();
    expect(told).toEqual([]);
    await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: "bulwark-app-lock" })); });
    await settle();
    expect(lock.started).toBe(1);
    localStorage.clear();
    await newWorker();
    expect(told).toEqual([]);
  });

  it("is said by the lock's code when that was loaded before the head script knew", async () => {
    delete page[NO_VAULT];
    vi.resetModules();
    const { AppLockGate: FreshAppLockGate } = await import("../app-lock-gate");
    function HeadScriptAnswers() {
      page[NO_VAULT] = true;
      return null;
    }
    await act(async () => {
      root = createRoot(document.body.appendChild(document.createElement("div")));
      root.render(<><FreshAppLockGate><App /></FreshAppLockGate><HeadScriptAnswers /></>);
    });
    await settle();
    expect(lock.started).toBe(1);
    expect(told).toEqual([]);
  });
});

describe("a first load where the lock's code fails", () => {
  const NO_VAULT = "__bulwarkNoAppLockVault";
  const page = window as unknown as Record<string, unknown>;
  const failed = () => document.querySelector('[data-testid="app-lock-load-failed"] button');
  const later = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
  afterEach(() => {
    delete page[NO_VAULT];
    delete (navigator as { serviceWorker?: unknown }).serviceWorker;
    localStorage.clear();
    vi.doMock("@/lib/app-lock/controller", controllerStub);
  });
  /** The server's markup, hydrated by a gate that has loaded nothing yet. */
  async function openFresh() {
    vi.resetModules();
    const { AppLockGate: FreshAppLockGate } = await import("../app-lock-gate");
    const tree = <FreshAppLockGate><App /></FreshAppLockGate>;
    const container = document.createElement("div");
    container.innerHTML = await stream(tree);
    document.body.appendChild(container);
    await act(async () => { root = hydrateRoot(container, tree); });
    await vi.waitFor(() => act(async () => expect(failed()?.textContent).toBe("reload")));
  }

  const load = (works: boolean) => vi.doMock("@/lib/app-lock/controller", works ? controllerStub : () => { throw new Error("Failed to fetch dynamically imported module"); });
  const shown = () => { const app = document.querySelector('[data-testid="app"]'); return !!app && !app.closest('[style*="display: none"]'); };

  it("offers a reload, and the app starts all the same once it's known there is no lock", async () => {
    load(false);
    await openFresh();
    expect(effects).toBe(0);
    page[NO_VAULT] = true;
    await later(400);
    expect(effects).toBe(1);
    expect(failed()).toBeNull();
  });

  it("keeps the reload when the code broke off as it started: nobody knows how far it got", async () => {
    lock.onBoot = () => { throw new Error("start"); };
    await openFresh();
    page[NO_VAULT] = true;
    await later(400);
    expect(failed()?.textContent).toBe("reload");
    expect(effects).toBe(0);
  });

  const ways: [string, () => void][] = [
    ["a signal", () => window.dispatchEvent(new CustomEvent(APP_LOCK_SIGNAL_EVENT, { detail: { type: "enabled" } }))],
    ["the storage event", () => window.dispatchEvent(new StorageEvent("storage", { key: APP_LOCK_KEY }))],
  ];
  /** The app started without the code, then a lock is turned on. */
  async function turnedOnLater(tell: () => void, works: boolean): Promise<void> {
    load(false);
    await openFresh();
    page[NO_VAULT] = true;
    await later(400);
    expect(shown()).toBe(true);
    load(works);
    if (works) {
      lock.phase = "locked";
      lock.takeHold();
    }
    localStorage.setItem(APP_LOCK_KEY, JSON.stringify({ on: true, locked: true }));
    await act(async () => tell());
    await later(400);
  }

  it.each(ways)("a lock turned on after that hides the mail when the code fails again, heard by %s", async (_way, tell) => {
    await turnedOnLater(tell, false);
    expect(failed()?.textContent).toBe("reload");
    expect(shown()).toBe(false);
    // Clearing the storage doesn't open the app, and what the head script found is out of date.
    localStorage.clear();
    await later(400);
    expect(failed()?.textContent).toBe("reload");
    expect(shown()).toBe(false);
  });

  it.each(ways)("a lock turned on after that shows its screen when the code loads now, heard by %s", async (_way, tell) => {
    await turnedOnLater(tell, true);
    expect(lockScreen()?.textContent).toBe("locked");
    expect(failed()).toBeNull();
    expect(shown()).toBe(false);
  });

  it("a lock turned on before the page has started keeps it covered, also once the storage is cleared", async () => {
    load(false);
    page[NO_VAULT] = true;
    localStorage.setItem(APP_LOCK_KEY, JSON.stringify({ on: true, locked: true }));
    await openFresh();
    localStorage.clear();
    await later(400);
    expect(failed()?.textContent).toBe("reload");
    expect(effects).toBe(0);
  });

  it("a signal hides the mail also where this tab can't read the lock's file", async () => {
    load(false);
    await openFresh();
    page[NO_VAULT] = true;
    await later(400);
    await act(async () => ways[0][1]());
    await later(400);
    expect(failed()?.textContent).toBe("reload");
    expect(shown()).toBe(false);
  });

  it("tells the service worker that there is no lock once that is known", async () => {
    const told: string[] = [];
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: Object.assign(new EventTarget(), { controller: { postMessage: (message: { state: string }) => told.push(message.state) } }) });
    load(false);
    await openFresh();
    expect(told).toEqual([]);
    page[NO_VAULT] = true;
    await later(400);
    expect(told).toEqual(["off"]);
  });
});

describe("client-side navigation into the gate (soft nav from /admin)", () => {
  afterEach(() => {
    vi.doUnmock("@/lib/desktop/bridge");
  });

  async function mountFreshGate(): Promise<HTMLElement> {
    vi.resetModules();
    vi.doMock("@/lib/desktop/bridge", () => ({ isDesktopApp: () => true }));
    const { AppLockGate: FreshAppLockGate } = await import("../app-lock-gate");
    const container = document.createElement("div");
    document.body.appendChild(container);
    await act(async () => {
      root = createRoot(container);
      root.render(<FreshAppLockGate><App /></FreshAppLockGate>);
    });
    // Allow dynamic import of controller to settle and re-render subscribers.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    return container;
  }

  it("renders the app when controller resolves open with no hold", async () => {
    const container = await mountFreshGate();
    expect(container.querySelector('[data-testid="app"]')).not.toBeNull();
    expect(lockScreen()).toBeNull();
    expect(effects).toBe(1);
  });

  it("holds while checking and renders the app once unlocked", async () => {
    lock.onBoot = () => {
      lock.phase = "checking";
      lock.takeHold();
    };
    const container = await mountFreshGate();
    expect(container.querySelector('[data-testid="app"]')).toBeNull();
    expect(lockScreen()).toBeNull();
    await act(async () => lock.open());
    expect(container.querySelector('[data-testid="app"]')).not.toBeNull();
    expect(lockScreen()).toBeNull();
    expect(effects).toBe(1);
  });

  it("shows the lock screen when locked and renders the app after unlocking", async () => {
    lock.onBoot = () => {
      lock.phase = "locked";
      lock.takeHold();
    };
    const container = await mountFreshGate();
    expect(container.querySelector('[data-testid="app"]')).toBeNull();
    expect(lockScreen()?.textContent).toBe("locked");
    await act(async () => lock.open());
    expect(lockScreen()).toBeNull();
    expect(container.querySelector('[data-testid="app"]')).not.toBeNull();
    expect(effects).toBe(1);
  });

  it("offers a reload, with the app still hidden, when the lock's code can't be loaded", async () => {
    vi.doMock("@/lib/app-lock/controller", () => { throw new Error("Failed to fetch dynamically imported module"); });
    try {
      const container = await mountFreshGate();
      await vi.waitFor(() => act(async () => {
        expect(document.querySelector('[data-testid="app-lock-load-failed"] button')?.textContent).toBe("reload");
      }));
      expect(container.querySelector('[data-testid="app"]')).toBeNull();
      expect(effects).toBe(0);
    } finally {
      vi.doMock("@/lib/app-lock/controller", controllerStub);
    }
  });
});
