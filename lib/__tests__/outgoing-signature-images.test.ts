import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signatureLinksSent, signatureImageLinks } from '../signature-inline-images';
import { sanitizeComposerIslandHtml } from '../email-sanitization';
import { JMAPClient } from '../jmap/client';
import { appendHtmlSignature } from '../signature-utils';
import { disclaimerHtml } from '../org/outgoing';
import { prepareQuickReply } from '../outgoing/quick-reply';
import { buildComposerBody } from '@/components/email/build-composer-message';
import { buildEmbeddedSignatureHtml, replaceEmbeddedSignature } from '@/components/email/compose-format';
import { buildQuotedHtmlBlock } from '@/components/email/quoted-html';
import type { Identity } from '../jmap/types';

/**
 * A signature keeps its images as data: URIs, which Gmail and Outlook don't
 * show. On the way out each one becomes an inline part the HTML shows by cid:.
 */

let configured = true;
const loadConfig = vi.fn(async () => { configured = true; });
const mode = vi.hoisted(() => ({ lite: false }));
vi.mock('@/lib/lite', async original => ({ ...await original<typeof import('@/lib/lite')>(), get IS_LITE() { return mode.lite; } }));
vi.mock('@/hooks/use-config', () => ({
  getCachedConfig: () => configured ? { rememberMeEnabled: true } : null,
  fetchConfig: () => loadConfig(),
}));
const WEB = 'https://brand.example/logo.png';
const MARKED = `<img class="bulwark-embed" src="${WEB}">`;
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const LOGO = `data:image/png;base64,${PIXEL}`;
const OTHER = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
const SIGNATURE = { htmlSignature: `<p><b>Alex Example</b></p><img src="${LOGO}" alt="Logo">`, textSignature: 'Alex Example' };

type Part = { type: string; blobId?: string; cid?: string; name?: string; disposition?: string; subParts?: Part[] };
type Create = { bodyStructure?: Part; bodyValues: Record<string, { value: string }>; attachments?: Part[] };

let uploads: Array<{ account: string; type: string; size: number }>;
let creates: Create[];
let refuseUploads: Response | Error | null;

function createClient(): JMAPClient {
  const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
  Object.assign(client, {
    apiUrl: 'https://jmap.example.com/api',
    accountId: 'me',
    username: 'user@example.com',
    accounts: { me: { name: 'user@example.com' }, team: { name: 'team@example.com' } },
    session: {
      uploadUrl: 'https://jmap.example.com/upload/{accountId}/',
      primaryAccounts: { 'urn:ietf:params:jmap:mail': 'me', 'urn:ietf:params:jmap:submission': 'me' },
      accounts: Object.fromEntries(['me', 'team'].map((id) => [id, {
        accountCapabilities: { 'urn:ietf:params:jmap:mail': {}, 'urn:ietf:params:jmap:submission': { maxDelayedSend: 86400, submissionExtensions: { FUTURERELEASE: [] } } },
      }])),
    },
  });
  return client;
}

const json = (payload: unknown) => new Response(JSON.stringify(payload), { status: 200 });

beforeEach(() => {
  configured = true;
  loadConfig.mockClear();
  mode.lite = false;
  uploads = [];
  creates = [];
  refuseUploads = null;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const upload = /\/upload\/([^/]+)\//.exec(String(url));
    if (upload) {
      if (refuseUploads instanceof Error) throw refuseUploads;
      if (refuseUploads) return refuseUploads;
      const file = init?.body as File;
      uploads.push({ account: upload[1], type: file.type, size: file.size });
      return json({ blobId: `blob-${uploads.length}`, type: file.type, size: file.size });
    }
    const { methodCalls } = JSON.parse(init?.body as string) as { methodCalls: [string, Record<string, unknown>, string][] };
    return json({ methodResponses: methodCalls.map(([name, args, id]) => {
      const account = args.accountId as string;
      if (name === 'Mailbox/get') return [name, { list: [{ id: 'd', role: 'drafts' }, { id: 's', role: 'sent' }] }, id];
      if (name === 'Identity/get') return [name, { list: [{ id: account, email: account === 'me' ? 'user@example.com' : 'team@example.com' }] }, id];
      if (name === 'EmailSubmission/set') return [name, { created: { 1: { id: 'sub' } } }, id];
      if (name !== 'Email/set') return ['error', { type: 'unknownMethod' }, id];
      const entries = Object.entries((args.create ?? {}) as Record<string, Create>);
      creates.push(...entries.map(([, create]) => create));
      return [name, { created: Object.fromEntries(entries.map(([key]) => [key, { id: 'email' }])) }, id];
    }) });
  });
});
afterEach(() => vi.restoreAllMocks());

