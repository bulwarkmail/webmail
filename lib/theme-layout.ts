import type { SettingsState } from '@/stores/settings-state';
import { isDensity } from '@/lib/density';
import { isFolderModes } from '@/lib/folder-modes';
import { isHoverEntryList } from '@/lib/hover-actions';
import { sanitizeSortLevels } from '@/lib/message-list-order';
import { areTableColumns } from '@/lib/table-columns';

/**
 * What the `layout` block of a theme's manifest may set: how the mail is laid out, the
 * keys, and how a list starts. By the names of the settings, each with the check its value
 * has to pass. Nothing about privacy, security, the network, sync, or where deleted mail
 * goes belongs here: a theme is a look.
 */
const LAYOUT_CHECKS = {
  proInterface: isBoolean,
  mailLayout: oneOf('split', 'horizontal', 'wide', 'focus'),
  density: isDensity,
  listColumns: isBoolean,
  tableColumns: areTableColumns,
  cardLines: oneOf(0, 2, 3),
  desktopClicks: isBoolean,
  hoverActions: (value: unknown) => Array.isArray(value) && isHoverEntryList(value),
  listHeader: isBoolean,
  listHeaderActions: isBoolean,
  quickFilter: isBoolean,
  showPreview: isBoolean,
  dateFormat: oneOf('smart', 'relative', 'full'),
  groupListByDate: isBoolean,
  disableThreading: isBoolean,
  showConversationInReader: isBoolean,
  messageListOrder: isSortOrder,
  messageListOrderScope: oneOf('inbox', 'all'),
  markAsReadDelay: (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= -1 && value <= 60_000,
  topBar: isBoolean,
  statusBar: isBoolean,
  hideSingleTab: isBoolean,
  folderHeader: isBoolean,
  folderModes: isFolderModes,
  railFolded: isBoolean,
  railSettingsWithApps: isBoolean,
  iconStyle: oneOf('outline', 'filled'),
  showFolderTotalCount: isBoolean,
  sidebarAccountSwitcher: isBoolean,
  showTasksApp: isBoolean,
  toolbarPosition: oneOf('top', 'below-subject', 'header'),
  showToolbarLabels: isBoolean,
  paneSizes: isPaneSizes,
  emptyPane: isBoolean,
  attachmentsBelow: isBoolean,
  messageMenuIcons: isBoolean,
  selectionSummary: isBoolean,
  quickReplyEnabled: isBoolean,
  replyUnderMessage: isBoolean,
  composeInWindow: isBoolean,
  composeFullArea: isBoolean,
  composerSendFooter: isBoolean,
  keySet: oneOf('bulwark', 'thunderbird'),
} satisfies Partial<Record<keyof SettingsState, (value: unknown) => boolean>>;

export type LayoutSettingKey = keyof typeof LAYOUT_CHECKS;
export type ThemeLayout = Partial<Pick<SettingsState, LayoutSettingKey>>;
/** The user's own values of what is covered: a theme's settings, and the interface layout under tabs (stores/settings-layer.ts). */
export type OwnLayout = ThemeLayout & Partial<Pick<SettingsState, 'interfaceLayout'>>;

export const LAYOUT_SETTING_KEYS = Object.keys(LAYOUT_CHECKS) as LayoutSettingKey[];

export const isLayoutSetting = (key: string): key is LayoutSettingKey => Object.prototype.hasOwnProperty.call(LAYOUT_CHECKS, key);

function isBoolean(value: unknown): boolean {
  return typeof value === 'boolean';
}

function oneOf(...values: readonly unknown[]): (value: unknown) => boolean {
  return (value) => values.includes(value);
}

function isPaneSizes(value: unknown): boolean {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.entries(value)
    .every(([key, size]) => ['folders', 'list', 'listHeight'].includes(key) && typeof size === 'number' && size >= 100 && size <= 800);
}

function isSortOrder(value: unknown): boolean {
  return Array.isArray(value) && value.length <= 5 && sanitizeSortLevels(value).length === value.length;
}

/** The part of a manifest's `layout` block this version knows, and what it leaves out. */
export function readThemeLayout(value: unknown): { layout: ThemeLayout | undefined; warnings: string[] } {
  if (value === undefined) return { layout: undefined, warnings: [] };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { layout: undefined, warnings: ['Ignored "layout": it must be an object'] };
  const layout: Record<string, unknown> = {};
  const warnings: string[] = [];
  for (const [key, entry] of Object.entries(value)) {
    if (!isLayoutSetting(key)) warnings.push(`Ignored "layout.${key.slice(0, 60)}": a theme can't set it in this version`);
    else if (!LAYOUT_CHECKS[key](entry)) warnings.push(`Ignored "layout.${key}": not a value it can have`);
    else layout[key] = entry;
  }
  return { layout: Object.keys(layout).length > 0 ? (layout as ThemeLayout) : undefined, warnings };
}

/** What a theme changes besides colours, in the words of its card (settings.themes.part). */
const PARTS = {
  tabs: ['proInterface', 'hideSingleTab'],
  layout: ['mailLayout', 'topBar', 'statusBar', 'folderHeader', 'folderModes', 'railFolded', 'railSettingsWithApps', 'iconStyle', 'listHeader', 'listHeaderActions', 'quickFilter', 'toolbarPosition', 'showToolbarLabels', 'attachmentsBelow', 'emptyPane', 'paneSizes', 'sidebarAccountSwitcher', 'showTasksApp', 'showFolderTotalCount', 'messageMenuIcons', 'selectionSummary'],
  list: ['listColumns', 'tableColumns', 'cardLines', 'showPreview', 'dateFormat', 'hoverActions', 'groupListByDate', 'disableThreading', 'messageListOrder', 'messageListOrderScope', 'desktopClicks'],
  spacing: ['density'],
  reading: ['showConversationInReader', 'markAsReadDelay', 'quickReplyEnabled'],
  writing: ['composeInWindow', 'composeFullArea', 'composerSendFooter', 'replyUnderMessage'],
  keys: ['keySet'],
} satisfies Record<string, LayoutSettingKey[]>;

export type ThemePart = keyof typeof PARTS;

export function themeParts(layout: ThemeLayout | undefined): ThemePart[] {
  return (Object.keys(PARTS) as ThemePart[]).filter((part) => PARTS[part].some((key) => layout?.[key as LayoutSettingKey] !== undefined));
}
