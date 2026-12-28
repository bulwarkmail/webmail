/**
 * Helpers for the organisation feature specs (19-org-*.spec.ts). They run
 * against a local dev server on a VM 106 test Stalwart with the throwaway
 * org-* accounts, never the suite's alice/bob/carol, and never reset an
 * account.
 *
 * Env:
 *   IT_WEBMAIL_URL     the dev server (scratch ADMIN_CONFIG_DIR)
 *   IT_ORG_PASSWORD    password of the org-* accounts (vault "Stalwart test – org-* throwaway accounts")
 *   IT_ADMIN_PASSWORD  the dev server's admin password (vault "Bulwark dev rig – org features admin")
 *   IT_ORG_SERVER      label for screenshots and logs, e.g. 1.0 or 1.2
 */
import { type Browser, type Page, test } from '@playwright/test';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { login } from './app';
import { adminContext, contextOptions, getPolicy, putPolicy } from './ent';

export const ORG_PASSWORD = process.env.IT_ORG_PASSWORD ?? '';
export const ADMIN_PASSWORD = process.env.IT_ADMIN_PASSWORD ?? '';
export const ORG_SERVER = process.env.IT_ORG_SERVER ?? 'unknown';

export const ORG = {
  alice: 'org-alice@example.org',
  bob: 'org-bob@example.org',
  carol: 'org-carol@example.org',
  dave: 'org-dave@org-two.test',
  team: 'org-team@example.org',
} as const;

/** Without the passwords the spec's tests are skipped, as requireEntEnv does. */
export function requireOrgEnv(): void {
  if (!ORG_PASSWORD || !ADMIN_PASSWORD) {
    test.skip(true, 'Set IT_ORG_PASSWORD and IT_ADMIN_PASSWORD (vw exec --env ...) to run the org specs');
  }
}

export { adminContext, contextOptions, getPolicy, putPolicy };

/** Sign in a fresh context as one of the org-* accounts. */
export async function userPage(browser: Browser, email: string, phone = false): Promise<Page> {
  const context = await browser.newContext(contextOptions(phone));
  const page = await context.newPage();
  await login(page, { email, password: ORG_PASSWORD });
  return page;
}

/** Screenshots for local-data/org-features-screenshots/, named by feature and server. */
export async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.IT_ORG_SCREENSHOTS;
  if (!dir) return;
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${name}-${ORG_SERVER}.png`), fullPage: false });
}
