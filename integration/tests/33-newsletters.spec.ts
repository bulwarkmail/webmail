import { test, expect } from '@playwright/test';
import { ACCOUNTS } from './helpers/config';
import { sendMail } from './helpers/smtp';
import { JmapClient } from './helpers/jmap';
import { emailItem, expectEmailVisible, login, openFolder } from './helpers/app';

const alice = ACCOUNTS.alice;
const bob = ACCOUNTS.bob;

test('newsletters migrate out of Inbox and subsequent issues are filed at delivery', async ({ page }) => {
  const jmap = await JmapClient.connect(alice.email, alice.password);
  await jmap.reset();
  const suffix = Date.now();
  const existing = `IT newsletter existing ${suffix}`;
  const incoming = `IT newsletter incoming ${suffix}`;
  const ordinary = `IT ordinary mail ${suffix}`;
  const send = (subject: string, newsletter: boolean) => sendMail({
    from: bob.email,
    authPass: bob.password,
    to: alice.email,
    subject,
    body: 'Newsletter integration test',
    headers: newsletter ? {
      'List-Id': 'Test Weekly <weekly.example.org>',
      'List-Unsubscribe': `<mailto:${bob.email}?subject=unsubscribe>`,
    } : undefined,
  });

  await send(existing, true);
  await send(ordinary, false);
  await jmap.waitForEmail(existing);
  await jmap.waitForEmail(ordinary);
  await login(page, alice);

  await expect.poll(async () => (await jmap.mailboxByName('Newsletters'))?.id).toBeTruthy();
  const folder = (await jmap.mailboxByName('Newsletters'))!;
  const inbox = (await jmap.mailboxByRole('inbox'))!;
  await expect.poll(async () => {
    const issue = await jmap.findEmailBySubject(existing);
    return { filed: !!issue?.mailboxIds[folder.id], inbox: !!issue?.mailboxIds[inbox.id] };
  }).toEqual({ filed: true, inbox: false });
  await expectEmailVisible(page, ordinary);
  await expect(emailItem(page, existing)).toHaveCount(0);

  // This checks Sieve delivery, independently of the browser's Inbox filter.
  await send(incoming, true);
  const delivered = await jmap.waitForEmail(incoming, { mailboxId: folder.id });
  expect(delivered.mailboxIds[inbox.id]).toBeUndefined();

  await openFolder(page, { name: 'Newsletters' });
  await expectEmailVisible(page, existing);
  await expectEmailVisible(page, incoming);
  await emailItem(page, incoming).click();
  const reader = page.getByRole('region', { name: 'Reading pane' });
  await expect(reader.getByRole('button', { name: 'Forward', exact: true }).first()).toBeVisible();
  await expect(reader.getByRole('button', { name: /^(Reply|Reply all)$/ })).toHaveCount(0);
});
