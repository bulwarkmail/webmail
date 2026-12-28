import type { Page } from "@playwright/test";

/**
 * Counts React commits and component renders in the page (a stand-in for the
 * DevTools hook), and records every JMAP request's methods in `requests`.
 * Also turns off marking read, so an open costs no Email/set.
 */
export async function instrument(page: Page, requests: string[]) {
  await page.addInitScript(() => {
    // Never mark read: an Email/set per open is not the cost being measured.
    // Version 7 is the oldest stored copy the app still converts (1.10.0);
    // an older one starts over from the defaults and would lose this.
    try {
      const raw = localStorage.getItem("settings-storage");
      const parsed = raw ? JSON.parse(raw) : { state: {}, version: 7 };
      parsed.state = { ...(parsed.state ?? {}), markAsReadDelay: -1 };
      localStorage.setItem("settings-storage", JSON.stringify(parsed));
    } catch { /* checked after login */ }
    const stats = { commits: 0, renders: 0 };
    (window as unknown as { __perfGuard: typeof stats }).__perfGuard = stats;
    // Function, class, forwardRef, memo and simple-memo components.
    const COUNTED = new Set([0, 1, 11, 14, 15]);
    type Fiber = { tag: number; flags: number; alternate: Fiber | null; child: Fiber | null; sibling: Fiber | null };
    const walk = (fiber: Fiber | null) => {
      for (let f = fiber; f; f = f.sibling) {
        const prev = f.alternate;
        // PerformedWork (1): the component's render function ran this commit.
        if (COUNTED.has(f.tag) && (prev === null || (f.flags & 1) === 1)) stats.renders++;
        // A subtree whose child list was not rebuilt bailed out entirely.
        if (f.child && (prev === null || f.child !== prev.child)) walk(f.child);
      }
    };
    const renderers = new Map<number, unknown>();
    (window as unknown as { __REACT_DEVTOOLS_GLOBAL_HOOK__: unknown }).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      renderers,
      isDisabled: false,
      inject(renderer: unknown) { const id = renderers.size + 1; renderers.set(id, renderer); return id; },
      onCommitFiberRoot(_id: number, root: { current: Fiber }) { stats.commits++; try { walk(root.current.child); } catch { /* keep counting */ } },
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
      onScheduleFiberRoot() {},
      checkDCE() {},
    };
  });
  page.on("request", (req) => {
    if (req.method() !== "POST" || !req.url().includes("/api/dev-jmap")) return;
    try {
      const calls = (JSON.parse(req.postData() || "{}").methodCalls || []) as [string][];
      if (calls.length) requests.push(calls.map((c) => c[0]).join("+"));
    } catch { /* not a JMAP call */ }
  });
}

export const LIST = '[data-tour="email-list"]';

/** Opens the message at `index` in the list and waits for its body in the reader. */
export async function openRow(page: Page, index: number) {
  const row = page.locator(`${LIST} [data-index="${index}"]`).first();
  const id = (await row.innerText()).match(/#\d+/)?.[0];
  await row.click();
  await page.waitForFunction((id) => {
    const v = document.querySelector('[data-tour="email-viewer"]');
    const frame = v?.querySelector("iframe:not([data-plugin-frame])") as HTMLIFrameElement | null;
    const text = (v?.textContent ?? "") + (frame?.contentDocument?.body?.textContent ?? "");
    return !!id && text.includes(id) && /Synthetic seed message|Lorem/.test(text);
  }, id, { timeout: 20_000 });
}
