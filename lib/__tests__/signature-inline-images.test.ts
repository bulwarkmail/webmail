import { describe, it, expect, vi } from 'vitest';
import {
  SIGNATURE_EMBED_CLASS,
  embedSignatureImages,
  linkedForSigning,
  setSignatureImageEmbedding,
  signatureImageEmbedding,
} from '@/lib/signature-inline-images';
import { inlineSignatureImages } from '@/lib/data-images';
import { buildEmbeddedSignatureHtml } from '@/components/email/compose-format';

const LOGO = 'https://www.example.com/img/logo.png';
const ICON = 'https://cdn.example.com/icon.gif';

const signature = `<img src="${LOGO}" class="bulwark-embed"><img src="${ICON}" class="bulwark-embed">`;

const dataUri = (n: number) => `data:image/png;base64,AAA${n}`;

function fetcherFor(ok: Record<string, number>) {
  return vi.fn(async (url: string) => {
    if (!(url in ok)) throw new Error(`unreachable ${url}`);
    return dataUri(ok[url]);
  });
}

function srcs(html: string): string[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return Array.from(doc.querySelectorAll('img')).map((img) => img.getAttribute('src') || '');
}

it('leaves text mentioning the marker unchanged for signing', () => {
  const html = '<p>See bulwark-embed<br/></p>';
  expect(linkedForSigning(html)).toBe(html);
});

it('removes the marker from other elements without requesting pictures', async () => {
  const fetch = fetcherFor({});
  const result = await embedSignatureImages('<div class="bulwark-embed kept">Hi</div>', fetch, { scope: 'body', signature });
  expect(result.html).toBe('<div class="kept">Hi</div>');
  expect(fetch).not.toHaveBeenCalled();
});

describe('signatureImageEmbedding', () => {
  it('counts only https images', () => {
    const html = `<img src="${LOGO}"><img src="data:image/png;base64,AAAA">`;
    expect(signatureImageEmbedding(html)).toEqual({ images: 1, embedded: false, mixed: false });
  });

  it('is embedded only when every https image carries the marker', () => {
    const one = `<img src="${LOGO}" class="${SIGNATURE_EMBED_CLASS}"><img src="${ICON}">`;
    const both = `<img src="${LOGO}" class="${SIGNATURE_EMBED_CLASS}"><img src="${ICON}" class="round ${SIGNATURE_EMBED_CLASS}">`;
    expect(signatureImageEmbedding(one).embedded).toBe(false);
    expect(signatureImageEmbedding(both).embedded).toBe(true);
  });

  it('reports nothing for an empty signature', () => {
    expect(signatureImageEmbedding('')).toEqual({ images: 0, embedded: false, mixed: false });
  });
});

describe('setSignatureImageEmbedding', () => {
  it('marks every https image and leaves other classes alone', () => {
    const out = setSignatureImageEmbedding(`<p>Jane</p><img src="${LOGO}" class="round"><img src="${ICON}">`, true);
    const doc = new DOMParser().parseFromString(out, 'text/html');
    const [logo, icon] = Array.from(doc.querySelectorAll('img'));
    expect(logo.className).toBe(`round ${SIGNATURE_EMBED_CLASS}`);
    expect(icon.className).toBe(SIGNATURE_EMBED_CLASS);
  });

  it('removes the marker without leaving an empty class attribute', () => {
    const out = setSignatureImageEmbedding(`<img src="${LOGO}" class="${SIGNATURE_EMBED_CLASS}">`, false);
    expect(out).toBe(`<img src="${LOGO}">`);
  });

  it('returns a signature without https images unchanged', () => {
    const html = '<b>Jane</b><br/>ACME';
    expect(setSignatureImageEmbedding(html, true)).toBe(html);
  });
});

