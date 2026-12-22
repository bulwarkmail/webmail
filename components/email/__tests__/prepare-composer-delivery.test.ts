import { afterEach, describe, expect, it, vi } from 'vitest';
import { emailHooks } from '@/lib/plugin-hooks';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { appendHtmlSignature } from '@/lib/signature-utils';
import { prepareComposerDelivery } from '../prepare-composer-delivery';

/**
 * A crypto plugin (S/MIME, PGP) builds and submits the message itself, past
 * the client's sendEmail, so signature images are made parts for it first.
 */

const LOGO = 'data:image/png;base64,iVBORw0KGgo=';
const HTML = appendHtmlSignature('<p>Hello</p>', { htmlSignature: `<b>Alex</b><img src="${LOGO}">` });

type Input = Parameters<typeof prepareComposerDelivery>[0];
type Request = { htmlBody: string; attachments: Array<{ blobId: string; type: string; cid?: string }> };

function deliver(uploadBlob: (file: File) => Promise<{ blobId: string }>, html: string | undefined = HTML) {
  const context = { surface: 'composer', mode: 'compose', to: ['bob@example.org'], cc: [], bcc: [] } as unknown as Input['context'];
  return prepareComposerDelivery({
    context, recipients: { to: ['bob@example.org'], cc: [], bcc: [] }, subject: 'Hello',
    finalized: { html, text: 'Hello' }, authoredText: () => 'Hello',
    client: { uploadBlob } as unknown as IJMAPClient,
    attachments: () => [], inlineAttachments: [], identity: null, sender: { fromEmail: 'user@example.com' },
    threading: null, composerId: () => null, tags: [], accountId: null, labelChoice: () => null, labelOriginal: null,
    requestReadReceipt: false, sendDsn: false, requireTls: false, priority: 'normal', sendDelayTime: () => undefined,
    confirmProtection: async () => true, unchanged: async () => true,
    t: (key) => key, tSendGuards: (key) => key, tClassification: (key) => key,
  });
}

describe('signature images handed to a crypto plugin', () => {
  let unregister: { dispose: () => void } | undefined;
  afterEach(() => { unregister?.dispose(); unregister = undefined; });

  it('gives it the image as an inline part the HTML shows by cid:', async () => {
    const takeOver = vi.fn((_request: Request) => false);
    unregister = emailHooks.onComposeSend.register('smime', takeOver as never) as never;
    const upload = vi.fn(async (_file: File) => ({ blobId: 'blob-logo' }));

    expect(await deliver(upload)).toMatchObject({ handled: true });
    const { htmlBody, attachments } = takeOver.mock.calls[0][0];
    expect(attachments).toEqual([expect.objectContaining({ blobId: 'blob-logo', type: 'image/png' })]);
    expect(htmlBody).toContain(`src="cid:${attachments[0].cid}"`);
    expect(htmlBody).not.toContain('data:image');
  });

  it('submits nothing when the image can\'t be uploaded', async () => {
    const takeOver = vi.fn(() => false);
    unregister = emailHooks.onComposeSend.register('smime', takeOver as never) as never;

    await expect(deliver(async () => { throw new TypeError('Failed to fetch'); })).rejects.toMatchObject({ name: 'SendNotStartedError' });
    await expect(deliver(async () => { throw new Error('Upload failed: 413'); })).rejects.toThrow('413');
    expect(takeOver).not.toHaveBeenCalled();
  });

  it('gives a plain-text message no image', async () => {
    const takeOver = vi.fn((_request: Request) => false);
    unregister = emailHooks.onComposeSend.register('smime', takeOver as never) as never;
    const upload = vi.fn();
    // An empty HTML body is how a plain-text message arrives here.
    await deliver(upload, '');
    expect(upload).not.toHaveBeenCalled();
    expect(takeOver.mock.calls[0][0].attachments).toEqual([]);
  });

  it('leaves the images to the client when no plugin sends', async () => {
    const upload = vi.fn();
    expect(await deliver(upload)).toMatchObject({ handled: false, uploadedAttachments: [], sealedOutgoing: { html: expect.stringContaining(LOGO) } });
    expect(upload).not.toHaveBeenCalled();
  });
});
