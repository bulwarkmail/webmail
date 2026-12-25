import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getFilePreviewKind, imageBlobUrl, inertBlobType, isFilePreviewable, isInlineSafeBlob, isMimeTypeSafeForInlinePreview, previewBlobType, toInertBlob } from '../file-preview';

describe('file preview detection', () => {
  it('detects browser-renderable image attachments', () => {
    expect(getFilePreviewKind('photo.avif', 'image/avif')).toBe('image');
    expect(getFilePreviewKind('vector.svg')).toBe('image');
  });

  it('detects html attachments', () => {
    expect(getFilePreviewKind('message.html', 'text/html; charset=utf-8')).toBe('html');
    expect(getFilePreviewKind('index.htm')).toBe('html');
  });

  it('detects text and markdown attachments', () => {
    expect(getFilePreviewKind('notes.txt', 'text/plain')).toBe('text');
    expect(getFilePreviewKind('README.md', 'text/markdown')).toBe('markdown');
    expect(getFilePreviewKind('payload.json', 'application/json')).toBe('text');
    for (const name of ['main.rs', 'main.go', 'Dockerfile', 'Makefile']) expect(getFilePreviewKind(name)).toBe('text');
  });

  it('detects pdf, audio, and video attachments', () => {
    expect(getFilePreviewKind('doc.pdf')).toBe('pdf');
    expect(getFilePreviewKind('audio.m4a')).toBe('audio');
    expect(getFilePreviewKind('movie.webm')).toBe('video');
  });

  it('rejects unsupported attachment types', () => {
    expect(getFilePreviewKind('archive.zip', 'application/zip')).toBe('unsupported');
    expect(isFilePreviewable('archive.zip', 'application/zip')).toBe(false);
  });
});

describe('inert blob typing for cid: parts (GHSA-xvjh-v9c6-qcvc)', () => {
  it('refuses a type the Blob constructor would drop to an empty, sniffed type', () => {
    // A TNEF/winmail.dat MIME tag is free text. new Blob() empties any type
    // with a character outside U+0020-U+007E, and Firefox sniffs an untyped
    // blob: document, so such a type must not count as inert.
    for (const type of ['image/png\u0000', 'image/pngé', 'video/mp4\t', 'application/pdf\u0085']) {
      expect(new Blob([], { type }).type).toBe('');
      expect(isMimeTypeSafeForInlinePreview(type)).toBe(false);
      expect(inertBlobType(type)).toBe('application/octet-stream');
    }
  });

  it('re-types a fetched Blob without touching its bytes', async () => {
    const html = new Blob(['<script>alert(1)</script>'], { type: 'text/html' });
    const inert = toInertBlob(html);
    expect(inert.type).toBe('application/octet-stream');
    expect(inert.size).toBe(html.size);
    expect(await inert.text()).toBe('<script>alert(1)</script>');

    const png = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
    expect(toInertBlob(png)).toBe(png);
  });
});

describe('image thumbnails that can be opened on their own', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.domain)</script></svg>';

  it('hands an SVG over as a data: URL, never a same-origin object URL', async () => {
    const url = await imageBlobUrl(new Blob([svg], { type: 'image/svg+xml' }));
    expect(url.startsWith('data:image/svg+xml;base64,')).toBe(true);
  });

  it('goes by the declared type when the bytes carry none', async () => {
    const url = await imageBlobUrl(new Blob([svg]), 'image/svg+xml');
    expect(url.startsWith('data:image/svg+xml')).toBe(true);
  });

  it('keeps raster images as object URLs', async () => {
    const created: Blob[] = [];
    const spy = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      created.push(blob as Blob);
      return 'blob:test';
    });
    expect(await imageBlobUrl(new Blob([new Uint8Array([137, 80, 78, 71])]), 'image/png')).toBe('blob:test');
    expect(await imageBlobUrl(new Blob(['<p>x</p>']), 'text/html')).toBe('blob:test');
    expect(created.map((b) => b.type)).toEqual(['image/png', 'application/octet-stream']);
    spy.mockRestore();
  });
});

