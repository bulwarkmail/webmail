import { test, expect, type Page } from '@playwright/test';
import { ACCOUNTS } from './helpers/config';
import { JmapClient } from './helpers/jmap';
import { login, emailItem, expectEmailVisible, forceSync } from './helpers/app';

/**
 * Messages whose body is made of several parts: the server lists them all in
 * htmlBody and textBody, and the reader shows them in that order.
 */
const { alice } = ACCOUNTS;

/** A blue picture, 160 by 90. */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAKAAAABaCAIAAACwpMoFAAAAoklEQVR42u3RAQ0AAAjDsDtCGlKwjA9oMgVrqkeHiwWABViABViABViAAQuwAAuwAAuwAAMWYAEWYAEWYAEWYMACLMACLMACLMCABViABViABViAAQuwAAuwAAuwAAswYAEWYAEWYAEWYMACLMACLMACLMCAXQAswAIswAIswAIMWIAFWIAFWIAFGLAAC7AAC7AAC7AAAxZgARZgARZgAf7VArU5Jx888T+aAAAAAElFTkSuQmCC';

const message = (subject: string, contentType: string, parts: string[][]) => [
  `From: ${alice.email}`, `To: ${alice.email}`, `Subject: ${subject}`, `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
  `Message-ID: <${Date.now()}.${Math.random().toString(36).slice(2)}@integration-tests>`, 'MIME-Version: 1.0',
  `Content-Type: ${contentType}; boundary="part"`, '',
  ...parts.flatMap((part) => ['--part', ...part]), '--part--', '',
].join('\r\n');

async function open(page: Page, subject: string, raw: string) {
  const jmap = await JmapClient.connect(alice.email, alice.password);
  await jmap.reset();
  await jmap.importRaw(raw);
  await login(page, alice);
  await forceSync(page);
  await expectEmailVisible(page, subject);
  await emailItem(page, subject).first().click();
  // While a message loads, the frame of the one before is still there, inert.
  return page.frameLocator(`iframe[title="Message: ${subject}"]:not([inert])`);
}

test('text, a picture and more text, as Apple Mail sends it, show in that order', async ({ page }, info) => {
  const subject = `IT parts ${Date.now()}`;
  const body = await open(page, subject, message(subject, 'multipart/mixed', [
    ['Content-Type: text/plain; charset=utf-8', '', 'Here is the new entrance:', ''],
    ['Content-Type: image/png; name="entrance.png"', 'Content-Disposition: inline; filename="entrance.png"', 'Content-Transfer-Encoding: base64', '', PNG],
    ['Content-Type: text/plain; charset=utf-8', '', 'The sign <above> the door comes next week.', ''],
  ]));

  await expect(body.getByText('Here is the new entrance:')).toBeVisible();
  const after = body.getByText('The sign <above> the door comes next week.');
  await expect(after).toBeVisible();
  const picture = body.locator('img').first();
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(160);
  const [first, middle, last] = await Promise.all([
    body.getByText('Here is the new entrance:').boundingBox(), picture.boundingBox(), after.boundingBox(),
  ]);
  expect(first!.y).toBeLessThan(middle!.y);
  expect(middle!.y).toBeLessThan(last!.y);
  await expect(body.locator('img')).toHaveCount(1);
  // It is a file as well: to open, save and send on under its own name.
  await expect(page.locator('[data-testid="attachment"][data-attachment-name="entrance.png"]').first()).toBeVisible();
  await info.attach('reader', { body: await page.screenshot(), contentType: 'image/png' });
});

test('the footer a mailing list adds shows below an HTML message, and stays outside of it', async ({ page }, info) => {
  const subject = `IT footer ${Date.now()}`;
  const body = await open(page, subject, message(subject, 'multipart/mixed', [
    // The bold is never closed, and the style sheet would hide what follows.
    ['Content-Type: text/html; charset=utf-8', '', '<style>body>div+div{display:none}</style><p>The meeting moves to <b>Thursday.</p>', ''],
    ['Content-Type: text/plain; charset=utf-8', '', '_______________________________________________', 'team mailing list', 'Unsubscribe: https://lists.example.org/team', ''],
  ]));

  await expect(body.getByText('Thursday.')).toBeVisible();
  const footer = body.getByText('team mailing list');
  await expect(footer).toBeVisible();
  expect(await footer.evaluate((element) => getComputedStyle(element).fontWeight)).toBe('400');
  await info.attach('reader', { body: await page.screenshot(), contentType: 'image/png' });
});

test('text a signature does not cover is announced above the message, and shows on request', async ({ page }, info) => {
  const subject = `IT signed ${Date.now()}`;
  await open(page, subject, message(subject, 'multipart/mixed', [
    ['Content-Type: text/plain; charset=utf-8', '', 'Please move the meeting to Friday and bring the contract.', ''],
    ['Content-Type: multipart/signed; micalg=pgp-sha256; protocol="application/pgp-signature"; boundary="signed"', '',
      '--signed', 'Content-Type: text/plain; charset=utf-8', '', 'OK. Anna', '',
      '--signed', 'Content-Type: application/pgp-signature; name="signature.asc"', '', '-----BEGIN PGP SIGNATURE-----', '', 'ZmFrZQ==', '-----END PGP SIGNATURE-----', '',
      '--signed--', ''],
  ]));

  // Plain text shows in the page itself, without a frame.
  const body = page.locator('.email-content-text[data-plugin-source="email-body"]');
  await expect(body).toContainText('OK. Anna');
  await expect(body).not.toContainText('Please move the meeting');
  await expect(page.getByText("Part of this message isn't covered by its signature.")).toBeVisible();
  await info.attach('signed part only', { body: await page.screenshot(), contentType: 'image/png' });

  await page.getByRole('button', { name: 'Show all', exact: true }).click();
  await expect(body).toContainText('Please move the meeting to Friday and bring the contract.');
  await expect(body).toContainText('OK. Anna');
  await info.attach('everything', { body: await page.screenshot(), contentType: 'image/png' });
});
