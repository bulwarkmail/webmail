/** The Files drive in the browser and on the server, for the pim-files specs. */
import { expect, type Page } from '@playwright/test';
import type { JmapClient } from './jmap';
import { driveEntry } from './app';

export type Node = { id: string; name: string; parentId: string | null; blobId: string | null; shareWith?: Record<string, unknown> | null };

/** Every node of the account, or those whose name starts with `prefix`. */
export async function driveNodes(c: JmapClient, prefix = ''): Promise<Node[]> {
  const r = await c.request([['FileNode/get', { accountId: c.filesAccountId, ids: null }, '0']], ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:filenode']);
  return (r.methodResponses[0][1].list as Node[]).filter((n) => n.name.startsWith(prefix));
}

export async function openFilesRoot(page: Page): Promise<void> {
  await page.goto('/files');
  await expect(page.getByRole('grid', { name: 'Files and folders' }).first()).toBeVisible({ timeout: 60000 });
}

export async function uploadToDrive(page: Page, files: { name: string; text: string; mimeType?: string }[]): Promise<void> {
  await page.locator('input[type="file"][multiple]:not([webkitdirectory])').first().setInputFiles(
    files.map((f) => ({ name: f.name, mimeType: f.mimeType ?? 'text/plain', buffer: Buffer.from(f.text) })),
  );
}

export const driveRow = (page: Page, name: string) => driveEntry(page, name).first();
