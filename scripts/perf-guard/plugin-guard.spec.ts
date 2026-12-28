import { test, expect } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LIST, instrument, openRow } from "./instrument";

/**
 * What installed plugins cost the mail view, counted so runner speed doesn't
 * matter. A second server (playwright.config.ts) loads the fixture plugins in
 * fixtures/plugins through PLUGIN_DEV_DIR:
 *
 *   pg-notice     a reader notice (onReaderNotices), drawn by the host
 *   pg-banner     a reader banner frame of 40 px and a composer frame of 32 px
 *   pg-rows       a sidebar section given as rows
 *   pg-compose    a composer button, drawn by the host
 *   pg-slowfetch  an onEmailsFetched that takes 20 s
 *   pg-throw      a reader banner frame that throws
 *
 * Budgets in plugin-budget.json, exact (PERF_GUARD_UPDATE=1 rewrites them):
 * frames started per message open (once the frames started ahead of need
 * wait in the lot), per message switch, per composer open;
 * size changes of a plugin frame after its first paint; whether the banner's
 * place is kept when the body first paints; commits and renders of an open
 * and of a folder revisit with the plugins on (renders with the same slack as
 * the main guard); hooks about an opened message (onEmailOpen, onReaderNotices)
 * that reach a plugin before the body is drawn (0); the bytes about one open
 * that reach one plugin (hooks, shouldShow, slot props; a quarter of slack).
 * Measured as a returning user: the reader and the composer were used on the
 * page load before, so their frames start ahead of need. Checked as facts: the rows and the composer button are
 * there with the surface around them, the list shows while the slow hook
 * runs, and the throwing banner leaves one quiet line and a working reader.
 */

const UPDATE = process.env.PERF_GUARD_UPDATE === "1";
const RENDER_SLACK = 1.1;
const BANNER = '[data-plugin-iframe-slot="pg-banner:email-banner"]';
const BASE = process.env.PERF_GUARD_PLUGIN_BASE_URL?.replace(/\/+$/, "")
  || (process.env.PERF_GUARD_BASE_URL ? "" : `http://localhost:${Number(process.env.PERF_GUARD_PORT || 3150) + 1}`);

type PluginBudget = Record<string, number>;

test.skip(!BASE, "no server with the fixture plugins (set PERF_GUARD_PLUGIN_BASE_URL)");
test.use({ baseURL: BASE || undefined });

