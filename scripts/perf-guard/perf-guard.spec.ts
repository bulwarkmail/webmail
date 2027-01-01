import { test, expect } from "@playwright/test";
import { LIST, instrument, openRow } from "./instrument";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { gzipSync } from "node:zlib";

/**
 * Counts what each hot-path action costs: React commits (render passes),
 * component renders, and JMAP requests by method. See playwright.config.ts.
 *
 * Each action runs a few times and the budget is the worst run, so one
 * unlucky interleaving does not decide the result, but a change that adds a
 * render pass or a request to every open does.
 */

type Cost = { commits: number; renders: number; requests: string[] };
type Budget = Record<string, { commits: number; renders: number; requests: number }>;

const UPDATE = process.env.PERF_GUARD_UPDATE === "1";
// Renders vary a little with timing (a response landing before or after a
// deferred write); commits and requests may not grow at all.
const RENDER_SLACK = 1.1;

test("hot paths stay within their render and request budget", async ({ page }, testInfo) => {
  // testDir is this directory (playwright.config.ts); works as CJS and ESM.
  const BUDGET_FILE = join(testInfo.project.testDir, "budget.json");
  const requests: string[] = [];
  await instrument(page, requests);
  await page.goto("/");
  await page.getByRole("button", { name: /^sign in$/i }).first().click();
  await page.waitForFunction((sel) => /#\d+/.test(document.querySelector(sel)?.textContent ?? ""), LIST, { timeout: 60_000 });
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("settings-storage") || "{}")?.state?.markAsReadDelay)).toBe(-1);
  await page.waitForTimeout(2000);

  const settle = () => page.waitForTimeout(700);
  const measure = async (action: () => Promise<void>): Promise<Cost> => {
    await settle();
    requests.length = 0;
    const before = await page.evaluate(() => ({ ...(window as unknown as { __perfGuard: { commits: number; renders: number } }).__perfGuard }));
    await action();
    await settle();
    const after = await page.evaluate(() => ({ ...(window as unknown as { __perfGuard: { commits: number; renders: number } }).__perfGuard }));
    return { commits: after.commits - before.commits, renders: after.renders - before.renders, requests: requests.slice() };
  };

  const search = async (query: string) => {
    const input = page.locator('input[type="search"]').first();
    await input.fill(query);
    await input.press("Enter");
    await page.locator('button[aria-label="Clear search"]').first().waitFor();
    await page.waitForFunction((sel) => !document.querySelector(`${sel} .animate-spin`), LIST);
  };
  const clearSearch = async () => {
    await page.locator('button[aria-label="Clear search"]').first().click();
    await page.waitForFunction((sel) => !document.querySelector('button[aria-label="Clear search"]') && !document.querySelector(`${sel} .animate-spin`), LIST);
  };
  const folder = async (name: string) => {
    await page.getByRole("button", { name, exact: false }).first().click();
    await page.waitForFunction((sel) => !document.querySelector(`${sel} .animate-spin`) && /#\d+/.test(document.querySelector(sel)?.textContent ?? ""), LIST);
  };

  const runs: Record<string, Cost[]> = { open: [], search: [], "folder (first visit)": [], "folder (revisit)": [] };
  for (const i of [1, 2, 3]) runs.open.push(await measure(() => openRow(page, i)));
  for (const q of ["incident", "review"]) {
    runs.search.push(await measure(() => search(q)));
    await clearSearch();
  }
  runs["folder (first visit)"].push(await measure(() => folder("Sent")));
  runs["folder (first visit)"].push(await measure(() => folder("Drafts")));
  runs["folder (revisit)"].push(await measure(() => folder("Inbox")));
  runs["folder (revisit)"].push(await measure(() => folder("Sent")));

  const worst: Budget = {};
  for (const [action, costs] of Object.entries(runs)) {
    worst[action] = {
      commits: Math.max(...costs.map((c) => c.commits)),
      renders: Math.max(...costs.map((c) => c.renders)),
      requests: Math.max(...costs.map((c) => c.requests.length)),
    };
    console.log(`${action}: ${JSON.stringify(worst[action])} requests=${JSON.stringify(costs.map((c) => c.requests))}`);
  }

  if (UPDATE) {
    writeFileSync(BUDGET_FILE, JSON.stringify(worst, null, 2) + "\n");
    return;
  }
  const budget = JSON.parse(readFileSync(BUDGET_FILE, "utf8")) as Budget;
  for (const [action, cost] of Object.entries(worst)) {
    const allowed = budget[action];
    expect(allowed, `no budget for "${action}"; run with PERF_GUARD_UPDATE=1`).toBeTruthy();
    expect(cost.commits, `${action}: render passes (commits)`).toBeLessThanOrEqual(allowed.commits);
    expect(cost.requests, `${action}: JMAP requests`).toBeLessThanOrEqual(allowed.requests);
    expect(cost.renders, `${action}: component renders`).toBeLessThanOrEqual(Math.ceil(allowed.renders * RENDER_SLACK));
  }
});

