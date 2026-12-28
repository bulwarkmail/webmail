// Roundcube "Elastic" skin recreation — full look and window arrangement.
//
// Colour tokens come from Roundcube's Elastic skin (skins/elastic/styles/colors.less,
// CC BY-SA 3.0):
//   accent      #37beff   font        #27353a   border  #dddddd
//   error       #ff5552   success     #41b849   warning #ffd452
//   task-menu   #2f3a3f (always dark, both modes)
//   list-select #ebf8ff   header-bg   #f4f4f4
// Dark mode mirrors @color-dark-* (background #21292c, header #2c373a,
// selection #374549, border #4d6066, text #ffffff / #c5d1d3).
//
// Text, buttons and control borders are adjusted slightly where the raw
// Elastic hues drop below WCAG AA (for example #006ca0 for light buttons and
// links instead of #37beff, and #768085 for light input borders).

import type { ThemeLayout } from './theme-layout';

export const roundcubeElasticLayout: ThemeLayout = {
  proInterface: false,
  topBar: false,
  statusBar: false,
  folderHeader: false,
  showFolderTotalCount: false,
  sidebarAccountSwitcher: false,
  mailLayout: 'split',
  emptyPane: true,
  paneSizes: { folders: 224, list: 344 },
  density: 'compact',
  listHeader: true,
  quickFilter: false,
  listColumns: false,
  cardLines: 2,
  showPreview: false,
  dateFormat: 'smart',
  hoverActions: [],
  toolbarPosition: 'top',
  showToolbarLabels: true,
  attachmentsBelow: false,
  selectionSummary: true,
  quickReplyEnabled: false,
};

export const roundcubeElasticCSS = `
:root {
  --color-border: #dddddd;
  --color-input: #768085;
  --color-ring: #006ca0;
  --color-background: #ffffff;
  --color-foreground: #27353a;
  --color-primary: #006ca0;
  --color-primary-foreground: #ffffff;
  --color-secondary: #f4f4f4;
  --color-secondary-foreground: #27353a;
  --color-muted: #f4f4f4;
  --color-muted-foreground: #546065;
  --color-accent: #e6f6ff;
  --color-accent-foreground: #005b87;
  --color-destructive: #c41d19;
  --color-destructive-foreground: #ffffff;
  --color-popover: #ffffff;
  --color-popover-foreground: #27353a;
  --color-sidebar: #ffffff;
  --color-sidebar-foreground: #27353a;
  --color-sidebar-border: #dddddd;
  --color-sidebar-accent: #ebf8ff;
  --color-sidebar-accent-foreground: #005b87;
  --color-card: #ffffff;
  --color-card-foreground: #27353a;
  --color-success: #24782b;
  --color-success-foreground: #ffffff;
  --color-warning: #8a5e00;
  --color-warning-foreground: #ffffff;
  --color-info: #006ca0;
  --color-info-foreground: #ffffff;
  --color-note: #fef8e0;
  --color-note-foreground: #27353a;
  --color-note-border: #e5cb6b;
  --color-selection: #ebf8ff;
  --color-selection-foreground: #005b87;
  --color-unread: #a37a00;
  --color-chart-1: #37beff;
  --color-chart-2: #41b849;
  --color-chart-3: #ffd452;
  --color-chart-4: #ff5552;
  --color-chart-5: #9b59b6;
  --font-size-base: 14px;
  --list-item-height: 40px;
  --radius-sm: 3px;
  --radius-md: 4px;
  --radius-lg: 4px;
  --radius-xl: 4px;
  --radius-2xl: 4px;
}

.dark {
  --color-border: #4d6066;
  --color-input: #8599a0;
  --color-ring: #37beff;
  --color-background: #21292c;
  --color-foreground: #f2f6f7;
  --color-primary: #37beff;
  --color-primary-foreground: #10181b;
  --color-secondary: #2c373a;
  --color-secondary-foreground: #f2f6f7;
  --color-muted: #2c373a;
  --color-muted-foreground: #b8c6ca;
  --color-accent: #374549;
  --color-accent-foreground: #6ed0ff;
  --color-destructive: #ff706d;
  --color-destructive-foreground: #10181b;
  --color-popover: #1b2225;
  --color-popover-foreground: #f2f6f7;
  --color-sidebar: #21292c;
  --color-sidebar-foreground: #f2f6f7;
  --color-sidebar-border: #4d6066;
  --color-sidebar-accent: #374549;
  --color-sidebar-accent-foreground: #6ed0ff;
  --color-card: #1d2528;
  --color-card-foreground: #f2f6f7;
  --color-success: #52cc5a;
  --color-success-foreground: #10181b;
  --color-warning: #ffd452;
  --color-warning-foreground: #10181b;
  --color-info: #37beff;
  --color-info-foreground: #10181b;
  --color-note: #322f1f;
  --color-note-foreground: #f2f6f7;
  --color-note-border: #766931;
  --color-selection: #374549;
  --color-selection-foreground: #6ed0ff;
  --color-unread: #ffd452;
  --color-chart-1: #37beff;
  --color-chart-2: #41b849;
  --color-chart-3: #ffd452;
  --color-chart-4: #ff5552;
  --color-chart-5: #b48ead;
}
`;