describe('previewBlobType', () => {
  // Browsers pick the viewer from the blob's type; anything they cannot show
  // is downloaded under the blob's UUID instead of previewed.

  it('shows a PDF that an IBM i system declared with its catch-all type', () => {
    expect(previewBlobType('Avis_30_281900.pdf', 'application/x-as400attachment', 'application/x-as400attachment'))
      .toBe('application/pdf');
  });

  it('keeps the octet-stream correction and ignores casing and parameters', () => {
    expect(previewBlobType('doc.pdf', 'application/octet-stream', 'application/octet-stream')).toBe('application/pdf');
    expect(previewBlobType('doc.pdf', 'Application/Octet-Stream', '')).toBe('application/pdf');
    expect(previewBlobType('scan.pdf', 'application/pdf; name="scan.pdf"', 'application/octet-stream')).toBe('application/pdf');
  });

  it('prefers a declared or served type the viewer can show over the name', () => {
    expect(previewBlobType('photo.jpg', 'image/png', '')).toBe('image/png');
    expect(previewBlobType('clip.mp4', 'application/octet-stream', 'video/mp4')).toBe('video/mp4');
    expect(previewBlobType('photo.jpg', 'application/x-as400attachment', '')).toBe('image/jpeg');
  });

  it('derives a viewable type from every image, audio and video extension but SVG', () => {
    const kinds: Record<string, string[]> = {
      image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'ico'],
      audio: ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac', 'opus'],
      video: ['mp4', 'webm', 'ogv', 'mov', 'm4v', 'avi', 'mkv'],
    };
    for (const [kind, extensions] of Object.entries(kinds)) {
      for (const ext of extensions) {
        const name = `file.${ext}`;
        expect(getFilePreviewKind(name)).toBe(kind);
        const type = previewBlobType(name, 'application/x-as400attachment', '');
        expect(type).toMatch(new RegExp(`^${kind}/`));
        expect(isMimeTypeSafeForInlinePreview(type)).toBe(true);
      }
    }
  });

  it('hands the unsandboxed PDF viewer nothing but application/pdf', () => {
    // The PDF preview iframe cannot be sandboxed (the browser's PDF viewer
    // refuses to run there), so XML or XHTML declared on a .pdf must not
    // reach it as a parseable document.
    expect(previewBlobType('invoice.pdf', 'text/xml', 'text/xml')).toBe('application/pdf');
    expect(previewBlobType('invoice.pdf', 'application/xml', '')).toBe('application/pdf');
  });

  it('never derives a script-capable type from the file name', () => {
    expect(previewBlobType('drawing.svg', 'application/x-as400attachment', '')).toBe('application/octet-stream');
  });

  it('types a document attachment so that a blob: URL of it would never render as the webmail', () => {
    // HTML, .eml, text and markdown are previewed from their text in a srcdoc
    // frame; a text/html blob: URL of the sender's bytes was a document of
    // the webmail origin (GHSA-xvjh-v9c6-qcvc, on the attachment preview).
    expect(previewBlobType('invoice.html', 'text/html', 'text/html')).toBe('application/octet-stream');
    expect(previewBlobType('page.htm', 'application/octet-stream', '')).toBe('application/octet-stream');
    expect(previewBlobType('page', 'application/xhtml+xml', '')).toBe('application/octet-stream');
    expect(previewBlobType('bounce.eml', 'message/rfc822', '')).toBe('application/octet-stream');
    expect(previewBlobType('notes.txt', 'text/plain', '')).toBe('application/octet-stream');
  });

  it('types previews that do not render a blob by type as octet-stream', () => {
    // A type off the inline-safe list is never what a blob: URL carries.
    expect(previewBlobType('archive.zip', 'application/zip', '')).toBe('application/octet-stream');
    expect(previewBlobType('archive.zip', 'application/octet-stream', 'application/octet-stream')).toBe('application/octet-stream');
  });
});

// A Blob's type becomes the Content-Type of its blob: URL. Browsers read that
// header the way they read any Content-Type: a comma separates several values
// and the last valid one wins, and Chromium and Firefox stop reading the type
// at the first space (Chromium also at "("). So "image/gif,text/html" is an
// HTML document and "image/svg+xml x" is an SVG document, both on the webmail
// origin. A Blob that gets a blob: URL must carry a type from the inline-safe
// list in the list's own spelling, or octet-stream, never the declared string.

