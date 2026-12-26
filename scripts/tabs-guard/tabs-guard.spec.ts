import { test, expect, type Page } from "@playwright/test";

/**
 * The mail list as a desktop program has it: what a click, a double click, Enter and the
 * middle button do, each alone and with Shift, and the keys a theme brings. See
 * playwright.config.ts.
 */

/** What such a theme sets (Bolt's layout block), here as the user's own settings. */
const DESKTOP = {
  proInterface: true, hideSingleTab: true, topBar: true, statusBar: true, folderHeader: true, listHeader: true,
  listColumns: true, desktopClicks: true, showConversationInReader: false, disableThreading: true, hoverActions: [], markAsReadDelay: -1,
  toolbarPosition: "header", quickReplyEnabled: false, keySet: "thunderbird",
  tourCompleted: true, onboardingCompleted: true, settingsSyncDisabled: true, sendConfirmation: false,
};

const LIST = '[data-tour="email-list"]';
const strip = (page: Page) => page.locator("[data-pro-tab]");
const front = (page: Page) => page.locator("[data-pro-tab][data-active]");
const row = (page: Page, n: number) => page.locator(`${LIST} [data-index="${n}"] [role="row"]`).first();
/** Where the mouse goes: a mark in the middle of a row has a click of its own. */
const place = (page: Page, n: number) => row(page, n).locator('[data-cell="subject"]');
const subject = (page: Page, n: number) => place(page, n).locator("bdi").first().innerText();
const opened = (page: Page) => page.locator("[data-reader-subject-text]:visible");

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.addInitScript((state) => {
    if (!localStorage.getItem("settings-storage")) localStorage.setItem("settings-storage", JSON.stringify({ state, version: 18 }));
  }, DESKTOP);
  await page.goto("/");
  await page.getByRole("button", { name: /^sign in$/i }).first().click();
  await row(page, 5).waitFor({ timeout: 90_000 });
});

test.afterAll(async () => { await page.close(); });

/** Closes every tab but Mail. */
test.afterEach(async () => {
  while (await strip(page).count() > 1) await strip(page).last().click({ button: "middle" });
  await page.keyboard.press("Escape");
});

test("a click reads the message in the pane, and no strip shows for Mail alone", async () => {
  await expect(strip(page)).toHaveCount(0);
  await place(page, 1).click();
  await expect(opened(page)).toHaveText(await subject(page, 1));
  await expect(strip(page)).toHaveCount(0);
});

test("a double click opens a tab, and closing it goes back to the list", async () => {
  const title = await subject(page, 2);
  await place(page, 2).dblclick();
  await expect(strip(page)).toHaveCount(2);
  await expect(front(page)).toContainText(title.slice(0, 10));
  await front(page).click({ button: "middle" });
  await expect(strip(page)).toHaveCount(0);
  await expect(row(page, 2)).toBeVisible();
});

test("Shift and a double click open it behind", async () => {
  await place(page, 1).click();
  await place(page, 3).dblclick({ modifiers: ["Shift"] });
  await expect(strip(page)).toHaveCount(2);
  await expect(front(page)).not.toContainText((await subject(page, 3)).slice(0, 10));
});

test("the middle button opens a tab behind, with Shift in front", async () => {
  await place(page, 1).click();
  await place(page, 2).click({ button: "middle" });
  await expect(strip(page)).toHaveCount(2);
  await expect(opened(page)).toHaveText(await subject(page, 1));
  await place(page, 3).click({ button: "middle", modifiers: ["Shift"] });
  await expect(strip(page)).toHaveCount(3);
  await expect(front(page)).toHaveCount(1);
  await expect(page.locator(`${LIST}:visible`)).toHaveCount(0);
});

test("Enter opens a tab, with Shift behind", async () => {
  await place(page, 1).click();
  await row(page, 1).focus();
  await page.keyboard.press("Shift+Enter");
  await expect(strip(page)).toHaveCount(2);
  await expect(row(page, 1)).toBeVisible();
  await row(page, 1).focus();
  await page.keyboard.press("Enter");
  // The message has its tab already: it comes to the front.
  await expect(strip(page)).toHaveCount(2);
  await expect(page.locator(`${LIST}:visible`)).toHaveCount(0);
});

