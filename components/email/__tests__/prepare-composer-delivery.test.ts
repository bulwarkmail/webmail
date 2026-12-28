import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { HookBus } from '@/lib/plugin-hook-bus';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { JMAPClient } from '@/lib/jmap/client';
import { setOutboxHooks, type OutboxHooks } from '@/lib/offline/outbox-hooks';
import { resetComposeTakeovers } from '@/lib/outgoing/compose-takeover';
import { dispatchApiCall } from '@/lib/plugin-sandbox/host-api';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { appendHtmlSignature } from '@/lib/signature-utils';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { normalizePluginAttachment } from '../email-composer';
import { prepareComposerDelivery } from '../prepare-composer-delivery';

/**
 * A crypto plugin (S/MIME, PGP) builds and submits the message itself, past
 * the client's sendEmail, so it gets signature images as parts. It may also
 * leave the send to the host, so they stay in memory: nothing is uploaded
 * for it, and only it can read them, while it handles the message.
 */

const BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const LOGO = `data:image/png;base64,${btoa(String.fromCharCode(...BYTES))}`;
const HTML = appendHtmlSignature('<p>Hello</p>', { htmlSignature: `<b>Alex</b><img src="${LOGO}">` });

type Input = Parameters<typeof prepareComposerDelivery>[0];
type Request = { htmlBody: string; attachments: Array<{ blobId: string; name: string; type: string; size: number; cid?: string }> };

const plugin = (id: string, permissions: string[]) => ({
  id, name: id, version: '1.0.0', author: 'test', description: '', type: 'ui-extension',
  permissions, grantedPermissions: permissions, entrypoint: 'index.js', enabled: true, status: 'running', settings: {},
}) as unknown as InstalledPlugin;
const SMIME = plugin('smime', ['email:send', 'email:blob-read']);

const read = (blobId: string, by = SMIME, privileged = true) => dispatchApiCall(by, 'jmap.fetchBlob', [blobId], { privileged }) as Promise<Uint8Array>;

const uploadBlob = vi.fn();
const fetchBlobArrayBuffer = vi.fn();
const client = { uploadBlob, fetchBlobArrayBuffer } as unknown as IJMAPClient;

function deliver(html: string | undefined = HTML) {
  const context = { surface: 'composer', mode: 'compose', to: ['bob@example.org'], cc: [], bcc: [] } as unknown as Input['context'];
  return prepareComposerDelivery({
    context, recipients: { to: ['bob@example.org'], cc: [], bcc: [] }, subject: 'Hello',
    finalized: { html, text: 'Hello' }, authoredText: () => 'Hello', client,
    attachments: () => [], inlineAttachments: [], identity: null, sender: { fromEmail: 'user@example.com' },
    threading: null, composerId: () => null, tags: [], accountId: null, labelChoice: () => null, labelOriginal: null,
    requestReadReceipt: false, sendDsn: false, requireTls: false, priority: 'normal', sendDelayTime: () => undefined,
    confirmProtection: async () => true, unchanged: async () => true,
    t: (key) => key, tSendGuards: (key) => key, tClassification: (key) => key,
  });
}

/** Sends with `handler` as the onComposeSend of S/MIME; the image's stand-in id. */
async function sendThrough(handler: (request: Request) => unknown) {
  let blobId = '';
  emailHooks.onComposeSend.register('smime', ((request: Request) => {
    blobId = request.attachments[0].blobId;
    return handler(request);
  }) as never);
  const delivery = await deliver();
  return { delivery, blobId };
}

async function expectReleased(blobId: string) {
  await expect(read(blobId)).rejects.toThrow('only readable while its message is being sent');
  // Nor for the same plugin while it handles another message.
  let later: unknown;
  clearAllHooks();
  emailHooks.onComposeSend.register('smime', (async () => { later = await read(blobId).catch((error: Error) => error.message); return false; }) as never);
  await emailHooks.onComposeSend.takeOver({} as never);
  expect(later).toContain('only readable while its message is being sent');
}

beforeEach(() => {
  useAuthStore.setState({ client });
});
afterEach(() => {
  // Whatever the plugin did, nothing reached the server for it.
  expect(uploadBlob).not.toHaveBeenCalled();
  expect(fetchBlobArrayBuffer).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.restoreAllMocks();
  uploadBlob.mockReset();
  fetchBlobArrayBuffer.mockReset();
  clearAllHooks();
  resetComposeTakeovers();
  setOutboxHooks(null);
  useAuthStore.setState({ client: null });
});