/** The MIME type a browser gives a document loaded from a blob: URL of this Blob type. */
function browserDocumentType(blobType: string): string {
  let result = '';
  for (const value of blobType.split(',')) {
    // Chromium: the type ends at whitespace, ";" or "(".
    const type = value.trim().split(/[\s;(]/)[0].toLowerCase();
    if (/^[^/\s]+\/[^/\s]+$/.test(type)) result = type;
  }
  return result;
}

/** Types a browser runs script from when it shows them as a document. */
function runsScript(mime: string): boolean {
  return mime === 'text/html' || mime === 'image/svg+xml' || mime === 'text/xml' || mime === 'application/xml'
    || mime === 'application/xhtml+xml' || mime.endsWith('+xml');
}

const HOSTILE_TYPES = [
  'image/gif,text/html',
  'image/gif, text/html',
  'image/png x, text/html',
  'image/x, text/html; charset=utf-8',
  'video/mp4,text/html',
  'audio/mpeg, text/html',
  'application/pdf, text/html',
  'text/plain, text/html',
  'text/plain,image/svg+xml',
  'image/png, image/svg+xml',
  'image/svg+xml x',
  'image/svg+xml(x)',
  'image/svg+xml,',
  ',image/svg+xml',
  'image/svg+xml;,',
  'audio/x, application/xhtml+xml',
  'image/x,text/xml',
  'image/x,application/xml',
];

// Spellings that name no single type on the list, whatever a browser makes of
// them: each one becomes octet-stream.
const NOT_ONE_LISTED_TYPE = [
  ...HOSTILE_TYPES,
  // A comma-joined pair, in either order, or with a trailing or leading comma.
  'image/png,image/gif',
  'image/png,',
  ',image/png',
  // Trailing space plus junk, and a type cut short by "(".
  'image/png x',
  'image/gif text/html',
  'image/png(x)',
  // A tab or newline inside; new Blob() empties these.
  'image/gif\ttext/html',
  'image/gif\ntext/html',
  'image/png\t',
  // A comma hidden in the parameters.
  'image/gif;,text/html',
  'image/gif;x=y,text/html',
  'image/png; name="a,b.png"',
  'text/plain; charset=iso-8859-2,utf-8',
  'text/plain; charset="utf-8,text/html"',
  'text/plain;charset=utf-8,text/html',
  // No single type at all.
  '',
  'image',
  'image/',
  '/png',
  'image/png/x',
  'image/*',
  'image/unknown',
  // Document types and their relatives.
  'text/html',
  'TEXT/HTML; charset=utf-8',
  'application/xhtml+xml',
  'text/xml',
  'application/xml',
  'image/svg+xml-compressed',
  'application/javascript',
];

// image/svg+xml in every spelling above: never the type of a blob: URL.
const SVG_SPELLINGS = [
  'image/svg+xml',
  'IMAGE/SVG+XML',
  'Image/Svg+Xml',
  ' image/svg+xml',
  'image/svg+xml ',
  'image/svg+xml; charset=utf-8',
  'image/svg+xml;,text/html',
  'image/svg+xml,',
  ',image/svg+xml',
  'image/gif,image/svg+xml',
  'image/svg+xml x',
  'image/svg+xml(x)',
  'image/svg+xml\t',
  'image/svg+xml\nx',
  'image/svg',
];

// One honest type from each family the list holds, and how the Blob is typed.
const HONEST_TYPES: Array<[string, string]> = [
  ['image/png', 'image/png'],
  ['image/jpeg', 'image/jpeg'],
  ['image/gif', 'image/gif'],
  ['image/webp', 'image/webp'],
  ['audio/mpeg', 'audio/mpeg'],
  ['audio/ogg', 'audio/ogg'],
  ['video/mp4', 'video/mp4'],
  ['video/webm', 'video/webm'],
  ['application/pdf', 'application/pdf'],
  // Plain text carries its character set, UTF-8 when it names none.
  ['text/plain', 'text/plain;charset=utf-8'],
  // Upper and mixed case, surrounding spaces and parameters are no reason to refuse.
  ['IMAGE/PNG', 'image/png'],
  ['Image/Jpeg', 'image/jpeg'],
  [' image/png', 'image/png'],
  ['image/png ', 'image/png'],
  ['image/jpeg; name=a.jpg', 'image/jpeg'],
  ['text/plain; charset=utf-8', 'text/plain;charset=utf-8'],
  // Other names for the same formats come out in the list's spelling.
  ['image/jpg', 'image/jpeg'],
  ['audio/x-wav', 'audio/wav'],
];

afterEach(() => {
  vi.restoreAllMocks();
});

function captureObjectUrls(): Blob[] {
  const created: Blob[] = [];
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
    created.push(blob as Blob);
    return `blob:test/${created.length}`;
  });
  return created;
}