describe('embedSignatureImages, signature scope', () => {
  it('fetches each marked image once, and the message goes out with it as one inline part', async () => {
    const html = `<img src="${LOGO}" class="${SIGNATURE_EMBED_CLASS}"><img src="${LOGO}" class="${SIGNATURE_EMBED_CLASS}">`;
    const fetch = fetcherFor({ [LOGO]: 1 });
    const out = await embedSignatureImages(html, fetch, { scope: 'signature', signature });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(srcs(out.html)).toEqual([dataUri(1), dataUri(1)]);
    expect(out.failed).toEqual([]);

    const sent = await inlineSignatureImages(out.html, async () => ({ blobId: 'b1' }));
    expect(sent.html).not.toContain(LOGO);
    expect(sent.parts).toEqual([expect.objectContaining({ blobId: 'b1', type: 'image/png', disposition: 'inline' })]);
    expect(srcs(sent.html)).toEqual([`cid:${sent.parts[0].cid}`, `cid:${sent.parts[0].cid}`]);
  });

  it('keeps the link of an image that cannot be fetched and reports it', async () => {
    const html = `<img src="${LOGO}" class="${SIGNATURE_EMBED_CLASS}"><img src="${ICON}" class="${SIGNATURE_EMBED_CLASS}">`;
    const out = await embedSignatureImages(html, fetcherFor({ [LOGO]: 1 }), { scope: 'signature', signature });

    expect(out.failed).toEqual([ICON]);
    expect(srcs(out.html)).toEqual([dataUri(1), ICON]);
    expect(out.html).not.toContain(SIGNATURE_EMBED_CLASS);
  });

  it('leaves unmarked images and HTML without the marker untouched', async () => {
    const html = `<p>Jane</p><img src="${LOGO}">`;
    const fetch = fetcherFor({});
    const out = await embedSignatureImages(html, fetch, { scope: 'signature', signature });
    expect(out).toEqual({ html, failed: [] });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('embedSignatureImages, body scope', () => {
  const marked = `<img src="${LOGO}" class="${SIGNATURE_EMBED_CLASS}">`;
  const quoted = `<blockquote><img src="${ICON}" class="${SIGNATURE_EMBED_CLASS}"></blockquote>`;

  it('uses only addresses marked by this login, also when a draft has other pictures', async () => {
    const body = `<div data-signature-block-node>${marked}<img class="round bulwark-embed" src="${ICON}"></div>`;
    const fetch = fetcherFor({ [LOGO]: 1, [ICON]: 2 });
    const out = await embedSignatureImages(body, fetch, {
      scope: 'body', signature: `${marked}<img src="${ICON}">`,
    });
    expect(fetch.mock.calls).toEqual([[LOGO]]);
    expect(srcs(out.html)).toEqual([dataUri(1), ICON]);
    expect(out.html).toContain('class="round"');
    expect(out.failed).toEqual([ICON]);
  });

  it.each(['<blockquote></blockquote>', '<div data-file-links></div>'])('ends an unlocked signature before %s when its last paragraph is gone', async (boundary) => {
    const body = `<p data-signature-block="separator">-- </p><p>${marked}</p>${boundary}${marked}`;
    const out = await embedSignatureImages(body, fetcherFor({ [LOGO]: 1 }), { scope: 'body', signature });
    expect(srcs(out.html)).toEqual([dataUri(1), LOGO]);
    expect(out.html).not.toContain(SIGNATURE_EMBED_CLASS);
  });

  it('keeps only the selected pictures marked for the outbox', async () => {
    const fetch = fetcherFor({ [LOGO]: 1 });
    const out = await embedSignatureImages(`<div data-signature-block-node>${marked}</div>${quoted}`, fetch, {
      scope: 'body', signature, defer: true,
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(out.html.match(/bulwark-embed/g)).toHaveLength(1);
    expect(out.failed).toEqual([]);
  });

  it.each([
    { maxUpload: 2, remaining: 20, expected: [LOGO, ICON] },
    { maxUpload: 3, remaining: 5, expected: [ICON] },
  ])('leaves pictures over the upload or remaining limit as links ($remaining bytes left)', async ({ maxUpload, remaining, expected }) => {
    const out = await embedSignatureImages(signature, fetcherFor({ [LOGO]: 1, [ICON]: 2 }), {
      scope: 'signature', signature, maxUpload, remaining,
    });
    expect(out.failed).toEqual(expected);
    expect(srcs(out.html).filter(src => src.startsWith('https:'))).toEqual(expected);
  });

  it('embeds the images of the locked signature atom only', async () => {
    const block = buildEmbeddedSignatureHtml({ htmlSignature: marked }, { embed: true, separator: true });
    const body = `<p>Hello</p>${block}${quoted}`;
    const fetch = fetcherFor({ [LOGO]: 1, [ICON]: 2 });
    const out = await embedSignatureImages(body, fetch, { scope: 'body', signature });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(LOGO);
    expect(srcs(out.html)).toEqual([dataUri(1), ICON]);
  });

  it('finds the images of an unlocked signature between the range markers', async () => {
    const body =
      `<p>Hello</p><p data-signature-block="start"></p><p>Jane ${marked}</p>` +
      `<p data-signature-block="end"></p>${quoted}`;
    const out = await embedSignatureImages(body, fetcherFor({ [LOGO]: 1, [ICON]: 2 }), { scope: 'body', signature });

    expect(srcs(out.html)).toEqual([dataUri(1), ICON]);
  });

  it('ignores a signature carried inside a quote', async () => {
    const theirs = buildEmbeddedSignatureHtml({ htmlSignature: marked }, { embed: true, separator: true });
    const body = `<p>Hello</p><div data-quoted-html="">${theirs}</div><blockquote>${theirs}</blockquote>`;
    const fetch = fetcherFor({ [LOGO]: 1 });
    const out = await embedSignatureImages(body, fetch, { scope: 'body', signature });

    expect(fetch).not.toHaveBeenCalled();
    expect(srcs(out.html)).toEqual(srcs(body));
    expect(out.html).not.toContain(SIGNATURE_EMBED_CLASS);
  });

  it('still finds an unlocked own signature placed after a quote with markers', async () => {
    const theirs = buildEmbeddedSignatureHtml({ htmlSignature: marked }, { embed: true, separator: true });
    const own =
      `<p data-signature-block="separator">-- </p>` +
      `<p>Jane <img src="${ICON}" class="${SIGNATURE_EMBED_CLASS}"></p><p data-signature-block="end"></p>`;
    const body = `<div data-quoted-html="">${theirs}</div>${own}`;
    const fetch = fetcherFor({ [LOGO]: 1, [ICON]: 2 });
    const out = await embedSignatureImages(body, fetch, { scope: 'body', signature });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(ICON);
    expect(srcs(out.html)).toEqual([LOGO, dataUri(2)]);
  });

  it('ignores marked images outside any signature', async () => {
    const body = `<p>Hello ${marked}</p>${quoted}`;
    const fetch = fetcherFor({ [LOGO]: 1, [ICON]: 2 });
    const out = await embedSignatureImages(body, fetch, { scope: 'body', signature });

    expect(fetch).not.toHaveBeenCalled();
    expect(srcs(out.html)).toEqual(srcs(body));
    expect(out.html).not.toContain(SIGNATURE_EMBED_CLASS);
  });
});