type Attachments = Parameters<JMAPClient['sendEmail']>[10];
const send = (html: string | undefined, attachments?: Attachments, from = 'user@example.com', until?: string) => createClient().sendEmail(
  ['bob@example.org'], 'Hello', 'Hello', undefined, undefined, undefined, from, undefined, undefined, html, attachments, undefined, undefined, until,
);

const flatten = (part?: Part): Part[] => (part ? [part, ...(part.subParts ?? []).flatMap(flatten)] : []);
const inlineParts = (create = creates[0]) => flatten(create.bodyStructure).filter((part) => part.disposition === 'inline');
const sentHtml = () => creates[0].bodyValues.html.value;

function expectOneInlineLogo() {
  const [image, ...rest] = inlineParts();
  expect(rest).toEqual([]);
  expect(image).toMatchObject({ type: 'image/png', blobId: 'blob-1', cid: expect.stringContaining('@') });
  expect(sentHtml()).toContain(`src="cid:${image.cid}"`);
  expect(sentHtml()).not.toContain('data:image');
  expect(flatten(creates[0].bodyStructure).some((part) => part.type === 'multipart/related')).toBe(true);
}

const compose = (over: Partial<Parameters<typeof buildComposerBody>[0]> = {}) => buildComposerBody({
  body: '<p>Hello</p>', plainTextMode: false, style: '', inlineImages: [], imageAlt: (alt) => alt, signature: null, separator: true, ...over,
});