test("installed plugins stay within their frame, size and render budget", async ({ page }, testInfo) => {
  const BUDGET_FILE = join(testInfo.project.testDir, "plugin-budget.json");
  const requests: string[] = [];
  await instrument(page, requests);
  await page.addInitScript(() => {
    if (window.top !== window) {
      // In each plugin frame: what the host posts to it about a message, when
      // it arrives and how large it is.
      if (!location.pathname.startsWith("/plugin-sandbox")) return;
      const got: Array<{ t: number; type: string; hook?: string; bytes: number }> = [];
      (window as unknown as { __pgFrame: typeof got }).__pgFrame = got;
      const size = (json: unknown, value: unknown) => {
        if (typeof json === "string") return json.length;
        try { return JSON.stringify(value ?? null).length; } catch { return 0; }
      };
      window.addEventListener("message", (ev) => {
        const m = ev.data as { type?: string; hookName?: string; argsJson?: string; args?: unknown; contextJson?: string; context?: unknown; propsJson?: string; props?: unknown } | null;
        if (!m || typeof m.type !== "string") return;
        if (m.type === "hook-invoke") got.push({ t: Date.now(), type: m.type, hook: m.hookName, bytes: size(m.argsJson, m.args) });
        else if (m.type === "slot-should-show") got.push({ t: Date.now(), type: m.type, bytes: size(m.contextJson, m.context) });
        else if (m.type === "props-update") got.push({ t: Date.now(), type: m.type, bytes: size(m.propsJson, m.props) });
      }, true);
      return;
    }
    // Slot frames started (not moved), and the size changes of each plugin
    // frame's place after it first had a height.
    const rec = { started: 0, resizes: 0, bannerAtBody: -1, bodyAt: 0 };
    (window as unknown as { __pluginGuard: typeof rec }).__pluginGuard = rec;
    // A background frame exists before its hooks and rows are registered.
    // Count the replies from the six fixtures, not the insertion of their frames.
    const initialized = new WeakSet<MessageEventSource>();
    window.addEventListener("message", (event) => {
      if (event.data?.type === "init-done" && event.source) initialized.add(event.source);
    });
    const ready = () => {
      const frames = document.querySelectorAll<HTMLIFrameElement>('iframe[data-plugin-frame-slot="background"]');
      return frames.length >= 6 && Array.from(frames).every((frame) => frame.contentWindow && initialized.has(frame.contentWindow));
    };
    (window as unknown as { __pluginsReady: typeof ready }).__pluginsReady = ready;
    const seen = new WeakSet<Element>();
    const heights = new WeakMap<Element, number>();
    const watch = (el: Element) => {
      if (seen.has(el)) return;
      seen.add(el);
      if (el.tagName === "IFRAME") {
        const slot = (el as HTMLElement).dataset.pluginFrameSlot;
        if (slot && slot !== "background") rec.started++;
        return;
      }
      new ResizeObserver(() => {
        const h = Math.round(el.getBoundingClientRect().height);
        const before = heights.get(el);
        if (before !== undefined && before > 0 && h !== before && el.isConnected) rec.resizes++;
        if (h > 0 || before === undefined) heights.set(el, h);
      }).observe(el);
    };
    const scan = (node: Node) => {
      if (!(node instanceof Element)) return;
      if (node.matches("iframe[data-plugin-frame], [data-plugin-iframe-slot]")) watch(node);
      node.querySelectorAll("iframe[data-plugin-frame], [data-plugin-iframe-slot]").forEach(watch);
    };
    new MutationObserver((muts) => { for (const m of muts) m.addedNodes.forEach(scan); }).observe(document, { childList: true, subtree: true });
    // The banner's place the moment the body is first drawn.
    const loop = () => {
      const viewer = document.querySelector('[data-tour="email-viewer"]');
      const frame = viewer?.querySelector("iframe:not([data-plugin-frame])") as HTMLIFrameElement | null;
      const text = (viewer?.textContent ?? "") + (frame?.contentDocument?.body?.textContent ?? "");
      if (rec.bannerAtBody < 0 && /Synthetic seed message|Lorem/.test(text)) {
        const banner = document.querySelector('[data-plugin-iframe-slot="pg-banner:email-banner"]');
        rec.bannerAtBody = banner ? Math.round(banner.getBoundingClientRect().height) : 0;
        rec.bodyAt = Date.now();
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });

  const state = () => page.evaluate(() => ({
    ...(window as unknown as { __perfGuard: { commits: number; renders: number } }).__perfGuard,
    ...(window as unknown as { __pluginGuard: { started: number; resizes: number; bannerAtBody: number; bodyAt: number } }).__pluginGuard,
  }));
  // A body can be visible before the frame releases quick reply and before
  // the notice hook answers. Neither commit belongs to the next click.
  const settle = async () => {
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.waitForFunction(() => {
      const w = window as unknown as { __perfGuard: { commits: number }; __quiet?: { commits: number; since: number } };
      const { commits } = w.__perfGuard;
      if (w.__quiet?.commits !== commits) w.__quiet = { commits, since: performance.now() };
      return !document.querySelector("[data-quick-reply-waiting]") && performance.now() - w.__quiet.since >= 700;
    }, null, { timeout: 15_000 });
  };

  const pluginsUp = async () => {
    await page.waitForFunction((sel) => /#\d+/.test(document.querySelector(sel)?.textContent ?? ""), LIST, { timeout: 60_000 });
    await page.waitForFunction(() => (window as unknown as { __pluginsReady: () => boolean }).__pluginsReady(), null, { timeout: 60_000 });
    await expect(page.getByText("Guard rows").first()).toBeVisible({ timeout: 30_000 });
  };
  await page.goto("/");
  await page.getByRole("button", { name: /^sign in$/i }).first().click();
  await pluginsUp();

  // What the plugin frames received since the last call, per frame's plugin.
  const frameMessages = async () => {
    const out: Array<{ plugin: string; t: number; type: string; hook?: string; bytes: number }> = [];
    for (const frame of page.frames()) {
      if (!frame.url().includes("/plugin-sandbox")) continue;
      const plugin = (await (await frame.frameElement().catch(() => null))?.getAttribute("data-plugin-frame").catch(() => null)) ?? "?";
      const got = await frame.evaluate(() => {
        const list = (window as unknown as { __pgFrame?: Array<{ t: number; type: string; hook?: string; bytes: number }> }).__pgFrame ?? [];
        return list.splice(0);
      }).catch(() => []);
      for (const m of got) out.push({ plugin, ...m });
    }
    return out;
  };
  const measure = async (action: () => Promise<void>) => {
    await settle();
    await frameMessages();
    const before = await state();
    await action();
    await settle();
    const after = await state();
    const received = await frameMessages();
    // Hooks about the opened message that reached a plugin before the body was drawn.
    const hooksBeforeBody = received.filter((m) => m.type === "hook-invoke" && (m.hook === "onEmailOpen" || m.hook === "onReaderNotices") && after.bodyAt > 0 && m.t < after.bodyAt).length;
    const bytesByPlugin = new Map<string, number>();
    for (const m of received) bytesByPlugin.set(m.plugin, (bytesByPlugin.get(m.plugin) ?? 0) + m.bytes);
    return {
      commits: after.commits - before.commits, renders: after.renders - before.renders, started: after.started - before.started, resizes: after.resizes - before.resizes,
      hooksBeforeBody, payloadBytes: Math.max(0, ...bytesByPlugin.values()),
    };
  };

  const compose = async () => {
    await page.getByRole("button", { name: /^(new message|compose)$/i }).first().click();
    await expect(page.getByRole("button", { name: "Guard check" }).first()).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('[data-plugin-iframe-slot="pg-banner:composer-below-body"] iframe').first()).toBeVisible({ timeout: 30_000 });
  };
  const closeComposer = async () => {
    await page.keyboard.press("Escape");
    const discard = page.getByRole("button", { name: /^(discard|close)$/i });
    if (await discard.count()) await discard.first().click().catch(() => {});
    await page.waitForFunction(() => !document.querySelector('[data-plugin-iframe-slot="pg-banner:composer-below-body"]'), null, { timeout: 10_000 });
  };

  // A user who used the reader and the composer before: their frames start
  // ahead of need on the next page load (prewarm.ts, slots used lately).
  await openRow(page, 6);
  await expect(page.locator(`${BANNER} iframe`).first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  await compose();
  await page.waitForTimeout(1500);
  await closeComposer();
  await page.reload();
  await pluginsUp();
  // The banner's and the composer line's frames started ahead of need and wait in the lot.
  await page.waitForFunction(() => document.querySelectorAll('[data-plugin-frame-lot] iframe[data-plugin-frame="pg-banner"]').length >= 2, null, { timeout: 60_000 });

  // First open, from an empty reader: the banner's frames start here.
  await page.evaluate(() => { const g = (window as unknown as { __pluginGuard: { bannerAtBody: number; bodyAt: number } }).__pluginGuard; g.bannerAtBody = -1; g.bodyAt = 0; });
  const openWithNotice = async (index: number) => {
    await openRow(page, index);
    await expect(page.getByText("Guard notice").first()).toBeVisible({ timeout: 10_000 });
  };
  const first = await measure(() => openWithNotice(1));
  // Wait for the frames to be drawn before the switches.
  await expect(page.locator(BANNER).first()).toBeVisible();
  await expect(page.locator(`${BANNER} iframe`).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-plugin-slot-failure="pg-throw:email-banner"]').first()).toBeVisible({ timeout: 40_000 });

  // Switches: the frames are kept and get the next message.
  const switches = [];
  for (const i of [2, 3, 4, 5]) {
    await page.evaluate(() => { const g = (window as unknown as { __pluginGuard: { bannerAtBody: number; bodyAt: number } }).__pluginGuard; g.bannerAtBody = -1; g.bodyAt = 0; });
    switches.push({ ...(await measure(() => openWithNotice(i))), bannerAtBody: (await state()).bannerAtBody });
  }

  // The composer: its frame starts on the first open and is kept for the next.
  const composeFirst = await measure(compose);
  await closeComposer();
  const composeAgain = await measure(compose);
  await closeComposer();

  // A folder's first visit with a 20 s onEmailsFetched: the rows show anyway.
  const inboxFirst = await page.locator(`${LIST} [data-index="0"]`).first().innerText();
  const visit = Date.now();
  await page.getByRole("button", { name: "Sent", exact: false }).first().click();
  await page.waitForFunction(({ sel, before }) => {
    const first = document.querySelector(`${sel} [data-index="0"]`) as HTMLElement | null;
    return !document.querySelector(`${sel} .animate-spin`) && !!first && first.innerText !== before && /#\d+/.test(first.innerText);
  }, { sel: LIST, before: inboxFirst }, { timeout: 30_000 });
  const listHeldMs = Date.now() - visit;
  const revisit = await measure(async () => {
    await page.getByRole("button", { name: "Inbox", exact: false }).first().click();
    await page.waitForFunction((sel) => !document.querySelector(`${sel} .animate-spin`) && /#\d+/.test(document.querySelector(sel)?.textContent ?? ""), LIST);
  });

  const worst = (key: "started" | "resizes" | "commits" | "renders", runs: Array<Record<string, number>>) => Math.max(...runs.map((r) => r[key]));
  // Bytes vary with the message; a budget a quarter over what was measured.
  const BYTES_SLACK = 1.25;
  const cost: PluginBudget = {
    "frames started: first open": first.started,
    "frames started: switch": worst("started", switches),
    "frames started: first composer": composeFirst.started,
    "frames started: composer again": composeAgain.started,
    "size changes after first paint": first.resizes + worst("resizes", switches),
    "banner place missing at body paint": switches.filter((s) => s.bannerAtBody !== 40).length,
    "open: commits": worst("commits", switches),
    "open: renders": worst("renders", switches),
    "folder revisit: commits": revisit.commits,
    "folder revisit: renders": revisit.renders,
    // The open message's hooks reach the plugins after its body is drawn.
    "hooks about the message before its body is drawn": first.hooksBeforeBody + switches.reduce((sum, s) => sum + s.hooksBeforeBody, 0),
    // One plugin's share of an open: the message for its hooks, shouldShow and slot props.
    "message bytes to one plugin per open": Math.max(first.payloadBytes, ...switches.map((s) => s.payloadBytes)),
  };
  console.log(`plugins: ${JSON.stringify(cost)}; first open ${JSON.stringify(first)}; list shown ${listHeldMs} ms into a 20 s hook`);

  // Facts, not budgets.
  // The hook bus gives up after 5 s: a list that waits for the hook shows after that.
  expect(listHeldMs, "a 20 s onEmailsFetched held the list").toBeLessThan(3_000);
  await expect(page.locator('[data-plugin-slot-failure="pg-throw:email-banner"]')).toHaveCount(0);
  await openRow(page, 1);
  await expect(page.locator('[data-plugin-slot-failure="pg-throw:email-banner"]').first()).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('[data-plugin-slot-failure]')).toHaveCount(1);

  if (UPDATE) {
    writeFileSync(BUDGET_FILE, JSON.stringify(cost, null, 2) + "\n");
    return;
  }
  const budget = JSON.parse(readFileSync(BUDGET_FILE, "utf8")) as PluginBudget;
  for (const [key, value] of Object.entries(cost)) {
    expect(budget[key], `no budget for "${key}"; run with PERF_GUARD_UPDATE=1`).toBeDefined();
    const allowed = key.endsWith("renders") ? Math.ceil(budget[key] * RENDER_SLACK)
      : key.startsWith("message bytes") ? Math.ceil(budget[key] * BYTES_SLACK) : budget[key];
    expect(value, key).toBeLessThanOrEqual(allowed);
  }
});
