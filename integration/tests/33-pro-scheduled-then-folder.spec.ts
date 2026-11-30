import { test, expect } from '@playwright/test';
import { ACCOUNTS } from './helpers/config';
import { JmapClient } from './helpers/jmap';
import { sendMail } from './helpers/smtp';
import {
  login,
  addAccount,
  enableProInterface,
  openMailView,
  folderRow,
  openFolder,
  expectEmailVisible,
} from './helpers/app';

const { alice, bob } = ACCOUNTS;

test.describe('Pro interface: leaving Scheduled with two logins (#1944)', () => {
  test.beforeEach(async () => {
    for (const a of [alice, bob]) {
      const j = await JmapClient.connect(a.email, a.password);
      await j.reset();
    }
  });

  test('a folder opened after Scheduled shows its own mail', async ({ page }) => {
    const subject = `IT after scheduled ${Date.now()}`;
    await sendMail({ from: alice.email, authPass: alice.password, to: alice.email, subject, body: 'x' });
    await (await JmapClient.connect(alice.email, alice.password)).waitForEmail(subject);

    await login(page, alice);
    await addAccount(page, bob);
    await enableProInterface(page);
    await openMailView(page);

    await openFolder(page, { role: 'scheduled' });
    await expect(folderRow(page, { role: 'scheduled' })).toHaveAttribute('data-selected', 'true');

    await openFolder(page, { role: 'inbox' });
    await expectEmailVisible(page, subject);
  });
});