describe('blob types a browser reads as a list or cuts short', () => {
  it('the reference parser agrees with what the browsers did', () => {
    expect(browserDocumentType('image/gif,text/html')).toBe('text/html');
    expect(browserDocumentType('image/svg+xml x')).toBe('image/svg+xml');
    expect(browserDocumentType('image/svg+xml,')).toBe('image/svg+xml');
    expect(browserDocumentType('image/png')).toBe('image/png');
    expect(browserDocumentType('image/jpeg; name=a.jpg')).toBe('image/jpeg');
  });

  it.each(HOSTILE_TYPES)('does not call %j safe to open on its own', (type) => {
    // The Blob constructor keeps every one of these as written.
    expect(new Blob([], { type }).type).toBe(type.toLowerCase());
    expect(runsScript(browserDocumentType(type))).toBe(true);
    expect(isMimeTypeSafeForInlinePreview(type)).toBe(false);
  });

  it('the preview does not hand a sender-declared list type to a blob: URL', async () => {
    // What components/files/file-preview-modal.tsx does for an attachment
    // named photo.gif whose part says "Content-Type: image/gif,text/html"
    // (Stalwart returns that string as the part's JMAP type).
    const declared = 'image/gif,text/html';
    const effective = previewBlobType('photo.gif', declared, 'text/html');
    const typed = new Blob(['GIF89a<script>alert(document.domain)</script>'], { type: effective });
    const created: Blob[] = [];
    const original = URL.createObjectURL;
    URL.createObjectURL = (blob: Blob | MediaSource) => { created.push(blob as Blob); return 'blob:test'; };
    try {
      await imageBlobUrl(typed);
    } finally {
      URL.createObjectURL = original;
    }
    for (const blob of created) expect(runsScript(browserDocumentType(blob.type))).toBe(false);
    // "Open in new tab" is offered when this is true.
    expect(isMimeTypeSafeForInlinePreview(effective) && runsScript(browserDocumentType(effective))).toBe(false);
  });
});

