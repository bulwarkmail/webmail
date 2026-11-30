import { test, expect } from '@playwright/test';
import { ACCOUNTS } from './helpers/config';
import { login } from './helpers/app';
import { JmapClient } from './helpers/jmap';

test.describe('Sidebar mailbox pagination', () => {
  let client: JmapClient;
  let parentId: string;
  const createdIds: string[] = [];

  test.beforeAll(async () => {
    client = await JmapClient.connect(ACCOUNTS.alice.email, ACCOUNTS.alice.password);
    await client.reset();
    parentId = await client.createMailbox('Project correspondence');
    createdIds.push(parentId);
    // Real JMAP folders exercise both the complete mailbox fetch and the
    // sidebar's row limit. Stay within the server's Mailbox/set batch limit.
    for (let offset = 0; offset < 520; offset += 100) {
      const create = Object.fromEntries(Array.from({ length: Math.min(100, 520 - offset) }, (_, i) => [
        `folder${offset + i}`,
        { name: `Project ${String(offset + i).padStart(4, '0')}`, parentId },
      ]));
      const result = await client.request([['Mailbox/set', { accountId: client.accountId, create }, '0']]);
      const response = result.methodResponses[0][1];
      createdIds.push(...Object.values((response.created ?? {}) as Record<string, { id: string }>).map((folder) => folder.id));
      expect(response.notCreated).toBeFalsy();
    }
  });

  test.afterAll(async () => {
    // Children first so cleanup also works with servers that reject deleting
    // a parent while it still has children.
    const ids = createdIds.slice(1);
    for (let offset = 0; offset < ids.length; offset += 100) {
      await client.request([['Mailbox/set', { accountId: client.accountId, destroy: ids.slice(offset, offset + 100) }, '0']]);
    }
    if (parentId) await client.request([['Mailbox/set', { accountId: client.accountId, destroy: [parentId] }, '0']]);
  });

  test('opens folders across batches and folds their parent', async ({ page }) => {
    await login(page, ACCOUNTS.alice);
    const section = page.getByTestId('section-your-folders');
    const rows = section.locator('[data-mailbox-id]');
    await expect(rows).toHaveCount(250);
    await expect(rows.first()).toHaveAttribute('data-mailbox-id', parentId);
    await section.getByText('More', { exact: true }).click();
    await expect(rows).toHaveCount(500);
    await section.getByText('More', { exact: true }).click();
    await expect(rows).toHaveCount(521);
    await expect(section.getByText('More', { exact: true })).toHaveCount(0);
    await section.getByText('Project 0519', { exact: true }).click();
    await expect(rows.last()).toHaveAttribute('data-selected', 'true');
    await rows.first().getByTestId('folder-expand-toggle').click();
    await expect(rows).toHaveCount(1);
    await rows.first().getByTestId('folder-expand-toggle').click();
    await expect(section.getByText('Project 0519', { exact: true })).toBeVisible();
  });
});