describe('signature images in sent mail', () => {
  it.each([
    ['a new message', ''],
    ['a reply or forward', buildQuotedHtmlBlock('<p>Original</p>', { remoteAllowed: false, showQuoteBorder: true })],
  ])('sends the image of a signature embedded in the body: %s', async (_name, quote) => {
    const body = `<p>Hello</p>${buildEmbeddedSignatureHtml(SIGNATURE, { embed: true, separator: true })}${quote}`;
    await send(compose({ body }).html);
    expectOneInlineLogo();
    // Whoever reads the sent message still finds the signature.
    expect(sentHtml()).toContain('data-signature-block="end"');
    expect(sentHtml()).toContain('data-signature-block-node');
  });

  it('sends the image of a signature appended at send', async () => {
    await send(compose({ signature: SIGNATURE }).html);
    expectOneInlineLogo();
  });

  it('sends the image of a quick reply\'s signature', async () => {
    const identity = { id: 'me', name: 'Alex', email: 'user@example.com', ...SIGNATURE } as Identity;
    const bodies = await prepareQuickReply({ body: 'Hello', signatureIdentity: identity, separator: true, to: ['bob@example.org'] });
    await send(bodies!.html);
    expectOneInlineLogo();
    // The stored signature is left alone.
    expect(identity.htmlSignature).toBe(SIGNATURE.htmlSignature);
  });

  it('sends the images of an organisation\'s signature and disclaimer', async () => {
    const org = appendHtmlSignature('<p>Hello</p>', SIGNATURE) + disclaimerHtml({ html: `<p>Legal</p><img src="${OTHER}">`, text: 'Legal' });
    await send(org);
    expect(inlineParts().map((part) => part.type)).toEqual(['image/png', 'image/gif']);
    expect(sentHtml()).not.toContain('data:image');
  });

  it('sends only the image of the identity switched to', async () => {
    const embed = (html: string) => buildEmbeddedSignatureHtml({ htmlSignature: html }, { embed: true, separator: true });
    const body = replaceEmbeddedSignature(`<p>Hello</p>${embed(SIGNATURE.htmlSignature)}`, embed(`<p>Team</p><img src="${OTHER}">`));
    await send(compose({ body }).html);
    expect(uploads.map((upload) => upload.type)).toEqual(['image/gif']);
    expect(inlineParts()).toHaveLength(1);
  });

  it('uploads the image again for a draft opened later', async () => {
    const client = createClient();
    const { html } = compose({ body: `<p>Hello</p>${buildEmbeddedSignatureHtml(SIGNATURE, { embed: true, separator: true })}` });
    await client.createDraft(['bob@example.org'], 'Hello', 'Hello', undefined, undefined, undefined, undefined, undefined, undefined, undefined, html);
    const saved = creates.pop()!.bodyValues.html.value;
    await client.sendEmail(['bob@example.org'], 'Hello', 'Hello', undefined, undefined, undefined, 'user@example.com', 'email', undefined, compose({ body: saved }).html);
    expect(uploads).toHaveLength(1);
    expectOneInlineLogo();
  });

  it('sends an image shown twice as one part', async () => {
    await send(appendHtmlSignature(`<p>Hello</p><img src="${LOGO}">`, SIGNATURE));
    expect(uploads).toHaveLength(1);
    expectOneInlineLogo();
    expect(sentHtml().match(/src="cid:/g)).toHaveLength(2);
  });

  it('keeps the attachments and pasted images as they are', async () => {
    const pasted = { cid: 'pasted@webmail', blobId: 'blob-pasted', type: 'image/png', name: 'p.png', size: 3, dataUrl: OTHER };
    const { html, inlineAttachments } = compose({
      body: `<img src="${OTHER}" data-cid="pasted@webmail">`, inlineImages: [pasted], signature: SIGNATURE,
    });
    await send(html, [{ blobId: 'pdf', name: 'a.pdf', type: 'application/pdf', size: 9 }, ...inlineAttachments]);
    expect(uploads).toHaveLength(1);
    expect(inlineParts().map((part) => part.blobId)).toEqual(['blob-pasted', 'blob-1']);
    expect(creates[0].bodyStructure).toMatchObject({ type: 'multipart/mixed', subParts: [{}, { blobId: 'pdf', disposition: 'attachment' }] });
  });

  it('leaves images of the quoted message alone', async () => {
    const quotes = `${buildQuotedHtmlBlock(`<img src="${OTHER}">`, { remoteAllowed: false, showQuoteBorder: true })}<blockquote><img src="${OTHER}"></blockquote>`;
    await send(`<p>Hello</p>${quotes}`);
    expect(uploads).toEqual([]);
    expect(sentHtml()).toBe(`<p>Hello</p>${quotes}`);
  });

  it('adds nothing to a plain-text message', async () => {
    await send(compose({ body: 'Hello', plainTextMode: true, signature: SIGNATURE }).html);
    expect(uploads).toEqual([]);
    expect(creates[0]).not.toHaveProperty('bodyStructure');
    expect(creates[0]).not.toHaveProperty('attachments');
  });

  it('uploads into the shared account the message goes out from', async () => {
    await send(appendHtmlSignature('<p>Hello</p>', SIGNATURE), undefined, 'team@example.com');
    expect(uploads.map((upload) => upload.account)).toEqual(['team']);
    expectOneInlineLogo();
  });

  it('sends the image with a delayed message too', async () => {
    await send(appendHtmlSignature('<p>Hello</p>', SIGNATURE), undefined, undefined, new Date(Date.now() + 3_600_000).toISOString());
    expectOneInlineLogo();
  });

  it('does not upload for a copy already on the server', async () => {
    await createClient().sendEmail(
      ['bob@example.org'], 'Hello', 'Hello', undefined, undefined, undefined, 'user@example.com', undefined, undefined,
      appendHtmlSignature('<p>Hello</p>', SIGNATURE), undefined, undefined, undefined, undefined, undefined, { existingCopyId: 'copy' },
    );
    expect(uploads).toEqual([]);
    expect(creates).toEqual([]);
  });

  it('keeps one part when the send is tried again after a file expired', async () => {
    const real = vi.mocked(globalThis.fetch).getMockImplementation()!;
    let refused = false;
    vi.mocked(globalThis.fetch).mockImplementation(async (url, init) => {
      if (typeof init?.body !== 'string') return real(url, init);
      const { methodCalls } = JSON.parse(init.body) as { methodCalls: [string, Record<string, unknown>, string][] };
      const read = methodCalls.find(([name]) => name === 'Email/get');
      if (read) return json({ methodResponses: [['Email/get', { list: [{ id: 'draft', attachments: [{ blobId: 'pdf-new', name: 'a.pdf', size: 9 }] }] }, read[2]]] });
      const create = methodCalls.find(([name, args]) => name === 'Email/set' && args.create);
      if (create && !refused) {
        refused = true;
        const key = Object.keys(create[1].create as object)[0];
        return json({ methodResponses: [['Email/set', { notCreated: { [key]: { type: 'blobNotFound', notFound: ['pdf-old'] } } }, create[2]]] });
      }
      return real(url, init);
    });
    await createClient().sendEmail(
      ['bob@example.org'], 'Hello', 'Hello', undefined, undefined, undefined, 'user@example.com', 'draft', undefined,
      appendHtmlSignature('<p>Hello</p>', SIGNATURE), [{ blobId: 'pdf-old', name: 'a.pdf', type: 'application/pdf', size: 9 }],
    );
    expect(refused).toBe(true);
    expect(uploads).toHaveLength(1);
    expectOneInlineLogo();
    expect(flatten(creates[0].bodyStructure).some((part) => part.blobId === 'pdf-new')).toBe(true);
  });

  function servePictures() {
    const real = vi.mocked(globalThis.fetch).getMockImplementation()!;
    const pictures: string[] = [];
    vi.mocked(globalThis.fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/api/inline-image')) {
        pictures.push(JSON.parse(String(init?.body)).url);
        return new Response('png', { headers: { 'Content-Type': 'image/png' } });
      }
      return real(url, init);
    });
    return pictures;
  }

  it('embeds a queued picture with no other attachments after the outbox restores the message', async () => {
    servePictures();
    const logo = MARKED.replace('logo', 'queued');
    const args = JSON.parse(JSON.stringify([
      ['bob@example.org'], 'Hello', 'Hello', undefined, undefined, 'me', 'user@example.com', undefined, undefined,
      logo, undefined, undefined, undefined, undefined, undefined, {
        messageId: 'restored@example.com',
        resolvedIdentities: { accountId: 'me', list: [{ id: 'me', email: 'user@example.com', htmlSignature: logo }] },
      },
    ])) as Parameters<JMAPClient['sendEmail']>;
    await createClient().sendEmail(...args);
    expectOneInlineLogo();
  });

  it('loads the picture settings after starting offline', async () => {
    configured = false;
    const pictures = servePictures();
    const logo = MARKED.replace('logo', 'offline');
    await createClient().sendEmail(
      ['bob@example.org'], 'Hello', 'Hello', undefined, undefined, 'me', 'user@example.com', undefined, undefined,
      logo, undefined, undefined, undefined, undefined, undefined, {
        resolvedIdentities: { accountId: 'me', list: [{ id: 'me', email: 'user@example.com', htmlSignature: logo } as Identity] },
      },
    );
    expect(pictures).toEqual([WEB.replace('logo', 'offline')]);
    expectOneInlineLogo();
  });

  it.each(['offline', 'serverFail', '503'])('waits only for a lost connection during a delegated identity read (%s)', async (failure) => {
    const real = vi.mocked(globalThis.fetch).getMockImplementation()!;
    vi.mocked(globalThis.fetch).mockImplementation(async (url, init) => {
      if (typeof init?.body === 'string' && JSON.parse(init.body).methodCalls?.some(
        ([method, args]: [string, { accountId: string }]) => method === 'Identity/get' && args.accountId === 'me',
      )) {
        if (failure === 'serverFail') return json({ methodResponses: [['error', { type: 'serverFail' }, '0']] });
        if (failure === '503') return new Response(null, { status: 503 });
        throw new TypeError('Failed to fetch');
      }
      return real(url, init);
    });
    const sent = send(MARKED, undefined, 'team@example.com');
    if (failure === 'offline') {
      await expect(sent).rejects.toMatchObject({ name: 'SendNotStartedError' });
      expect(creates).toEqual([]);
    } else {
      expect((await sent).linkedSignatureImages).toEqual([WEB]);
      expect(sentHtml()).toBe(`<img src="${WEB}">`);
    }
  });

  it.each(['404', '403', '503', 'invalid settings'])('sends a link with a notice when settings are unavailable (%s)', async failure => {
    configured = false;
    loadConfig.mockRejectedValueOnce(new Error(failure));
    const pictures = servePictures();
    const result = await send(MARKED);
    expect(result.linkedSignatureImages).toEqual([WEB]);
    expect(sentHtml()).toBe(`<img src="${WEB}">`);
    expect(pictures).toEqual([]);
  });

  it('keeps a message queued while the connection is down when loading settings', async () => {
    configured = false;
    loadConfig.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(send(MARKED)).rejects.toMatchObject({ name: 'SendNotStartedError' });
    expect(creates).toHaveLength(0);
  });

  it.each([
    ['text', '<p>See bulwark-embed<br/></p>'],
    ['plain image', '<img alt="bulwark-embed" src="https://brand.example/logo.png">'],
    ['other element', '<div class="other bulwark-embed">Hello</div>'],
    ['Lite', MARKED],
  ])('skips picture settings and delegate reads for %s', async (kind, html) => {
    configured = false;
    mode.lite = kind === 'Lite';
    const client = createClient();
    const identities = vi.spyOn(client, 'getIdentities');
    const result = await client.sendEmail(['bob@example.org'], 'Hello', 'Hello', undefined, undefined, 'team', 'team@example.com',
      undefined, undefined, html);
    expect(loadConfig).not.toHaveBeenCalled();
    expect(identities).not.toHaveBeenCalled();
    expect(result.linkedSignatureImages).toBeUndefined();
    expect(sentHtml()).toBe(kind === 'Lite' ? `<img src="${WEB}">` : html.replace('other bulwark-embed', 'other'));
  });

  it.each([
    ['colliding id', 'me', 'team@example.com', 'team@example.com', 'team@example.com'],
    ['foreign id', 'foreign', 'team@example.com', 'team@example.com', 'team@example.com'],
    ['delegated wildcard', 'group', 'team@example.com', 'team@example.com', '*@example.com'],
    ['tag', undefined, 'user+news@example.com', 'user@example.com', ''],
    ['hyphen tag', undefined, 'user-shop@example.com', 'user@example.com', ''],
    ['wildcard', undefined, 'sales@example.com', '*@example.com', ''],
    ['chosen duplicate', 'group', 'user@example.com', 'user@example.com', ''],
  ] as const)('uses the signature for the sending address with a %s', async (label, id, from, email, delegated) => {
    const pictures = servePictures();
    const client = createClient();
    const url = WEB.replace('logo', label.replace(' ', '-'));
    const htmlSignature = MARKED.replace(WEB, url);
    const list = [
      { id: 'me', email: 'user@example.com', htmlSignature: '' },
      { id: 'group', email, htmlSignature },
    ] as Identity[];
    if (label.endsWith('tag')) list.shift();
    vi.spyOn(client, 'getIdentities').mockResolvedValue(list);
    const target = delegated ? [{ id: 'foreign', email: delegated } as Identity] : list;
    await client.sendEmail(['bob@example.org'], 'Hello', 'Hello', undefined, undefined, id, from, undefined, undefined,
      htmlSignature, undefined, undefined, undefined, undefined, label === 'chosen duplicate' ? from : undefined, {
        resolvedIdentities: { accountId: delegated ? 'team' : 'me', list: target },
      });
    expect(pictures).toEqual([url]);
    expectOneInlineLogo();
  });

  it('uses the canonical identity first when no duplicate was selected', async () => {
    const pictures = servePictures();
    const htmlSignature = MARKED.replace('logo', 'other');
    const list = [
      { id: 'other', email: 'user@example.com', mayDelete: true, htmlSignature },
      { id: 'me', email: 'user@example.com', mayDelete: false, htmlSignature: '' },
    ] as Identity[];
    const result = await createClient().sendEmail(['bob@example.org'], 'Hello', 'Hello', undefined, undefined, undefined,
      'user@example.com', undefined, undefined, htmlSignature, undefined, undefined, undefined, undefined, undefined, {
        resolvedIdentities: { accountId: 'me', list },
      });
    expect(pictures).toEqual([]);
    expect(result.linkedSignatureImages).toEqual([WEB.replace('logo', 'other')]);
  });

  it('keeps a personal logo linked when the team account supplies the sender', async () => {
    const pictures = servePictures();
    const client = createClient();
    const htmlSignature = MARKED.replace('logo', 'personal');
    vi.spyOn(client, 'getIdentities').mockResolvedValue([{ id: 'me', email: 'user@example.com', htmlSignature } as Identity]);
    await client.sendEmail(['bob@example.org'], 'Hello', 'Hello', undefined, undefined, 'me', 'team@example.com',
      undefined, undefined, htmlSignature);
    expect(pictures).toEqual([]);
    expect(inlineParts()).toEqual([]);
  });

  it('embeds the team logo only when sending as the team', async () => {
    const pictures = servePictures();
    const logo = MARKED.replace('logo', 'team');
    const list = [
      { id: 'me', email: 'user@example.com' },
      { id: 'group', email: 'team@example.com', htmlSignature: logo },
    ] as Identity[];
    const client = createClient();
    vi.spyOn(client, 'getIdentities').mockResolvedValue(list);
    for (const { id, email } of list) {
      await client.sendEmail(['bob@example.org'], 'Hello', 'Hello', undefined, undefined, id, email, undefined, undefined,
        logo, undefined, undefined, undefined, undefined, undefined, { resolvedIdentities: { accountId: 'me', list } });
    }
    expect(inlineParts(creates[0])).toEqual([]);
    expect(inlineParts(creates[1])).toHaveLength(1);
    expect(pictures).toEqual([WEB.replace('logo', 'team')]);
    expect(uploads[0].account).toBe('team');
  });

  it.each(['removed', 'edited'])('reports links after the sending identity was %s offline', async (change) => {
    const pictures = servePictures();
    const warned = vi.fn();
    const unsubscribe = signatureLinksSent.subscribe(warned);
    const logo = MARKED.replace('logo', change);
    const list = [{ id: 'primary', email: 'user@example.com', htmlSignature: logo }];
    if (change === 'edited') list.push({ id: 'alias', email: 'alias@example.com', htmlSignature: '' });
    try {
      await createClient().sendEmail(['bob@example.org'], 'Hello', 'Hello', undefined, undefined, 'alias', 'alias@example.com',
        undefined, undefined, logo, undefined, undefined, undefined, undefined, undefined, {
          resolvedIdentities: { accountId: 'me', list: list as Identity[] },
        });
      expect(warned).toHaveBeenCalledWith([WEB.replace('logo', change)]);
      expect(pictures).toEqual([]);
      expect(sentHtml()).not.toContain('bulwark-embed');
    } finally {
      unsubscribe();
    }
  });

  it('embeds a queued picture using the current signature when the outbox sends', async () => {
    const pictures = servePictures();
    await createClient().sendEmail(
      ['bob@example.org'], 'Hello', 'Hello', undefined, undefined, undefined, 'user@example.com', undefined, undefined,
      MARKED + MARKED.replace('logo', 'previous'), undefined, undefined, undefined, undefined, undefined, {
        messageId: 'queued@example.com',
        resolvedIdentities: { accountId: 'me', list: [{ id: 'me', email: 'user@example.com', htmlSignature: MARKED } as Identity] },
      },
    );
    expect(pictures).toEqual([WEB]);
    expectOneInlineLogo();
    expect(sentHtml()).not.toContain('bulwark-embed');
    expect(sentHtml()).not.toContain('data-bulwark-signature-src');
  });

  const fetched = `<img src="${LOGO}" data-bulwark-signature-src="${WEB}">`;
  it('keeps the temporary picture address out of imported and submitted HTML', async () => {
    const picture = `<img src="${OTHER}" data-bulwark-signature-src="${WEB}">`;
    const skipped = `<blockquote>${picture}</blockquote><div data-quoted-html>${picture}</div>` +
      `<img data-cid="existing" src="${OTHER}" data-bulwark-signature-src="${WEB}">` +
      `<p data-bulwark-signature-src="${WEB}"><img src="${WEB}" data-bulwark-signature-src="${WEB}"></p>`;
    expect(sanitizeComposerIslandHtml(picture)).not.toContain('signature-src');
    await send(skipped + `<img data-signature-src="${WEB}" src="${WEB}">`);
    expect(sentHtml()).not.toContain('signature-src');
    expect(sentHtml().split(OTHER)).toHaveLength(4);
    const retry = signatureImageLinks(picture + skipped);
    expect(retry?.html.split(OTHER)).toHaveLength(4);
    expect(retry?.html).not.toContain('signature-src');
    expect(retry?.urls).toEqual([WEB]);
  });

  it('sends a link when the mail server declines the web picture upload', async () => {
    refuseUploads = new Response('too large', { status: 413 });
    expect((await send(fetched)).linkedSignatureImages).toEqual([WEB]);
    expect(sentHtml()).toBe(`<img src="${WEB}">`);
    expect(inlineParts()).toEqual([]);
  });

  it('keeps the pictures that fit when the server declines one upload', async () => {
    const real = vi.mocked(globalThis.fetch).getMockImplementation()!;
    vi.mocked(globalThis.fetch).mockImplementation(async (url, init) => {
      if ((init?.body as File)?.type === 'image/gif') return new Response('too large', { status: 413 });
      return real(url, init);
    });
    const icon = 'https://brand.example/icon.gif';
    await send(fetched + `<img src="${OTHER}" data-bulwark-signature-src="${icon}">`);
    expectOneInlineLogo();
    expect(sentHtml()).toContain(`src="${icon}"`);
  });

  it('uses a link if the server refuses to create the message with the picture because of its size', async () => {
    const real = vi.mocked(globalThis.fetch).getMockImplementation()!;
    let refused = false;
    vi.mocked(globalThis.fetch).mockImplementation(async (url, init) => {
      if (!refused && typeof init?.body === 'string') {
        const [name, args, id] = JSON.parse(init.body).methodCalls[0];
        if (name === 'Email/set' && args.create) {
          refused = true;
          return json({ methodResponses: [[name, { notCreated: { [Object.keys(args.create)[0]]: { type: 'tooLarge' } } }, id]] });
        }
      }
      return real(url, init);
    });
    expect((await send(fetched)).linkedSignatureImages).toEqual([WEB]);
    expect(refused).toBe(true);
    expect(sentHtml()).toBe(`<img src="${WEB}">`);
    expect(creates).toHaveLength(1);
  });

  it('sends nothing when the image can\'t be uploaded', async () => {
    refuseUploads = new Response('too large', { status: 413 });
    await expect(send(appendHtmlSignature('<p>Hello</p>', SIGNATURE))).rejects.toThrow(/413/);
    expect(creates).toEqual([]);
  });

  it('says the send did not start when the network drops during the upload', async () => {
    refuseUploads = new TypeError('Failed to fetch');
    await expect(send(appendHtmlSignature('<p>Hello</p>', SIGNATURE))).rejects.toMatchObject({ name: 'SendNotStartedError' });
    expect(creates).toEqual([]);
  });

  it('keeps a draft\'s signature as it is stored', async () => {
    const html = appendHtmlSignature('<p>Hello</p>', SIGNATURE);
    await createClient().createDraft(['bob@example.org'], 'Hello', 'Hello', undefined, undefined, undefined, undefined, undefined, undefined, undefined, html);
    expect(uploads).toEqual([]);
    expect(creates[0].bodyValues.html.value).toBe(html);
  });
});