describe('a Blob that gets a blob: URL carries the list\'s type or octet-stream', () => {
  it.each(NOT_ONE_LISTED_TYPE)('%j is not safe and becomes octet-stream', (type) => {
    expect(isMimeTypeSafeForInlinePreview(type)).toBe(false);
    expect(inertBlobType(type)).toBe('application/octet-stream');
    expect(toInertBlob(new Blob(['x'], { type })).type).toBe('application/octet-stream');
  });

  it('treats a missing type as octet-stream', () => {
    expect(isMimeTypeSafeForInlinePreview(undefined)).toBe(false);
    expect(inertBlobType(undefined)).toBe('application/octet-stream');
    expect(toInertBlob(new Blob(['x'])).type).toBe('application/octet-stream');
  });

  it.each(HONEST_TYPES)('keeps %j as %j', (type, expected) => {
    expect(isMimeTypeSafeForInlinePreview(type)).toBe(true);
    expect(inertBlobType(type)).toBe(expected);
    expect(toInertBlob(new Blob(['x'], { type })).type).toBe(expected);
  });

  it.each(HONEST_TYPES)('shows a %j image or file through an object URL typed %j', async (type, expected) => {
    const created = captureObjectUrls();
    await imageBlobUrl(new Blob(['x'], { type }));
    await imageBlobUrl(new Blob(['x']), type);
    expect(created.map((blob) => blob.type)).toEqual([expected, expected]);
  });

  it.each(SVG_SPELLINGS)('never mints an object URL typed as SVG for %j', async (type) => {
    expect(isMimeTypeSafeForInlinePreview(type)).toBe(false);
    expect(inertBlobType(type)).toBe('application/octet-stream');
    expect(toInertBlob(new Blob(['<svg/>'], { type })).type).toBe('application/octet-stream');
    const created = captureObjectUrls();
    for (const url of [await imageBlobUrl(new Blob(['<svg/>'], { type })), await imageBlobUrl(new Blob(['<svg/>']), type)]) {
      // A single SVG type is shown from a data: URL, whose document has an opaque origin.
      if (url.startsWith('data:')) expect(url.startsWith('data:image/svg+xml;base64,')).toBe(true);
    }
    for (const blob of created) {
      expect(blob.type).toBe('application/octet-stream');
      expect(browserDocumentType(blob.type)).not.toBe('image/svg+xml');
    }
  });

  it('keeps the very Blob when its type is already the list\'s spelling', () => {
    const png = new Blob(['x'], { type: 'image/png' });
    expect(toInertBlob(png)).toBe(png);
  });

  it('opens in a window of its own only a Blob typed exactly as the list spells it', () => {
    expect(isInlineSafeBlob(new Blob([], { type: 'image/png' }))).toBe(true);
    expect(isInlineSafeBlob(new Blob([], { type: 'application/pdf' }))).toBe(true);
    for (const type of ['image/gif,text/html', 'image/png; x=y', 'image/png ', 'image/jpg', 'image/svg+xml', 'text/html', '']) {
      expect(isInlineSafeBlob(new Blob([], { type }))).toBe(false);
    }
    for (const type of NOT_ONE_LISTED_TYPE) expect(isInlineSafeBlob(new Blob([], { type }))).toBe(false);
  });

  it.each([
    ['photo.gif', 'image/gif,text/html', 'image/gif,text/html', 'image/gif'],
    ['photo.gif', 'IMAGE/GIF, text/html', '', 'image/gif'],
    ['clip.mp4', 'video/mp4,text/html', 'video/mp4,text/html', 'video/mp4'],
    ['song.mp3', 'audio/mpeg, text/html', '', 'audio/mpeg'],
    ['photo', 'image/gif,text/html', 'image/gif,text/html', 'application/octet-stream'],
    ['photo', 'image/svg+xml x', '', 'application/octet-stream'],
    ['photo', 'image/x,application/xhtml+xml', '', 'application/octet-stream'],
    ['scan.pdf', 'application/pdf;,text/html', '', 'application/pdf'],
    ['scan', 'application/pdf;,text/html', '', 'application/octet-stream'],
    ['drawing.svg', 'image/svg+xml', 'image/svg+xml', 'image/svg+xml'],
    ['photo.jpg', 'image/jpeg; name=photo.jpg', '', 'image/jpeg'],
  ])('previewBlobType(%j, %j, %j) is %j', (name, declared, served, expected) => {
    expect(previewBlobType(name, declared, served)).toBe(expected);
  });
});

const UTF8 = 'text/plain;charset=utf-8';

