/**
 * Which choices the file drop overlay offers, with nothing of React or the DOM in it.
 *
 * Two main choices everywhere: attach to a new message, upload to Files. An open composer
 * comes first, and a file the app knows (.ics, .vcf, .eml) adds its own. Never more than
 * four, so the zones stay big enough to hit with a drag.
 *
 * During a drag the browser shows only how many files there are and their MIME types,
 * never names or sizes (Chromium's protected drag data). So kinds come from the type
 * then, from the name once dropped, and a size limit is shown on the zone rather than
 * checked against files nobody can measure yet.
 */

import { kindForFile, type HandoffKind } from '@/lib/launch-handoff';

export type FileDropZoneId = 'attach-here' | 'insert-inline' | 'new-message' | 'upload' | 'calendar' | 'contacts' | 'open-eml' | 'import-eml';

/** `csv`: a contacts import on the Contacts screen (Outlook, Google), anything else elsewhere. */
export type DroppedKind = Exclude<HandoffKind, 'compose'> | 'image' | 'csv' | 'other';

export interface DropFiles {
  /** Unknown during a drag in some browsers (Safari gives no items). */
  count: number | null;
  /** One per file, when known. */
  kinds: DroppedKind[] | null;
  /** Known only once the files are in hand. */
  bytes: number | null;
}

export interface DropPlace {
  /** A composer is on screen and takes files. */
  composer: boolean;
  /** Its rich text editor can take pictures into the text. */
  inlineImages: boolean;
  /** A pop-out window: only its own composer, nothing that needs the main window. */
  popout: boolean;
  /** Files is on for this account and its server has it. */
  files: boolean;
  /** On the Files screen, the folder in view, when files can go there. */
  filesFolder: string | null;
  /**
   * The Files screen is on view and takes files where it is. With no composer open a drop
   * there uploads to the folder in view (or the folder row it lands on) without asking,
   * as Explorer and Finder do; the choices are for the other screens.
   */
  onFiles?: boolean;
  calendar: boolean;
  contacts: boolean;
  /** The Contacts screen is open: a CSV dropped there is a contacts import. */
  contactsScreen?: boolean;
  /** On the mail screen, a real folder in view that takes new messages. */
  importFolder: string | null;
  /** No connection to the mail server. */
  offline: boolean;
  /** Offline mode keeps a draft and its files until the connection is back. */
  keepsOffline: boolean;
  /** 0: the server says nothing. */
  maxUploadBytes: number;
  maxMessageBytes: number;
  /** A plugin may take what is too large to mail and put a link in the message (Nextcloud). */
  largeFilesElsewhere?: boolean;
}

export type FileDropNote =
  | { key: 'note_limit_message'; size: number }
  | { key: 'note_limit_file'; size: number }
  | { key: 'note_kept_offline' }
  | { key: 'note_needs_connection' };

export interface FileDropZone {
  id: FileDropZoneId;
  /** Calendar and contacts: several files, all added in one import ("Add all to calendar"). */
  several?: boolean;
  /** Names the folder for `upload` on the Files screen and for `import-eml`. */
  folder?: string;
  note?: FileDropNote;
  /** Shown, with the note saying why, and takes no drop. */
  disabled?: boolean;
}

export const MAX_ZONES = 4;

/** What a dragged item's MIME type says. Empty or anything else: no special choice. */
/** What a mail can show in its text. Not SVG: it can carry script, and mail clients drop it. */
const INLINE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const INLINE_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
/** Windows names .csv after Excel when Excel is installed. */
const CSV_TYPES = new Set(['text/csv', 'application/csv', 'text/comma-separated-values', 'application/vnd.ms-excel']);

function dropped(kind: HandoffKind | null): DroppedKind {
  return kind && kind !== 'compose' ? kind : 'other';
}

export function kindForType(type: string): DroppedKind {
  if (INLINE_IMAGE_TYPES.has(type.toLowerCase())) return 'image';
  if (CSV_TYPES.has(type.toLowerCase())) return 'csv';
  return dropped(kindForFile({ name: '', type }));
}

export function kindForName(file: { name: string; type?: string }): DroppedKind {
  const dot = file.name.lastIndexOf('.');
  const extension = dot >= 0 ? file.name.slice(dot).toLowerCase() : '';
  if (INLINE_IMAGE_TYPES.has((file.type ?? '').toLowerCase()) || INLINE_IMAGE_EXTENSIONS.has(extension)) return 'image';
  if (extension === '.csv') return 'csv';
  return dropped(kindForFile(file));
}

/** The one kind every file shares, or null for a mix or for none known. */
export function sharedKind(files: DropFiles): DroppedKind | null {
  if (!files.kinds || files.kinds.length === 0) return null;
  const [first] = files.kinds;
  return files.kinds.every((kind) => kind === first) ? first : null;
}

