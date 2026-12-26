/**
 * Helpers for the enterprise-pack specs (22-ent-*.spec.ts). They run against
 * a local dev or production server on a VM 106 test Stalwart with the
 * throwaway ent-* accounts only. They never reset an account and never touch
 * usera/userb/userc, review, e2e-*, org-* or ha-* accounts.
 *
 * Start them with C:\Users\info\worktrees\enterprise-rig\run-spec.sh, which
 * checks the ent-* accounts on the VM first and sets:
 *   IT_WEBMAIL_URL     the Bulwark server (scratch ADMIN_CONFIG_DIR)
 *   IT_JMAP_URL        the Stalwart server
 *   IT_ENT_PASSWORD    password of the ent-* accounts (vault "Stalwart test – ent-* throwaway accounts")
 *   IT_ADMIN_PASSWORD  the Bulwark server's admin password (vault "Bulwark dev rig – enterprise pack admin")
 *   IT_ENT_SERVER      label for screenshots and logs, e.g. 1.0 or 1.2
 *   IT_ACCOUNT_USERS   ent-alice,ent-bob,ent-carol (the suite's global setup polls the first one)
 *
 * Setup goes through the admin API and JMAP, never through admin pages, so a
 * spec also runs against a build of main to show it can fail there.
 */
import { type Browser, type BrowserContext, type Page, expect, test } from '@playwright/test';
import { existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WEBMAIL_URL, JMAP_URL } from './config';
import { addRecipient, login, openComposer } from './app';
import { JmapClient } from './jmap';

export const ENT_PASSWORD = process.env.IT_ENT_PASSWORD ?? '';
export const ADMIN_PASSWORD = process.env.IT_ADMIN_PASSWORD ?? '';
export const ENT_SERVER = process.env.IT_ENT_SERVER ?? 'unknown';

export const ENT = {
  alice: 'ent-alice@example.org',
  bob: 'ent-bob@example.org',
  carol: 'ent-carol@example.org',
  dave: 'ent-dave@example.org',
  sec: 'ent-sec@example.org',
  team: 'ent-team@example.org',
} as const;

/**
 * Call at the top of every ent spec. Without the passwords the spec's tests
 * are skipped: the suite's own run (integration/run-tests.sh, the nightly
 * job) has no test servers, and an error here would stop that whole run
 * before its first test. With them, it refuses to run with the suite's
 * accounts configured (the suite's global setup would poll an account that
 * doesn't exist and get this PC banned).
 */
export function requireEntEnv(): void {
  if (!ENT_PASSWORD || !ADMIN_PASSWORD) {
    test.skip(true, 'Set IT_ENT_PASSWORD and IT_ADMIN_PASSWORD (use enterprise-rig/run-spec.sh) to run the ent specs');
    return;
  }
  const users = (process.env.IT_ACCOUNT_USERS ?? '').split(',').filter(Boolean);
  if (users.length === 0 || users.some((u) => !u.startsWith('ent-'))) {
    throw new Error('IT_ACCOUNT_USERS must name ent-* accounts only (use enterprise-rig/run-spec.sh)');
  }
}

/** English UI (Playwright's default locale gives German) at desktop or phone width. */
export function contextOptions(phone = false) {
  return {
    baseURL: WEBMAIL_URL,
    locale: 'en-US',
    viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    ...(phone ? { isMobile: true, hasTouch: true } : {}),
  };
}

// Not under integration/test-results: Playwright empties that folder on
// every run, which would cost an admin login per run (5 per 15 minutes).
const stateDir = path.join(tmpdir(), 'bulwark-ent-it');
const adminStatePath = () => path.join(stateDir, `ent-admin-${new URL(WEBMAIL_URL).port || '80'}.json`);

/**
 * A browser context signed in to /admin. Admin login is rate limited (5 per
 * 15 minutes), so the session is stored once and reused across specs. It
 * signs in through the API, not the form: while next dev recompiles, the
 * form can lose the typed password, and each lost attempt counts.
 */
export async function adminContext(browser: Browser, phone = false): Promise<BrowserContext> {
  if (!existsSync(stateDir)) mkdirSync(stateDir, { recursive: true });
  if (existsSync(adminStatePath())) {
    const context = await browser.newContext({ ...contextOptions(phone), storageState: adminStatePath() });
    const res = await context.request.get('/api/admin/auth');
    if (res.ok() && (await res.json().catch(() => ({})))?.authenticated !== false) return context;
    await context.close();
  }
  const context = await browser.newContext(contextOptions(phone));
  const res = await context.request.post('/api/admin/auth', {
    data: { password: ADMIN_PASSWORD },
    headers: { Origin: new URL(WEBMAIL_URL).origin },
  });
  expect(res.ok(), `admin sign-in: ${res.status()} ${await res.text()}`).toBe(true);
  await context.storageState({ path: adminStatePath() });
  return context;
}

/** The policy as the admin sees it. */
export async function getPolicy(admin: BrowserContext): Promise<Record<string, unknown>> {
  const res = await admin.request.get('/api/admin/policy');
  expect(res.ok()).toBe(true);
  return res.json();
}

export async function putPolicy(admin: BrowserContext, policy: Record<string, unknown>): Promise<void> {
  const res = await admin.request.put('/api/admin/policy', { data: policy });
  expect(res.ok(), await res.text()).toBe(true);
}

/**
 * Runs `fn` with `organisation` (and optionally `scopes`/`restrictions`)
 * merged into the policy, and puts the saved policy back afterwards, also
 * when `fn` fails.
 */
