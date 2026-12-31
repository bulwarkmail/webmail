import { test, expect, type BrowserContext, type Page } from "@playwright/test";

/**
 * App lock's sealing code in the production build (playwright.config.ts): the page names the
 * chunks its sealing import loaded, the service worker keeps them for this build, and a start
 * whose network can't deliver them still seals with X-Wing. Without them kept, the same start
 * falls back to P-256 and says so, which shows the blocking works.
 */

const PIN = "kept-code-pin-4821";
const MARKER = '["kept-code check"]';

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: /^sign in$/i }).first().click();
  await page.waitForFunction(() => /#\d+/.test(document.querySelector('[data-tour="email-list"]')?.textContent ?? ""), undefined, { timeout: 60_000 });
}

async function enableAppLock(page: Page) {
  await page.goto("/settings/privacy");
  await page.getByTestId("app-lock-switch").click();
  await page.getByTestId("app-lock-new-pin").fill(PIN);
  await page.getByTestId("app-lock-repeat-pin").fill(PIN);
  await page.getByTestId("app-lock-dialog-save").click();
  await expect(page.getByTestId("app-lock-switch")).toHaveAttribute("aria-checked", "true");
}

/** The kept chunks of every build, by cache name. */
function keptCode(page: Page) {
  return page.evaluate(async () => {
    const out: Record<string, string[]> = {};
    for (const name of await caches.keys()) {
      if (name.startsWith("bulwark-kept-code-")) out[name] = (await (await caches.open(name)).keys()).map((request) => request.url);
    }
    return out;
  });
}

/** Where the start's seal of the marker went, once the scrub has taken it out of storage. */
async function sealedMarker(page: Page) {
  await page.waitForFunction(() => localStorage.getItem("notification-center") === null, undefined, { timeout: 20_000 });
  return seals(page);
}

/** The marker's rows in both stores, and why the vault says a lock fell back to P-256. */
function seals(page: Page) {
  return page.evaluate(async () => {
    const read = (name: string, store: string) => new Promise<Array<{ local?: string }>>((resolve) => {
      const opened = indexedDB.open(name);
      opened.onupgradeneeded = () => opened.result.createObjectStore(store, { keyPath: "id", autoIncrement: true });
      opened.onsuccess = () => {
        const request = opened.result.transaction(store, "readonly").objectStore(store).getAll();
        request.onsuccess = () => {
          opened.result.close();
          resolve(request.result);
        };
      };
    });
    const vault = await new Promise<{ classicalSeal?: { reason: string } } | undefined>((resolve) => {
      const opened = indexedDB.open("bulwark-app-lock");
      opened.onsuccess = () => {
        const request = opened.result.transaction("records", "readonly").objectStore("records").get("vault");
        request.onsuccess = () => {
          opened.result.close();
          resolve(request.result);
        };
      };
    });
    return {
      xwing: (await read("bulwark-app-lock-xwing", "rows")).filter((row) => row.local === "notification-center").length,
      p256: (await read("bulwark-app-lock", "sealed")).filter((row) => row.local === "notification-center").length,
      fallback: vault?.classicalSeal?.reason ?? null,
    };
  });
}

/** A start of the app with the lock on and the marker in plain storage, as after closing the browser unlocked. */
async function startWithMarker(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.addInitScript((marker) => {
    if (!sessionStorage.getItem("marker-set")) {
      sessionStorage.setItem("marker-set", "1");
      localStorage.setItem("notification-center", marker);
    }
  }, MARKER);
  await page.goto("/");
  await expect(page.getByTestId("app-lock-pin")).toBeVisible({ timeout: 30_000 });
  return page;
}

async function unlock(page: Page) {
  await page.getByTestId("app-lock-pin").fill(PIN);
  await page.getByTestId("app-lock-form").evaluate((form: HTMLFormElement) => form.requestSubmit());
  await expect(page.getByTestId("app-lock-pin")).toBeHidden({ timeout: 30_000 });
}

test("a start that can't fetch the sealing code still seals with X-Wing: the worker kept it", async ({ context, page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  await enableAppLock(page);
  // A new document: the worker controls it now, the code loads at its start and is named.
  await page.reload();
  await unlock(page);
  await expect.poll(async () => Object.values(await keptCode(page)).flat().length, { timeout: 30_000 }).toBeGreaterThan(0);
  const kept = await keptCode(page);
  expect(Object.keys(kept)).toHaveLength(1);
  // Switched on before its code had loaded, the lock sealed the reload with P-256. The app says so
  // after the unlock and forgets it then: a page closed before that leaves the reason to the next start.
  await expect.poll(async () => (await seals(page)).fallback, { timeout: 30_000 }).toBeNull();
  const keptUrls = new Set(Object.values(kept).flat());
  console.log(`kept for ${Object.keys(kept)[0]}: ${[...keptUrls].map((url) => new URL(url).pathname).join(", ")}`);
  await page.close();

  // From here on the network never delivers those chunks.
  await context.route((url) => keptUrls.has(url.href), (route) => route.abort("internetdisconnected"));
  const start = await startWithMarker(context);
  expect(await sealedMarker(start)).toEqual({ xwing: 1, p256: 0, fallback: null });
  await unlock(start);
  expect(await start.evaluate(() => localStorage.getItem("notification-center"))).toBe(MARKER);

  // The control: without the kept copies the same start falls back, and says why.
  await start.evaluate(async () => {
    for (const name of await caches.keys()) if (name.startsWith("bulwark-kept-code-")) await caches.delete(name);
  });
  await start.close();
  const bare = await startWithMarker(context);
  expect(await sealedMarker(bare)).toEqual({ xwing: 0, p256: 1, fallback: "code-missing" });
});
