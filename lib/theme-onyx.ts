// "Onyx" - a neutral theme without a brand hue. Dark is black and graphite:
// the panes around the mail sit on the darkest ground, read mail one step
// above it, and unread mail and the bars over a list are raised to graphite,
// so what is new is the lightest thing on the screen. Light is the same
// order in white and greys. The primary action is the text colour itself:
// white on black in dark, black on white in light.
//
// --color-onyx-raised, --color-onyx-read and --color-onyx-field are the
// theme's own: the raised surface, the ground of a read row and the fill of
// the search field. The skin draws with them, so it needs no rule per mode.

export const onyxCSS = `
:root {
  --color-background: #ffffff;
  --color-foreground: #1f1f1f;
  --color-card: #ffffff;
  --color-card-foreground: #1f1f1f;
  --color-popover: #ffffff;
  --color-popover-foreground: #1f1f1f;
  --color-secondary: #f0f0f0;
  --color-secondary-foreground: #1f1f1f;
  --color-muted: #f0f0f0;
  --color-muted-foreground: #5e5e5e;
  --color-accent: #e3e3e3;
  --color-accent-foreground: #1f1f1f;
  --color-sidebar: #f3f3f3;
  --color-sidebar-foreground: #1f1f1f;
  --color-sidebar-border: #e0e0e0;
  --color-sidebar-accent: #d9d9d9;
  --color-sidebar-accent-foreground: #1f1f1f;
  --color-selection: #e3e3e3;
  --color-selection-foreground: #1f1f1f;
  --color-border: #e0e0e0;
  --color-input: #8f8f8f;
  --color-ring: #1f1f1f;
  --color-primary: #1f1f1f;
  --color-primary-foreground: #ffffff;
  --color-unread: #1f1f1f;
  --color-destructive: #b3261e;
  --color-destructive-foreground: #ffffff;
  --color-success: #146c2e;
  --color-success-foreground: #ffffff;
  --color-warning: #8a5d00;
  --color-warning-foreground: #ffffff;
  --color-info: #0b57d0;
  --color-info-foreground: #ffffff;
  --color-chart-1: #0b57d0;
  --color-chart-2: #146c2e;
  --color-chart-3: #b06000;
  --color-chart-4: #b3261e;
  --color-chart-5: #6f4bb8;
  --color-onyx-raised: #ffffff;
  --color-onyx-read: #f5f5f5;
  --color-onyx-field: #e9e9e9;
}

.dark {
  --color-background: #161616;
  --color-foreground: #f1f1f1;
  --color-card: #1f1f1f;
  --color-card-foreground: #f1f1f1;
  --color-popover: #2c2c2c;
  --color-popover-foreground: #f1f1f1;
  --color-secondary: #303030;
  --color-secondary-foreground: #f1f1f1;
  /* One step above the raised surface, so the row under the pointer is the
     lightest in the list. */
  --color-muted: #303030;
  --color-muted-foreground: #b8b8b8;
  /* A step above popover and muted, so hover and selection show in menus. */
  --color-accent: #3d3d3d;
  --color-accent-foreground: #ffffff;
  --color-sidebar: #111111;
  --color-sidebar-foreground: #f1f1f1;
  --color-sidebar-border: #2c2c2c;
  --color-sidebar-accent: #585858;
  --color-sidebar-accent-foreground: #ffffff;
  --color-selection: #585858;
  --color-selection-foreground: #ffffff;
  --color-border: #3a3a3a;
  --color-input: #7a7a7a;
  --color-ring: #e3e3e3;
  --color-primary: #f1f1f1;
  --color-primary-foreground: #161616;
  --color-unread: #f1f1f1;
  --color-destructive: #f2b8b5;
  --color-destructive-foreground: #161616;
  --color-success: #6dd58c;
  --color-success-foreground: #161616;
  --color-warning: #fdd663;
  --color-warning-foreground: #161616;
  --color-info: #a8c7fa;
  --color-info-foreground: #161616;
  --color-chart-1: #a8c7fa;
  --color-chart-2: #6dd58c;
  --color-chart-3: #fdd663;
  --color-chart-4: #f2b8b5;
  --color-chart-5: #d0bcff;
  --color-onyx-raised: #2c2c2c;
  --color-onyx-read: #161616;
  --color-onyx-field: #464646;
}
`;

// Component-level rules the tokens cannot express. Every rule draws with a
// token, so one rule serves both modes.
export const onyxSkin = `
/* ── Mountain View takes its surfaces from the primary colour, which here is
   the text colour: name them. Set on <body>, so they reach everything the
   layout draws. ── */
body[data-theme-skin="builtin-onyx"] {
  --mv-canvas: var(--color-sidebar);
  --mv-search-bg: var(--color-onyx-field);
  --mv-nav-hover: color-mix(in srgb, var(--color-foreground) 9%, var(--color-sidebar));
  --mv-nav-selected: var(--color-sidebar-accent);
  --mv-compose-bg: var(--color-primary);
  --mv-compose-fg: var(--color-primary-foreground);
  --mv-row-read: var(--color-onyx-read);
  --mv-row-unread: var(--color-onyx-raised);
}

/* ── The panes around the mail (app rail, folder pane, the side panes of
   settings, contacts, files and calendar) sit on the darkest ground. ── */
body[data-theme-skin="builtin-onyx"] .w-14.bg-secondary,
body[data-theme-skin="builtin-onyx"] .border-e.bg-secondary,
body[data-theme-skin="builtin-onyx"] .flex-col.h-full.bg-secondary {
  background-color: var(--color-sidebar);
}

/* ── Message list: read mail recedes, unread mail is raised (Mountain View
   takes both from the variables above). A tinted row (tag or account colour),
   the open one, a ticked one and the one under the pointer keep the colours
   the app gives them. ── */
body[data-theme-skin="builtin-onyx"] [data-tour="email-list"] [data-menu-row][data-unread="false"].bg-background:not([data-mv-row]):not([data-mv-mobile-row]):not([data-checked]):not(:hover) {
  background-color: var(--color-onyx-read);
}

body[data-theme-skin="builtin-onyx"] [data-tour="email-list"] [data-menu-row][data-unread="true"].bg-accent\\/30:not([aria-current="true"]):not([data-checked]):not(:hover) {
  background-color: var(--color-onyx-raised);
}

/* The bars over a Mountain View list are raised with the unread mail. */
body[data-theme-skin="builtin-onyx"] :is([data-mv-list-toolbar], [data-mv-list-section]) {
  background-color: var(--color-onyx-raised);
}

/* The primary colour is the text colour, so links in a message take the
   info blue instead. */
body[data-theme-skin="builtin-onyx"] .email-content a,
body[data-theme-skin="builtin-onyx"] .email-content-text a {
  color: var(--color-info);
}
`;