test("hovering message rows does not force a layout per row (#2742)", async ({ page, context }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /^sign in$/i }).first().click();
  await page.waitForFunction((sel) => /#\d+/.test(document.querySelector(sel)?.textContent ?? ""), LIST, { timeout: 60_000 });
  await page.waitForTimeout(1000);

  // Measure row boxes and park the pointer inside the list's column before the
  // trace starts so neither boundingBox() probes nor crossing the sidebar
  // trigger layout work during the traced hover sweep.
  const boxes: Array<{ x: number; y: number; width: number; height: number }> = [];
  for (let i = 0; i < 6; i++) {
    const box = await page.locator(`${LIST} [data-index="${i}"]`).first().boundingBox();
    expect(box, `row ${i} bounding box`).not.toBeNull();
    boxes.push(box!);
  }
  await page.mouse.move(boxes[0].x + boxes[0].width * 0.4, Math.max(4, boxes[0].y - 12));
  await page.waitForTimeout(200);

  const cdp = await context.newCDPSession(page);
  const events: Array<{ name?: string; ph?: string; args?: { beginData?: { stackTrace?: unknown[] } } }> = [];
  cdp.on("Tracing.dataCollected", (params: { value?: typeof events }) => {
    if (Array.isArray(params.value)) events.push(...params.value);
  });
  const done = new Promise<void>((resolve) => cdp.once("Tracing.tracingComplete", () => resolve()));
  await cdp.send("Tracing.start", {
    traceConfig: {
      includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline.stack"],
      excludedCategories: ["*"],
    },
    transferMode: "ReportEvents",
  });
  try {
    for (const box of boxes) {
      await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.5, { steps: 3 });
      await page.waitForTimeout(150);
    }
  } finally {
    await cdp.send("Tracing.end");
    await done;
  }

  const forcedLayouts = events.filter(
    (ev) => ev.name === "Layout" && (ev.ph === "X" || ev.ph === "B") && Array.isArray(ev.args?.beginData?.stackTrace) && ev.args!.beginData!.stackTrace!.length > 0,
  );
  // None as it should be; three per row before. One from a timer that happens
  // to run meanwhile is no reason to fail.
  expect(forcedLayouts.length, "forced layouts while hovering 6 message rows").toBeLessThan(6);
});

/**
 * Post-quantum code (lib/pqc and @noble/post-quantum) loads on demand: when
 * app lock seals or opens, and when a pop-out asks another window for
 * credentials. None of it may sit in a chunk the mail UI loads at boot. The
 * markers are strings each module needs at run time, so minifying keeps them.
 */
const PQC_MARKERS = [
  // lib/pqc/xwing.ts: the WebCrypto name of X-Wing.
  "MLKEM768-X25519",
  // lib/pqc/signature.ts: RFC 10073's prefix.
  "CompositeAlgorithmSignatures2025",
  // @noble/post-quantum's hybrid KEMs (X-Wing) and ML-DSA. Error texts, which differ between its
  // versions: the check below fails when a version drops one, rather than passing on nothing.
  "combineKEMS requires at least one KEM",
  "Wrong GAMMA1",
];

function chunkFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return chunkFiles(path);
    return entry.name.endsWith(".js") ? [path] : [];
  });
}

test("no post-quantum code in the chunks the mail UI loads at boot", async ({ page }) => {
  const scripts = new Map<string, Promise<string>>();
  page.on("response", (response) => {
    const url = response.url();
    if (response.request().resourceType() === "script" && url.includes("/_next/static/")) scripts.set(url, response.text().catch(() => ""));
  });
  await page.goto("/");
  await page.getByRole("button", { name: /^sign in$/i }).first().click();
  await page.waitForFunction((sel) => /#\d+/.test(document.querySelector(sel)?.textContent ?? ""), LIST, { timeout: 60_000 });
  await page.waitForTimeout(2000);

  const loaded = await Promise.all([...scripts].map(async ([url, body]) => ({ url, body: await body })));
  expect(loaded.length, "scripts seen at boot").toBeGreaterThan(5);
  const offending = loaded.flatMap(({ url, body }) => PQC_MARKERS.filter((marker) => body.includes(marker)).map((marker) => `${new URL(url).pathname}: ${marker}`));
  expect(offending, "post-quantum code in a boot chunk").toEqual([]);

  // The markers are real: this build has them, in chunks the boot left alone.
  const chunks = join(process.cwd(), ".next", "static", "chunks");
  if (process.env.PERF_GUARD_BASE_URL || !existsSync(chunks)) return;
  const bootPaths = new Set(loaded.map(({ url }) => decodeURIComponent(new URL(url).pathname)));
  const lazy = chunkFiles(chunks)
    .map((file) => ({ file, body: readFileSync(file, "utf8") }))
    .filter(({ body }) => PQC_MARKERS.some((marker) => body.includes(marker)));
  for (const marker of ["MLKEM768-X25519", "combineKEMS requires at least one KEM"]) {
    expect(lazy.some(({ body }) => body.includes(marker)), `no chunk has "${marker}": update PQC_MARKERS`).toBe(true);
  }
  for (const { file, body } of lazy) {
    const path = "/_next/static/chunks/" + relative(chunks, file).split(sep).join("/");
    expect(bootPaths.has(path), `${path} loaded at boot`).toBe(false);
    console.log(`post-quantum chunk ${path}: ${body.length} bytes, ${gzipSync(body, { level: 9 }).length} gzip, ${PQC_MARKERS.filter((marker) => body.includes(marker)).join(", ")}`);
  }
});