test("Ctrl and Shift select, a plain click ends the selection", async () => {
  const count = page.locator("[data-list-header-selected]");
  await place(page, 1).click();
  await place(page, 3).click({ modifiers: ["Control"] });
  await expect(count).toHaveText(/^2 /);
  await place(page, 5).click({ modifiers: ["Shift"] });
  await expect(count).toHaveText(/^[45] /);
  await place(page, 2).click();
  await expect(count).toHaveCount(0);
  await expect(opened(page)).toHaveText(await subject(page, 2));
});

test("the keys: read, star, next, quick filter, reading pane, delete and undo", async () => {
  await place(page, 1).click();
  await row(page, 1).focus();
  const unread = await row(page, 1).getAttribute("data-unread");
  await page.keyboard.press("m");
  await expect(row(page, 1)).not.toHaveAttribute("data-unread", String(unread));
  await page.keyboard.press("m");
  await page.keyboard.press("f");
  await expect(opened(page)).toHaveText(await subject(page, 2));
  await page.keyboard.press("Control+Shift+K");
  await expect(page.locator("[data-quick-filter-text]")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-quick-filter-bar]")).toHaveCount(0);
  await page.keyboard.press("F8");
  await expect(opened(page)).toHaveCount(0);
  await page.keyboard.press("F8");
  await place(page, 1).click();
  const first = await subject(page, 1);
  const second = await subject(page, 2);
  await row(page, 1).focus();
  await page.keyboard.press("Delete");
  await expect.poll(() => subject(page, 1)).toBe(second);
  await expect(page.getByRole("button", { name: /^undo$/i }).last()).toBeVisible();
  await page.keyboard.press("Control+z");
  await expect.poll(() => subject(page, 1)).toBe(first);
});

test("a click on a title sorts, a second one turns it round", async () => {
  const names = () => page.locator(`${LIST} [data-cell="correspondent"]`).allInnerTexts().then((all) => all.slice(0, 6));
  const head = page.locator('[data-column="correspondent"]');
  const byDate = await names();
  await head.locator("button").first().click();
  await expect(head).toHaveAttribute("data-sorted", "asc");
  await expect.poll(names).toEqual([...(await names())].sort((a, b) => a.localeCompare(b)));
  await head.locator("button").first().click();
  await expect(head).toHaveAttribute("data-sorted", "desc");
  await page.locator('[data-column="date"] button').first().click();
  // The next test reads the list, and the old order stays until the server has answered.
  await expect.poll(names).toEqual(byDate);
});

test("a message dragged to a folder moves there", async () => {
  const title = await subject(page, 1);
  await place(page, 1).dragTo(page.locator('[data-folder-row][data-folder-role="archive"]').first());
  await expect.poll(() => subject(page, 1)).not.toBe(title);
  // Undo is there once the server has answered.
  await expect(page.getByRole("button", { name: /^undo$/i }).last()).toBeVisible();
  await page.keyboard.press("Control+z");
  await expect.poll(() => subject(page, 1)).toBe(title);
});

test.describe("a narrow half, where no reading pane fits", () => {
  // The other half has a message, so Mail stays alone in its own.
  test.beforeEach(async () => {
    await place(page, 7).click({ button: "right" });
    await page.getByRole("menuitem", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Open to the side" }).click();
    await expect(strip(page)).toHaveCount(2);
    await place(page, 1).click({ trial: true });
  });

  /** The message shown over the list; the other half has one of its own. */
  const over = () => page.locator('[data-pro-tab-body]:has([data-tour="email-list"]) [data-reader-subject-text]:visible');
  const list = () => page.locator(`${LIST}:visible`);

  test("a click opens the message over the list, and Back returns to its row", async () => {
    const title = await subject(page, 2);
    await place(page, 2).click();
    await expect(over()).toHaveText(title);
    await expect(list()).toHaveCount(0);
    await page.getByRole("button", { name: "Back to list" }).first().click();
    await expect(over()).toHaveCount(0);
    await expect(row(page, 2)).toHaveAttribute("aria-current", "true");
  });

  test("a double click opens a tab, and Mail shows its list again", async () => {
    await place(page, 3).dblclick({ delay: 60 });
    await expect(strip(page)).toHaveCount(3);
    await strip(page).first().click();
    await expect(list()).toHaveCount(1);
    await expect(over()).toHaveCount(0);
  });
});