describe('signature images and a plugin that may send the message', () => {
  it('leaves a link in a message signed offline and keeps the marker for a regular outbox send', async () => {
    const html = '<img class="bulwark-embed" src="https://brand.example/logo.png">';
    let signed = '';
    emailHooks.onComposeSend.register('smime', ((request: Request) => { signed = request.htmlBody; }) as never);
    const delivery = await deliver(html);
    expect(signed).toBe('<img src="https://brand.example/logo.png">');
    expect(delivery).toMatchObject({ handled: false, outgoing: { htmlBody: html } });
  });

  it('lets a plugin that signs or encrypts read the image, without an upload', async () => {
    let bytes: Uint8Array | undefined;
    let request: Request | undefined;
    const { delivery, blobId } = await sendThrough(async (req) => {
      request = req;
      bytes = await read(req.attachments[0].blobId);
      return false;
    });
    expect(delivery).toMatchObject({ handled: true });
    expect([...bytes!]).toEqual(BYTES);
    expect(request!.attachments).toEqual([expect.objectContaining({ type: 'image/png', size: BYTES.length })]);
    expect(request!.htmlBody).toContain(`src="cid:${request!.attachments[0].cid}"`);
    expect(request!.htmlBody).not.toContain('data:image');
    await expectReleased(blobId);
  });

  it('gives the original HTML back to the host when the plugin leaves the send to it', async () => {
    const { delivery, blobId } = await sendThrough(() => undefined);
    expect(delivery).toMatchObject({ handled: false, uploadedAttachments: [] });
    const { sealedOutgoing, outgoing } = delivery as Extract<typeof delivery, { handled: false }>;
    expect(sealedOutgoing.html).toBe(HTML);
    expect(outgoing.htmlBody).toBe(HTML);
    expect(JSON.stringify(delivery)).not.toMatch(/cid:|takeover-image/);
    await expectReleased(blobId);
  });

  it.each([
    ['fails', () => { throw new Error('no key'); }],
    ['aborts', () => ({ abort: true })],
  ])('sends nothing and lets the image go when the plugin %s', async (_name, handler) => {
    const { delivery, blobId } = await sendThrough(handler);
    expect(delivery).toBeUndefined();
    await expectReleased(blobId);
  });

  it('lets the image go when the plugin never answers', async () => {
    vi.useFakeTimers();
    const sending = sendThrough(() => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    const { delivery, blobId } = await sending;
    expect(delivery).toBeUndefined();
    vi.useRealTimers();
    await expectReleased(blobId);
  });

  it('refuses the image to a plugin without the permission, the tier or the message', async () => {
    const answers: string[] = [];
    const ask = (reading: Promise<unknown>) => reading.then(() => 'read', (error: Error) => error.message);
    await sendThrough(async ({ attachments: [{ blobId }] }) => {
      answers.push(
        await ask(read(blobId, plugin('smime', ['email:send']))),
        await ask(read(blobId, SMIME, false)),
        await ask(read(blobId, plugin('other', ['email:blob-read']))),
      );
      return false;
    });
    expect(answers).toEqual([
      expect.stringContaining('lacks permission "email:blob-read"'),
      expect.stringContaining('requires the privileged plugin tier'),
      expect.stringContaining('only readable while its message is being sent'),
    ]);
  });

  it('refuses the image of a message still being sent to a plugin working on another one', async () => {
    const done = Promise.withResolvers<boolean>();
    const second = plugin('second', ['email:send', 'email:blob-read']);
    let blobId = '';
    let handedOn = () => {};
    const waiting = new Promise<void>((resolve) => { handedOn = resolve; });
    // S/MIME leaves the message to the second plugin, which is still at it.
    emailHooks.onComposeSend.register('smime', ((request: Request) => { blobId = request.attachments[0].blobId; }) as never);
    emailHooks.onComposeSend.register('second', (() => { handedOn(); return done.promise; }) as never);
    const sending = deliver();
    await waiting;
    expect([...await read(blobId, second)]).toEqual(BYTES);

    const answers: string[] = [];
    const other = new HookBus<(request: Request) => unknown>();
    other.register('smime', async () => {
      answers.push(await read(blobId).then(() => 'read', (error: Error) => error.message));
      return false;
    });
    await other.takeOver({ htmlBody: '', attachments: [] });

    expect(answers).toEqual([expect.stringContaining('only readable while its message is being sent')]);
    done.resolve(false);
    await sending;
  });

  it('does not take the stand-in id as an attachment', async () => {
    const all = plugin('smime', ['email:send', 'email:blob-read', 'compose:open', 'email:write']);
    const errors: string[] = [];
    let attached: unknown = 'unset';
    await sendThrough(async ({ attachments: [{ blobId, name, type, size }] }) => {
      attached = normalizePluginAttachment({ blobId, name, type, size });
      const message = { to: ['bob@example.org'], subject: 'x', attachments: [{ blobId, name, type, size }] };
      for (const method of ['compose.open', 'drafts.create']) {
        errors.push(await dispatchApiCall(all, method, [message], { privileged: true }).then(() => 'taken', (error: Error) => error.message));
      }
      return false;
    });
    // composer.attach and a composer slot's onAttach.
    expect(attached).toBeNull();
    expect(errors).toEqual([expect.stringContaining('is not an uploaded file'), expect.stringContaining('is not an uploaded file')]);
  });

  it('gives a plain-text message no image', async () => {
    const handler = vi.fn((_request: Request) => false);
    emailHooks.onComposeSend.register('smime', handler as never);
    // An empty HTML body is how a plain-text message arrives here.
    await deliver('');
    expect(handler.mock.calls[0][0].attachments).toEqual([]);
  });
});

describe('a message the plugin left to the host', () => {
  const server = (fail: () => boolean) => {
    const uploads: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (fail()) throw new TypeError('Failed to fetch');
      if (String(url).includes('/upload/')) {
        uploads.push(String(url));
        return new Response(JSON.stringify({ blobId: 'blob-logo', type: 'image/png', size: BYTES.length }));
      }
      const { methodCalls } = JSON.parse(init?.body as string) as { methodCalls: [string, Record<string, unknown>, string][] };
      return new Response(JSON.stringify({ methodResponses: methodCalls.map(([name, args, id]) => {
        if (name === 'Mailbox/get') return [name, { list: [{ id: 'd', role: 'drafts' }, { id: 's', role: 'sent' }] }, id];
        if (name === 'Identity/get') return [name, { list: [{ id: 'me', email: 'user@example.com' }] }, id];
        const created = Object.fromEntries(Object.keys((args.create ?? {}) as object).map((key) => [key, { id: 'new' }]));
        return [name, { created }, id];
      }) }));
    });
    const jmap = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
    Object.assign(jmap, {
      apiUrl: 'https://jmap.example.com/api', accountId: 'me', username: 'user@example.com',
      session: { uploadUrl: 'https://jmap.example.com/upload/{accountId}/', primaryAccounts: {}, accounts: {} },
    });
    return { jmap, uploads };
  };
  const send = async (jmap: JMAPClient) => {
    const { delivery } = await sendThrough(() => undefined);
    const { sealedOutgoing: { html, text } } = delivery as Extract<typeof delivery, { handled: false }>;
    return useEmailStore.getState().sendEmail(
      jmap, ['bob@example.org'], 'Hello', text, undefined, undefined, 'me', 'user@example.com',
      undefined, undefined, html, [], undefined, undefined, undefined, undefined, { outbox: true },
    );
  };

  it('uploads the image once', async () => {
    const { jmap, uploads } = server(() => false);
    await send(jmap);
    expect(uploads).toHaveLength(1);
  });

  it('waits in the outbox, with its original HTML, when the network drops', async () => {
    const { jmap, uploads } = server(() => true);
    const queueEmail = vi.fn(async (..._args: unknown[]) => ({ queued: true, scheduled: false }));
    // Online by the browser's word until the send fails.
    const shouldQueue = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    setOutboxHooks({ shouldQueue, queueEmail, resolveHeldAttachments: async (_client: unknown, list: unknown) => list } as unknown as OutboxHooks);
    await send(jmap);
    expect(queueEmail).toHaveBeenCalledTimes(1);
    expect((queueEmail.mock.calls[0][1] as unknown[])[9]).toBe(HTML);
    expect(uploads).toEqual([]);
  });
});
