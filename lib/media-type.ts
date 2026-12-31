/** What Stalwart stores for content without a usable media type. */
export const OCTET_STREAM = 'application/octet-stream';

// RFC 6838 restricted-name: a letter or digit, then at most 126 more from a
// small set.
const RESTRICTED_NAME = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}$/;

/**
 * The essence of a media type: `top/sub` in lowercase, without parameters
 * ("Text/Plain; charset=utf-8" becomes "text/plain"), or
 * application/octet-stream when there is none. Stalwart refuses any other
 * FileNode media type (`is_valid_media_type`, types/src/media_type/mod.rs).
 */
export function mediaTypeEssence(value: string | null | undefined): string {
  const essence = (value ?? '').split(';', 1)[0].replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '');
  const slash = essence.indexOf('/');
  if (slash < 0) return OCTET_STREAM;
  const top = essence.slice(0, slash);
  const sub = essence.slice(slash + 1);
  return RESTRICTED_NAME.test(top) && RESTRICTED_NAME.test(sub) ? essence.toLowerCase() : OCTET_STREAM;
}

const OOXML = 'application/vnd.openxmlformats-officedocument';
const ODF = 'application/vnd.oasis.opendocument';

/**
 * Types by file extension, for files the browser has none for: it only knows
 * its own short list and what the computer has registered. Nothing a browser
 * would run (HTML, SVG, scripts, XML), and no extension that stands for
 * several formats. Formats without a registered type (.rvt, .skp, .3dm) are
 * not listed.
 */
const TYPE_BY_EXTENSION = new Map(Object.entries({
  dwg: 'image/vnd.dwg', dxf: 'image/vnd.dxf', dwf: 'model/vnd.dwf', step: 'model/step', stp: 'model/step',
  ifc: 'application/p21', iges: 'model/iges', igs: 'model/iges', stl: 'model/stl', obj: 'model/obj', '3mf': 'model/3mf',
  gltf: 'model/gltf+json', glb: 'model/gltf-binary',
  pdf: 'application/pdf', rtf: 'application/rtf', epub: 'application/epub+zip',
  doc: 'application/msword', docx: `${OOXML}.wordprocessingml.document`, dotx: `${OOXML}.wordprocessingml.template`,
  docm: 'application/vnd.ms-word.document.macroEnabled.12',
  xls: 'application/vnd.ms-excel', xlsx: `${OOXML}.spreadsheetml.sheet`, xltx: `${OOXML}.spreadsheetml.template`,
  xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12', xlsb: 'application/vnd.ms-excel.sheet.binary.macroEnabled.12',
  ppt: 'application/vnd.ms-powerpoint', pptx: `${OOXML}.presentationml.presentation`, ppsx: `${OOXML}.presentationml.slideshow`,
  pptm: 'application/vnd.ms-powerpoint.presentation.macroEnabled.12',
  vsd: 'application/vnd.visio', mpp: 'application/vnd.ms-project',
  pages: 'application/vnd.apple.pages', numbers: 'application/vnd.apple.numbers',
  odt: `${ODF}.text`, ott: `${ODF}.text-template`, ods: `${ODF}.spreadsheet`, ots: `${ODF}.spreadsheet-template`,
  odp: `${ODF}.presentation`, otp: `${ODF}.presentation-template`, odg: `${ODF}.graphics`, odf: `${ODF}.formula`,
  zip: 'application/zip', '7z': 'application/x-7z-compressed', rar: 'application/vnd.rar', tar: 'application/x-tar',
  gz: 'application/gzip', tgz: 'application/gzip', bz2: 'application/x-bzip2', xz: 'application/x-xz', zst: 'application/zstd',
  eml: 'message/rfc822', msg: 'application/vnd.ms-outlook', mbox: 'application/mbox', ics: 'text/calendar', vcf: 'text/vcard',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  bmp: 'image/bmp', ico: 'image/vnd.microsoft.icon', tif: 'image/tiff', tiff: 'image/tiff', heic: 'image/heic',
  heif: 'image/heif', psd: 'image/vnd.adobe.photoshop',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg',
  flac: 'audio/flac', wav: 'audio/wav', wma: 'audio/x-ms-wma',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime', avi: 'video/x-msvideo',
  mkv: 'video/x-matroska', wmv: 'video/x-ms-wmv', mpg: 'video/mpeg', mpeg: 'video/mpeg', '3gp': 'video/3gpp',
  txt: 'text/plain', log: 'text/plain', md: 'text/markdown', csv: 'text/csv', tsv: 'text/tab-separated-values',
  json: 'application/json', yaml: 'application/yaml', yml: 'application/yaml',
}));

/**
 * The file with the type its extension stands for when the browser gave it
 * none; the same file when it has a type or the extension says nothing. A new
 * File has no webkitRelativePath: read that from the original.
 */
export function withTypeFromName(file: File): File {
  if (file.type) return file;
  const dot = file.name.lastIndexOf('.');
  const type = dot > 0 ? TYPE_BY_EXTENSION.get(file.name.slice(dot + 1).toLowerCase()) : undefined;
  return type ? new File([file], file.name, { type, lastModified: file.lastModified }) : file;
}