// Plain text keeps the character set it names, in the list's own spelling.
// What the list doesn't know, and a charset parameter that is anything but
// one token with nothing else after the type, is read as UTF-8: never what
// the value would name.
const TEXT_TYPES: Array<[string, string]> = [
  ['text/plain; charset=utf-8', UTF8],
  ['text/plain;charset=utf-8', UTF8],
  ['TEXT/PLAIN; CHARSET=UTF-8', UTF8],
  ['text/plain; charset="utf-8"', UTF8],
  ['text/plain; charset=utf8', UTF8],
  ['text/plain;charset="ISO-8859-1"', 'text/plain;charset=windows-1252'],
  ['text/plain; charset=us-ascii', 'text/plain;charset=windows-1252'],
  ['text/plain; charset=windows-1252', 'text/plain;charset=windows-1252'],
  ['text/plain; charset=iso-8859-2', 'text/plain;charset=iso-8859-2'],
  ['text/plain; charset=ISO-8859-15', 'text/plain;charset=iso-8859-15'],
  ['text/plain; charset=iso-8859-9', 'text/plain;charset=windows-1254'],
  ['text/plain; charset=windows-1251', 'text/plain;charset=windows-1251'],
  ['text/plain; charset=KOI8-R', 'text/plain;charset=koi8-r'],
  ['text/plain; charset=Shift_JIS', 'text/plain;charset=shift_jis'],
  ['text/plain; charset=euc-jp', 'text/plain;charset=euc-jp'],
  ['text/plain; charset=ISO-2022-JP', 'text/plain;charset=iso-2022-jp'],
  ['text/plain; charset=gb2312', 'text/plain;charset=gbk'],
  ['text/plain; charset=GB18030', 'text/plain;charset=gb18030'],
  ['text/plain; charset=Big5', 'text/plain;charset=big5'],
  ['text/plain; charset=ks_c_5601-1987', 'text/plain;charset=euc-kr'],
  ['text/plain; charset=utf-16', 'text/plain;charset=utf-16le'],
  ['text/plain; charset=UTF-16BE', 'text/plain;charset=utf-16be'],
  [' text/plain ; charset = "koi8-u" ', 'text/plain;charset=koi8-u'],
  // No charset, an empty one, or one the list doesn't know.
  ['text/plain', UTF8],
  ['Text/Plain', UTF8],
  ['text/plain;', UTF8],
  ['text/plain; charset=', UTF8],
  ['text/plain; charset=""', UTF8],
  ['text/plain; charset=x-unknown', UTF8],
  ['text/plain; charset=iso-8859-12', UTF8],
  ['text/plain; format=flowed', UTF8],
  // UTF-7 never.
  ['text/plain; charset=utf-7', UTF8],
  ['text/plain; charset="UTF-7"', UTF8],
  ['text/plain; charset=x-utf-7', UTF8],
  // A value that isn't one token: a space, a semicolon, a quote in the middle.
  ['text/plain; charset=iso 8859-2', UTF8],
  ['text/plain; charset=iso-8859-2 x', UTF8],
  ['text/plain; charset="iso-8859-2;"', UTF8],
  ['text/plain; charset=iso-8859-2;', UTF8],
  ['text/plain; charset=iso-"8859-2"', UTF8],
  ['text/plain; charset="iso-8859-2', UTF8],
  ['text/plain; charset=iso-8859-2"', UTF8],
  ["text/plain; charset='iso-8859-2'", UTF8],
  // A second charset parameter, another parameter after it or before it.
  ['text/plain; charset=iso-8859-2; charset=iso-8859-2', UTF8],
  ['text/plain; charset=iso-8859-2; charset=utf-7', UTF8],
  ['text/plain; charset=iso-8859-2; format=flowed', UTF8],
  ['text/plain; format=flowed; charset=iso-8859-2', UTF8],
  // Not the charset parameter.
  ['text/plain; charset*=iso-8859-2', UTF8],
  ['text/plain; xcharset=iso-8859-2', UTF8],
  ['text/plain; name=iso-8859-2', UTF8],
];

// The strings a text/plain Blob may carry, one per character set on the list.
const TEXT_LIST_TYPES = [
  'utf-8', 'utf-16le', 'utf-16be', 'windows-1252', 'iso-8859-2', 'iso-8859-8-i', 'iso-8859-16', 'windows-874',
  'windows-1250', 'windows-1258', 'koi8-r', 'koi8-u', 'shift_jis', 'euc-jp', 'iso-2022-jp', 'gbk', 'gb18030',
  'big5', 'euc-kr',
].map((charset) => `text/plain;charset=${charset}`);

describe('plain text keeps its character set', () => {
  it.each(TEXT_TYPES)('types %j as %j', (declared, expected) => {
    expect(isMimeTypeSafeForInlinePreview(declared)).toBe(true);
    expect(inertBlobType(declared)).toBe(expected);
    // A real Blob, as the reader makes it from the declared type.
    const minted = toInertBlob(new Blob(['Grüße'], { type: declared }));
    expect(minted.type).toBe(expected);
    expect(isInlineSafeBlob(minted)).toBe(true);
    expect(isInlineSafeBlob(new Blob(['Grüße'], { type: expected }))).toBe(true);
  });

  it.each(TEXT_TYPES.filter(([declared, expected]) => declared.toLowerCase() !== expected))(
    'does not open a Blob typed %j as written in a window of its own',
    (declared) => {
      expect(isInlineSafeBlob(new Blob(['Grüße'], { type: declared }))).toBe(false);
    },
  );

  it.each(TEXT_TYPES)('shows %j through an object URL typed %j', async (declared, expected) => {
    const created = captureObjectUrls();
    await imageBlobUrl(new Blob(['x'], { type: declared }));
    await imageBlobUrl(new Blob(['x']), declared);
    expect(created.map((blob) => blob.type)).toEqual([expected, expected]);
  });

  it.each(TEXT_LIST_TYPES)('a Blob keeps %j as written, and it counts as on the list', (type) => {
    const blob = new Blob(['x'], { type });
    expect(blob.type).toBe(type);
    expect(blob.slice(0, 1, type).type).toBe(type);
    expect(isInlineSafeBlob(blob)).toBe(true);
    expect(inertBlobType(type)).toBe(type);
    expect(toInertBlob(blob)).toBe(blob);
  });

  it('counts no other text/plain spelling, and no other type with a parameter, as on the list', () => {
    for (const type of [
      'text/plain',
      'text/plain; charset=utf-8',
      'text/plain;charset="utf-8"',
      'text/plain;charset=utf8',
      'text/plain;charset=iso-8859-1',
      'text/plain;charset=utf-7',
      'text/plain;charset=utf-8;format=flowed',
      'text/plain;charset=utf-8 ',
      'text/plain;charset=x-unknown',
      'text/plain;format=flowed',
      'image/png;charset=utf-8',
      'application/pdf;charset=utf-8',
      'text/html;charset=utf-8',
    ]) {
      expect(isInlineSafeBlob(new Blob([], { type })), type).toBe(false);
    }
  });
});