function mailNote(place: DropPlace): Pick<FileDropZone, 'note' | 'disabled'> {
  if (place.offline && !place.keepsOffline) return { note: { key: 'note_needs_connection' }, disabled: true };
  if (place.offline) return { note: { key: 'note_kept_offline' } };
  return place.maxMessageBytes > 0 && !place.largeFilesElsewhere ? { note: { key: 'note_limit_message', size: place.maxMessageBytes } } : {};
}

function serverOnly(place: DropPlace, zone: FileDropZone): FileDropZone {
  return place.offline ? { ...zone, note: { key: 'note_needs_connection' }, disabled: true } : zone;
}

/** The zones for these files here, in the order they're shown. */
export function fileDropZones(files: DropFiles, place: DropPlace): FileDropZone[] {
  const kind = sharedKind(files);
  const one = files.count === 1;
  // Files dropped or pasted on the Files screen go up into the folder in view, no question.
  if (filesTakeDropsAsIs(place)) {
    const note: FileDropNote | undefined = place.maxUploadBytes > 0 ? { key: 'note_limit_file', size: place.maxUploadBytes } : undefined;
    return [serverOnly(place, { id: 'upload', ...(place.filesFolder ? { folder: place.filesFolder } : {}), ...(note ? { note } : {}) })];
  }
  const main: FileDropZone[] = [];
  if (place.composer) main.push({ id: 'attach-here', ...mailNote(place) });
  if (!place.popout) main.push({ id: 'new-message', ...mailNote(place) });
  if (!place.popout && place.files) {
    const note: FileDropNote | undefined = place.maxUploadBytes > 0 ? { key: 'note_limit_file', size: place.maxUploadBytes } : undefined;
    main.push(serverOnly(place, { id: 'upload', ...(place.filesFolder ? { folder: place.filesFolder } : {}), ...(note ? { note } : {}) }));
  }

  // What this kind of file is for, best first. Not in a pop-out: each opens on its own page.
  const special: FileDropZone[] = [];
  // Pictures into the text, as pasting them does: also in a pop-out, it's that composer's own.
  if (kind === 'image' && place.composer && place.inlineImages) special.push({ id: 'insert-inline' });
  if (!place.popout) {
    if (kind === 'eml' && one) special.push({ id: 'open-eml' });
    if (kind === 'eml' && place.importFolder) special.push(serverOnly(place, { id: 'import-eml', folder: place.importFolder }));
    // Several at once go into one import list (pim-p2-10).
    if (kind === 'calendar' && place.calendar) special.push({ id: 'calendar', ...(one || files.count === null ? {} : { several: true }) });
    if (kind === 'contacts' && place.contacts) special.push({ id: 'contacts', ...(one || files.count === null ? {} : { several: true }) });
    if (kind === 'csv' && one && place.contacts && place.contactsScreen) special.push({ id: 'contacts' });
  }

  const room = Math.max(0, MAX_ZONES - main.length);
  const kept = special.slice(0, room);
  const attachHere = main.filter((zone) => zone.id === 'attach-here');
  const rest = main.filter((zone) => zone.id !== 'attach-here');
  return [...attachHere, ...kept, ...rest];
}

/** The Files screen takes a drop as it is: on view, a folder that takes files, no composer open, not a pop-out. */
export function filesTakeDropsAsIs(place: Pick<DropPlace, 'onFiles' | 'composer' | 'popout' | 'files'>): boolean {
  return !!place.onFiles && place.files && !place.composer && !place.popout;
}

/** What the files may still do, once they're in hand: those too big for the zone stay out. */
export function filesWithinLimits(
  zone: FileDropZoneId,
  files: readonly File[],
  place: Pick<DropPlace, 'maxUploadBytes' | 'maxMessageBytes' | 'largeFilesElsewhere'>,
): { fitting: File[]; tooLarge: File[]; overMessage: boolean } {
  // The composer asks the plugin, and refuses what it doesn't take.
  if (place.largeFilesElsewhere && (zone === 'attach-here' || zone === 'new-message')) {
    return { fitting: [...files], tooLarge: [], overMessage: false };
  }
  const perFile = place.maxUploadBytes;
  const fitting = perFile > 0 ? files.filter((file) => file.size <= perFile) : [...files];
  const tooLarge = files.filter((file) => !fitting.includes(file));
  const mail = zone === 'attach-here' || zone === 'new-message' || zone === 'insert-inline';
  const total = fitting.reduce((sum, file) => sum + file.size, 0);
  const overMessage = mail && place.maxMessageBytes > 0 && total > place.maxMessageBytes;
  return { fitting: overMessage ? [] : fitting, tooLarge, overMessage };
}

/** The zone a keyboard user lands on: the asked-for one if it's there and usable, else the first usable. */
export function defaultZone(zones: readonly FileDropZone[], preferred?: FileDropZoneId): FileDropZone | undefined {
  const usable = zones.filter((zone) => !zone.disabled);
  return usable.find((zone) => zone.id === preferred) ?? usable[0];
}