// Component-level rules built on Bulwark's stable data- hooks and ARIA roles.
export const roundcubeElasticSkin = `
body[data-theme-skin="builtin-roundcube-elastic"] {
  --rc-bar-h: 58px;
  --rc-rail: #2f3a3f;
  --rc-rail-hover: #45555c;
  --rc-header-bg: var(--color-secondary);
  --rc-menu-hover-bg: var(--color-primary);
  --rc-menu-hover-fg: #ffffff;
  --rc-pill-fg: #4b575c;
  --mv-canvas: var(--color-secondary);
  --mv-search-bg: var(--color-background);
  --mv-nav-hover: var(--color-accent);
  --mv-nav-selected: var(--color-selection);
  --mv-compose-bg: var(--color-primary);
  --mv-compose-fg: var(--color-primary-foreground);
  --mv-row-read: var(--color-background);
  --mv-row-unread: var(--color-background);
  font-family: Roboto, "Helvetica Neue", "Segoe UI", Arial, "Noto Sans", sans-serif;
}

.dark body[data-theme-skin="builtin-roundcube-elastic"] {
  --rc-menu-hover-bg: #006a9d;
  --rc-pill-fg: #d2dcde;
}

/* Elastic's 5.6em task column at a 14px base. Leave expanded rails alone. */
body[data-theme-skin="builtin-roundcube-elastic"] div:has(> [data-window-rail]) {
  background-color: var(--rc-rail);
  border: 0 !important;
}

body[data-theme-skin="builtin-roundcube-elastic"] div:has(> [data-window-rail] [data-rail-caption]) {
  width: 78px;
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-rail-list="top"]:has([data-rail-caption]) {
  width: 100%;
  gap: 0;
  padding: 0;
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-window-rail] :is(a, button) {
  color: white;
  border-radius: 0;
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-window-rail] :is(a, button):is(:hover, [aria-current="page"]) {
  background-color: var(--rc-rail-hover);
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-window-rail] [data-rail-caption] {
  flex-direction: column;
  width: 100%;
  height: var(--rc-bar-h);
  padding-inline: 3px;
  margin: 0;
  gap: 4px;
  font-weight: 400;
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-window-rail] [data-rail-caption] > svg {
  color: inherit;
  width: 22px;
  height: 22px;
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-rail-caption]::after {
  content: attr(data-rail-caption);
  max-width: 100%;
  font-size: .75rem;
  line-height: 1.15;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-window-rail] [data-rail-compose] {
  color: #61ceff;
  background-color: transparent;
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-rail-badge] {
  top: 3px;
  inset-inline-end: 8px;
  background-color: #37beff;
  color: #10181b;
}

/* Keep the one-pixel rule inside all three headers. */
body[data-theme-skin="builtin-roundcube-elastic"] :is([data-sidebar-head], [data-list-header], [data-app-bar], [data-viewer-top-toolbar]) {
  box-sizing: border-box;
  min-height: var(--rc-bar-h);
  height: var(--rc-bar-h);
  background-color: var(--rc-header-bg);
  border-bottom: 1px solid var(--color-border);
}

body[data-theme-skin="builtin-roundcube-elastic"] :is([data-sidebar-head], [data-viewer-top-toolbar]) > div {
  height: 100%;
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-composer-header] {
  background-color: var(--rc-header-bg);
  border-bottom: 1px solid var(--color-border);
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-mail-search-bar] > div:first-child {
  height: 42px;
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-list-header-name] {
  font-size: .9375rem;
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-viewer-top-toolbar] [data-button="ghost"] {
  flex-direction: column;
  height: 48px;
  min-width: 42px;
  padding: 4px 7px;
  gap: 3px;
  border-radius: 4px;
  color: var(--color-foreground);
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-viewer-top-toolbar] [data-button="ghost"] > svg {
  color: inherit;
  width: 19px;
  height: 19px;
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-viewer-top-toolbar] [data-button="ghost"]:hover {
  background-color: color-mix(in srgb, var(--color-foreground) 7%, transparent);
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-viewer-top-toolbar] [data-toolbar-label] {
  font-size: .75rem;
  font-weight: 400;
  line-height: 1.15;
}

body[data-theme-skin="builtin-roundcube-elastic"] :is([data-side-pane], [data-pane="list"], [data-reader-pane], [data-reader-scroll], [data-reader-empty]) {
  background-color: var(--color-background);
}

body[data-theme-skin="builtin-roundcube-elastic"] section:has([data-pane="list"]) {
  box-shadow: none;
}

body[data-theme-skin="builtin-roundcube-elastic"] :is([data-folder-row], [data-nav-row]) {
  min-height: 35px;
  margin-block: 0;
  border-radius: 0;
  font-size: .875rem;
  font-weight: 400;
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-pane="folders"] [data-folder-row] {
  margin-inline: 0;
  padding-inline-end: 12px;
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-folder-row][data-folder-role] svg {
  color: var(--color-muted-foreground);
}

body[data-theme-skin="builtin-roundcube-elastic"] :is([data-folder-row], [data-nav-row]):is([data-selected="true"], [aria-current]) {
  background-color: var(--color-selection);
  color: var(--color-foreground);
  font-weight: 600;
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-folder-row][data-selected="true"][data-folder-role] svg {
  color: var(--color-primary);
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-folder-counts]:has([data-folder-unread]) {
  justify-content: center;
  min-width: 1.6rem;
  padding: 0 .45rem;
  border-radius: .75rem;
  line-height: 1.2rem;
  background-color: #e4e8ea;
}

.dark body[data-theme-skin="builtin-roundcube-elastic"] [data-folder-counts]:has([data-folder-unread]) {
  background-color: #3f4e55;
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-folder-counts] [data-folder-unread] {
  color: var(--rc-pill-fg);
  font-size: .75rem;
  font-weight: 600;
  text-align: center;
}

/* A single divider per message, including the first row of a thread. */
body[data-theme-skin="builtin-roundcube-elastic"] [data-tour="email-list"] [role="presentation"]:has(> [data-menu-row]) {
  border: 0;
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-tour="email-list"] [data-menu-row] {
  border-radius: 0;
  border-bottom: 1px solid var(--color-border);
  box-shadow: none;
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-menu-row][data-unread]:not([aria-current="true"], [data-checked], [data-row-tinted], :hover) {
  background-color: var(--color-background);
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-tour="email-list"] [data-menu-row][aria-current="true"] {
  background-color: var(--color-selection);
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-card-line="sender"] {
  font-size: .8125rem;
  color: var(--color-muted-foreground);
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-card-subject] {
  color: var(--color-foreground);
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-unread="true"] :is([data-card-name], [data-card-subject]) {
  font-weight: 700;
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-card-unread] {
  background-color: var(--color-unread);
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-reader-subject] {
  border: 0;
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-reader-subject-text] {
  font-size: 1.125rem;
  font-weight: 600;
  letter-spacing: 0;
}

body[data-theme-skin="builtin-roundcube-elastic"] :is([data-sender-address], [data-mobile-sender-address], [data-conversation-sender-address], [data-message-recipients] button),
body[data-theme-skin="builtin-roundcube-elastic"] [data-reader-body]:not([data-reader-light]) [data-reader-plain] a {
  color: var(--color-primary);
}

/* ── Bootstrap-flat Elastic controls, switches and popup menus ── */

body[data-theme-skin="builtin-roundcube-elastic"] [data-button],
body[data-theme-skin="builtin-roundcube-elastic"] [data-field],
body[data-theme-skin="builtin-roundcube-elastic"] :is(input:not([type="checkbox"], [type="radio"], [type="range"]), select, textarea) {
  border-radius: 4px;
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-field]:not([aria-invalid="true"]) {
  border-color: var(--color-input);
}

body[data-theme-skin="builtin-roundcube-elastic"] [data-button="default"] {
  background-color: var(--color-primary);
  border: 0;
  color: var(--color-primary-foreground);
}

.dark body[data-theme-skin="builtin-roundcube-elastic"] [data-button="default"] {
  background-color: #006a9d;
  color: #ffffff;
}

.dark body[data-theme-skin="builtin-roundcube-elastic"] [data-button="default"]:hover {
  background-color: #0079b3;
}

body[data-theme-skin="builtin-roundcube-elastic"] [role="switch"] {
  background-color: #ced4da;
  border: 1px solid #9aa4ac;
}

body[data-theme-skin="builtin-roundcube-elastic"] [role="switch"] > span {
  background-color: #ffffff;
}

body[data-theme-skin="builtin-roundcube-elastic"] [role="switch"][aria-checked="true"] {
  background-color: var(--color-primary);
  border-color: var(--color-primary);
}

.dark body[data-theme-skin="builtin-roundcube-elastic"] [role="switch"] {
  background-color: #4d6066;
  border-color: #6b8087;
}

.dark body[data-theme-skin="builtin-roundcube-elastic"] [role="switch"] > span {
  background-color: #d2dcde;
}

.dark body[data-theme-skin="builtin-roundcube-elastic"] [role="switch"][aria-checked="true"] {
  background-color: #006a9d;
  border-color: #37beff;
}

body[data-theme-skin="builtin-roundcube-elastic"] [role="menu"] {
  border-radius: 4px;
  border: 1px solid var(--color-border);
}

body[data-theme-skin="builtin-roundcube-elastic"] [role="menu"] :is([role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]):is(:hover, :focus, :focus-visible) {
  background-color: var(--rc-menu-hover-bg);
  color: var(--rc-menu-hover-fg);
}

body[data-theme-skin="builtin-roundcube-elastic"] [role="menu"] :is([role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]):is(:hover, :focus, :focus-visible) svg {
  color: var(--rc-menu-hover-fg);
}

body[data-theme-skin="builtin-roundcube-elastic"] [role="dialog"] {
  border-radius: 4px;
}
`;
