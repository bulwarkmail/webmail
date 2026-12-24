import { BOOT_HINTS_KEY } from './keys';

/**
 * What the rail showed, for the next page load's skeleton: the apps and the
 * optional footer items whose presence depends on the server (capabilities,
 * admin rights, quota), which nothing else keeps across a reload. The boot
 * script turns it into `data-boot-rail` (lib/boot-skeleton/boot-script.ts).
 */
export type RailHint = 'calendar' | 'tasks' | 'contacts' | 'files' | 'add-app' | 'admin' | 'a11y' | 'quota';

const RAIL_HINTS: ReadonlySet<string> = new Set<RailHint>([
  'calendar', 'tasks', 'contacts', 'files', 'add-app', 'admin', 'a11y', 'quota',
]);

export function readRailHints(): RailHint[] | null {
  if (typeof window === 'undefined') return null;
  try {
    const parsed = JSON.parse(localStorage.getItem(BOOT_HINTS_KEY) || 'null');
    if (!parsed || typeof parsed !== 'object' || parsed.v !== 1 || !Array.isArray(parsed.rail)) return null;
    return (parsed.rail as unknown[]).filter((item): item is RailHint => typeof item === 'string' && RAIL_HINTS.has(item));
  } catch {
    return null;
  }
}

let lastWritten: string | null = null;

/** Replaces one part of the stored hints and keeps the others. */
function writeHints(patch: {
  rail?: string[];
  settings?: string[];
  pluginPages?: number;
  logo?: string;
  sidebar?: SidebarShape;
  mail?: MailViewShape;
  side?: SideStripShape;
}): void {
  let stored: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(localStorage.getItem(BOOT_HINTS_KEY) || 'null');
    if (parsed && typeof parsed === 'object' && parsed.v === 1) stored = parsed;
  } catch {
    /* corrupt or blocked: start over */
  }
  const value = JSON.stringify({ ...stored, ...patch, v: 1 });
  if (value === lastWritten) return;
  lastWritten = value;
  try {
    localStorage.setItem(BOOT_HINTS_KEY, value);
  } catch {
    /* storage full or blocked: the next skeleton draws its defaults */
  }
}

export function writeRailHints(items: RailHint[]): void {
  writeHints({ rail: ['mail', ...items] });
}

/**
 * How many plugin pages the rail listed after the apps (api.ui.setPages).
 * The boot script turns it into `data-boot-rail-plugins`, and the skeleton
 * draws as many entries where the plugins' own arrive.
 */
export function writePluginPageHints(count: number): void {
  writeHints({ pluginPages: count });
}

/**
 * The pages the settings nav listed for this account, which depend on its
 * capabilities and the admin's policy. The boot script turns it into
 * `data-boot-settings-tabs`.
 */
export function writeSettingsHints(tabs: string[]): void {
  writeHints({ settings: tabs });
}

/** The strip of icons at the window's end in the Pro shell: how many it has (0: no strip), and whether a panel stands beside it. */
export interface SideStripShape {
  buttons: number;
  panel: boolean;
}

/** The boot script turns it into `data-boot-side-strip` and `data-boot-side-panel`. */
export function writeSideStripHint(side: SideStripShape): void {
  writeHints({ side });
}

/** The stored hints, or null when there are none or they cannot be read. */
function readHints(): Record<string, unknown> | null {
  if (typeof window === 'undefined') return null;
  try {
    const parsed = JSON.parse(localStorage.getItem(BOOT_HINTS_KEY) || 'null');
    return parsed && typeof parsed === 'object' && parsed.v === 1 ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The logo the rail drew above its entries, as the address it loaded from
 * ('' for none). The boot script draws it in the skeleton's rail
 * (`data-boot-rail-logo`, `--boot-rail-logo`), and the rail keeps its place
 * until the configuration has loaded.
 */
export function writeLogoHint(url: string): void {
  writeHints({ logo: url });
}

export function readLogoHint(): string {
  const logo = readHints()?.logo;
  return typeof logo === 'string' ? logo : '';
}

/**
 * One line of the folder column: a section heading ('f' the first, 'h' one
 * under a rule, 's' an account's), or a folder or tag row ('r', 'R' the open
 * one), with its top and height in px from the column's top and how deep it
 * is indented.
 */
export type SidebarShapeRow = ['f' | 'h' | 's' | 'r' | 'R', number, number, number];

/**
 * Where the folder column drew its headings and rows, for the next page
 * load's skeleton. `k` names the interface layout and density they were
 * measured under: the boot script draws them only under the same ones.
 */
export interface SidebarShape {
  k: string;
  rows: SidebarShapeRow[];
}

/** The most lines a shape keeps: more than a tall window shows. */
export const SIDEBAR_SHAPE_ROWS = 80;

export function writeSidebarShape(shape: SidebarShape): void {
  writeHints({ sidebar: { k: shape.k, rows: shape.rows.slice(0, SIDEBAR_SHAPE_ROWS) } });
}

/**
 * The heights the mail page drew at one address, for a reload of that same
 * address: `list` is what stands between the list's toolbar and its first row
 * (filter chips, column headings); `reader` is the open message's subject
 * block, its sender block, what follows before the body (attachments,
 * notices) and what stands under the body (the reply and note fields). In px;
 * 0 for a part that was not there.
 */
export interface MailViewShape {
  /** The address: path and query, as the boot script reads them. */
  u: string;
  list?: number;
  reader?: [number, number, number, number];
}

/** The page's address as the hints name it. */
function viewAddress(): string {
  return window.location.pathname + window.location.search;
}

/**
 * Replaces one part of the mail view's shape for the address the page is at
 * now. The other part is kept only when it was measured at this address too.
 */
export function writeMailViewShape(patch: { list?: number; reader?: [number, number, number, number] }): void {
  if (typeof window === 'undefined') return;
  const u = viewAddress();
  const stored = readHints()?.mail as Partial<MailViewShape> | undefined;
  const kept = stored && typeof stored === 'object' && stored.u === u ? stored : {};
  writeHints({ mail: { ...kept, ...patch, u } });
}

/** The size variables the boot script sets from a MailViewShape. */
export const MAIL_VIEW_VARS = [
  '--boot-list-head',
  '--boot-reader-subject',
  '--boot-reader-sender',
  '--boot-reader-extra',
  '--boot-reader-tail',
] as const;

/**
 * Drops the reader's sizes from the page once the message they were measured
 * for is drawn: the next message that loads gets the skeleton's own heights.
 */
export function clearBootReaderSizes(): void {
  if (typeof document === 'undefined') return;
  for (const name of MAIL_VIEW_VARS.slice(1)) document.documentElement.style.removeProperty(name);
}

/** For tests. */
export function resetRailHintsMemo(): void {
  lastWritten = null;
}