// The Files app shows a stored file as an <img> on an object URL made from
// the file's FileNode `type` (stores/file-store.ts getImageUrl,
// components/files/file-preview-modal.tsx). Stalwart 0.16 stores any string
// with a slash as the type, so a file shared by another user can be typed
// `image/gif,text/html`. A browser reads a Blob type like a Content-Type
// header: after a comma the last value wins and the type ends at a space, so
// that object URL would be an HTML page on the webmail origin as soon as it
// is opened on its own ("Open image in new tab", a drag to the tab strip).
//
// Whatever type the helpers give a Blob must be one plain `type/subtype`
// that a browser shows as an image or downloads, never a document.

const GIF_THEN_HTML = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x3c, 0x68, 0x31, 0x3e]);

const HOSTILE_FILE_TYPES = [
  'image/gif,text/html',
  'image/gif, text/html',
  'IMAGE/GIF,TEXT/HTML',
  'image/x;charset=utf-8,text/html',
  'image/svg+xml x',
  'image/svg+xml,',
  'image/gif,image/svg+xml',
  'image/gif,application/xhtml+xml',
];

/** What a browser takes a Blob type for: the last comma-separated value, cut at the first space, `;` or `(`. */
function browserEssence(type: string): string {
  const last = type.split(',').map((part) => part.trim()).filter(Boolean).pop() ?? '';
  return last.split(/[\s;(]/, 1)[0].toLowerCase();
}

const DOCUMENT_TYPES = new Set(['text/html', 'application/xhtml+xml', 'image/svg+xml', 'text/xml', 'application/xml']);

describe('object URLs for stored files with a hostile type', () => {
  let minted: Blob[];

  beforeEach(() => {
    minted = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
      minted.push(blob as Blob);
      return `blob:test/${minted.length}`;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  for (const type of HOSTILE_FILE_TYPES) {
    it(`thumbnail of a file typed ${JSON.stringify(type)} is no document (file-store getImageUrl)`, async () => {
      // client.fetchBlob answers with the type it asked for; getImageUrl passes the node's type along.
      const fetched = new Blob([GIF_THEN_HTML], { type });
      const url = await imageBlobUrl(fetched, type);
      if (url.startsWith('data:')) {
        // The SVG path: a data: URL has an opaque origin, which is inert.
        expect(url.startsWith('data:image/svg+xml')).toBe(true);
        return;
      }
      expect(minted).toHaveLength(1);
      expect(minted[0].type).toMatch(/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/);
      expect(DOCUMENT_TYPES.has(browserEssence(minted[0].type))).toBe(false);
    });

    it(`preview of a file typed ${JSON.stringify(type)} is no document (file-preview-modal)`, async () => {
      const fetched = new Blob([GIF_THEN_HTML], { type });
      const effective = previewBlobType('holiday-photo.gif', type, fetched.type);
      const typed = fetched.type !== effective ? new Blob([fetched], { type: effective }) : fetched;
      const url = await imageBlobUrl(typed);
      if (url.startsWith('data:')) {
        expect(url.startsWith('data:image/svg+xml')).toBe(true);
        return;
      }
      expect(minted).toHaveLength(1);
      expect(minted[0].type).toMatch(/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/);
      expect(DOCUMENT_TYPES.has(browserEssence(minted[0].type))).toBe(false);
    });
  }
});