export async function withPolicy<T>(
  admin: BrowserContext,
  patch: { organisation?: Record<string, unknown>; scopes?: unknown[]; restrictions?: Record<string, unknown> },
  fn: () => Promise<T>,
): Promise<T> {
  const saved = await getPolicy(admin);
  const next = {
    ...saved,
    ...(patch.organisation ? { organisation: { ...(saved.organisation as object ?? {}), ...patch.organisation } } : {}),
    ...(patch.scopes ? { scopes: patch.scopes } : {}),
    ...(patch.restrictions ? { restrictions: { ...(saved.restrictions as object ?? {}), ...patch.restrictions } } : {}),
  };
  await putPolicy(admin, next);
  try {
    return await fn();
  } finally {
    await putPolicy(admin, saved);
  }
}

/** Sign in a fresh context as one of the ent-* accounts. */
export async function userPage(browser: Browser, email: string, phone = false): Promise<Page> {
  if (!email.startsWith('ent-')) throw new Error(`userPage: ${email} is not an ent-* account`);
  const context = await browser.newContext(contextOptions(phone));
  const page = await context.newPage();
  await login(page, { email, password: ENT_PASSWORD });
  return page;
}

/** Screenshots for local-data/enterprise-pack-screenshots/, named by package, feature and server. Standard theme. */
export async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.IT_ENT_SCREENSHOTS;
  if (!dir) return;
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${name}-${ENT_SERVER}.png`), fullPage: false });
}

const clients = new Map<string, Promise<JmapClient>>();

/** A JMAP client for setup and server-side checks, one per account and run. */
export function jmapAs(email: string): Promise<JmapClient> {
  if (!email.startsWith('ent-')) throw new Error(`jmapAs: ${email} is not an ent-* account`);
  let client = clients.get(email);
  if (!client) {
    client = JmapClient.connect(email, ENT_PASSWORD);
    clients.set(email, client);
  }
  return client;
}

/** Delivers a message between ent-* accounts ({@link JmapClient.submitMail}). */
export async function deliver({ from, ...mail }: { from: string } & Parameters<JmapClient['submitMail']>[0]): Promise<void> {
  await (await jmapAs(from)).submitMail(mail);
}

export interface Msg {
  id: string;
  subject: string;
  blobId: string;
  keywords: Record<string, boolean>;
  mailboxIds: Record<string, boolean>;
  attachments?: Array<{ type: string; name?: string }>;
}

/** Messages of `account` whose text has `needle` (the subject filter doesn't find "Re:" subjects). */
export async function messages(account: string, needle: string): Promise<Msg[]> {
  const client = await jmapAs(account);
  const r = await client.request([
    ['Email/query', { accountId: client.accountId, filter: { text: needle }, limit: 50 }, '0'],
    ['Email/get', {
      accountId: client.accountId,
      '#ids': { resultOf: '0', name: 'Email/query', path: '/ids' },
      properties: ['id', 'subject', 'blobId', 'keywords', 'mailboxIds', 'attachments'],
    }, '1'],
  ]);
  return r.methodResponses[1][1].list as Msg[];
}

/** Uploads a file for `account` and returns its blobId. */
export async function upload(account: string, bytes: Buffer, type: string): Promise<string> {
  const client = await jmapAs(account);
  const res = await fetch(`${JMAP_URL}/jmap/upload/${client.accountId}/`, {
    method: 'POST',
    headers: { 'Content-Type': type, Authorization: 'Basic ' + Buffer.from(`${account}:${ENT_PASSWORD}`).toString('base64') },
    body: new Uint8Array(bytes),
  });
  if (!res.ok) throw new Error(`upload: ${res.status}`);
  return (await res.json() as { blobId: string }).blobId;
}

/** The raw RFC 5322 text of a message, by blobId, from the account's download URL. */
export async function rawMessage(email: string, blobId: string): Promise<string> {
  const client = await jmapAs(email);
  const url = `${JMAP_URL}/jmap/download/${client.accountId}/${blobId}/m.eml?accept=message/rfc822`;
  const res = await fetch(url, { headers: { Authorization: 'Basic ' + Buffer.from(`${email}:${ENT_PASSWORD}`).toString('base64') } });
  if (!res.ok) throw new Error(`download ${blobId}: ${res.status}`);
  return res.text();
}

export async function openMessage(page: Page, subject: string): Promise<void> {
  // By text: a thread row carries its newest message's subject.
  const row = page.locator('[data-testid="email-list-item"], [data-thread-keys]', { hasText: subject }).first();
  await expect(row).toBeVisible({ timeout: 60_000 });
  await row.click();
  await expect(page.getByRole('heading', { name: subject }).first()).toBeVisible({ timeout: 20_000 });
}

export async function compose(page: Page, to: string[], subject: string, text: string): Promise<void> {
  await openComposer(page);
  for (const address of to) await addRecipient(page, address);
  await page.locator('[data-testid="composer-subject"]').first().fill(subject);
  await page.locator('[data-testid="email-composer"] [contenteditable="true"]').first().click();
  await page.keyboard.type(text);
}

/** Settings > Backup & reset > Offline, switched on, and the first sync done. */
export async function enableOffline(page: Page, phone = false): Promise<void> {
  await page.goto('/settings/offline');
  const toggle = page.getByTestId('offline-switch');
  if (phone && !(await toggle.waitFor({ state: 'visible', timeout: 8_000 }).then(() => true, () => false))) {
    // On a phone the settings list may come first.
    await page.getByTestId('settings-tab-offline').click();
  }
  await expect(toggle).toBeVisible({ timeout: 60_000 });
  if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('offline-status')).toContainText('updated', { timeout: 180_000 });
}
