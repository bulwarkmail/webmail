import { BLANK_RUN, displayText, stripBidiControls } from "@/lib/bidi";

const MIME_TYPE_LABELS: Record<string, string> = {
  'application/pdf': 'Document.pdf',
  'application/zip': 'Archive.zip',
  'application/x-zip-compressed': 'Archive.zip',
  'application/gzip': 'Archive.gz',
  'application/x-rar-compressed': 'Archive.rar',
  'application/x-7z-compressed': 'Archive.7z',
  'application/msword': 'Document.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Document.docx',
  'application/vnd.ms-excel': 'Spreadsheet.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Spreadsheet.xlsx',
  'application/vnd.ms-powerpoint': 'Presentation.ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'Presentation.pptx',
  'text/plain': 'Text.txt',
  'text/html': 'Document.html',
  'text/csv': 'Data.csv',
  'application/json': 'Data.json',
  'application/xml': 'Data.xml',
  'application/octet-stream': 'Attachment',
  'message/rfc822': 'Email.eml',
};

/**
 * The name the reader shows for a part that has none, from its type: the
 * original message a bounce carries reads "Email.eml". A forward sends such
 * a part under this name, so the recipient sees what the sender saw.
 */
export function unnamedAttachmentName(mimeType?: string | null): string {
  if (mimeType) {
    const label = MIME_TYPE_LABELS[mimeType.toLowerCase()];
    if (label) return label;
    const sub = mimeType.split('/')[1];
    if (sub) {
      const clean = sub.replace(/^x-/, '').replace(/^vnd\./, '');
      return `Attachment.${clean}`;
    }
  }
  return 'Attachment';
}

/**
 * A file name as shown: without directional controls, which would show
 * `report‮fdp.exe` as `reportexe.pdf`, without characters nobody can see,
 * and with a run of blanks as one space, which would push the extension out
 * of sight. The download name is cleaned separately.
 */
export function shownFileName(name: string): string {
  return displayText(stripBidiControls(name)).replace(BLANK_RUN, ' ');
}

export function getAttachmentDisplayName(name: string | null | undefined, mimeType?: string | null): string {
  if (name) return shownFileName(name);
  return unnamedAttachmentName(mimeType);
}

/**
 * Splits a file name so the extension can stay visible while the rest is
 * cut short: "prototype-v3.png" → ["prototype-v3", ".png"]. Names without a
 * short extension come back whole.
 */
export function splitFileName(name: string): [stem: string, ext: string] {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || name.length - dot > 8) return [name, ""];
  return [name.slice(0, dot), name.slice(dot)];
}

/**
 * A file name split before its extension, for renaming without changing the
 * type: "report.pdf" → ["report", ".pdf"], "archive.tar.gz" → ["archive.tar", ".gz"].
 * A name with no extension ("README", ".bashrc", "name.") comes back whole.
 */
export function splitAttachmentName(name: string): [stem: string, ext: string] {
  const dot = name.lastIndexOf('.');
  if (dot > 0 && dot < name.length - 1) return [name.slice(0, dot), name.slice(dot)];
  return [name, ''];
}
