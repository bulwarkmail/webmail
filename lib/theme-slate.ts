export const slateCSS = `
:root {
  --color-background: #ffffff;
  --color-foreground: #0f1214;
  --color-card: #ffffff;
  --color-card-foreground: #0f1214;
  --color-popover: #ffffff;
  --color-popover-foreground: #0f1214;
  --color-secondary: #e9edf0;
  --color-secondary-foreground: #0f1214;
  --color-muted: #e9edf0;
  --color-muted-foreground: #434a50;
  --color-accent: #cdd6dd;
  --color-accent-foreground: #0f1214;
  --color-sidebar: #f1f4f6;
  --color-sidebar-foreground: #0f1214;
  --color-sidebar-border: #cfd6db;
  --color-sidebar-accent: #cdd6dd;
  --color-sidebar-accent-foreground: #0f1214;
  --color-selection: #cdd6dd;
  --color-selection-foreground: #0f1214;
  --color-border: #cfd6db;
  --color-input: #aab4bb;
  --color-ring: var(--brand-primary, #185aea);
  --color-primary: var(--brand-primary, #185aea);
  --color-primary-foreground: var(--brand-primary-foreground, #ffffff);
  --color-unread: var(--brand-primary, #185aea);
  --color-slate-frame: #d3dae0;
  --color-slate-reader: #ffffff;
  --color-slate-surround: #e2e7eb;
  --color-slate-hover: #dfe5e9;
}

.dark {
  --color-background: #1a1e20;
  --color-foreground: #f4f6f7;
  --color-card: #22272a;
  --color-card-foreground: #f4f6f7;
  --color-popover: #262b2e;
  --color-popover-foreground: #f4f6f7;
  --color-secondary: #2a2f32;
  --color-secondary-foreground: #f4f6f7;
  --color-muted: #2a2f32;
  --color-muted-foreground: #b6bcc0;
  --color-accent: #40474b;
  --color-accent-foreground: #ffffff;
  --color-sidebar: #121516;
  --color-sidebar-foreground: #f4f6f7;
  --color-sidebar-border: #2d3336;
  --color-sidebar-accent: #40474b;
  --color-sidebar-accent-foreground: #ffffff;
  --color-selection: #40474b;
  --color-selection-foreground: #ffffff;
  --color-border: #363c40;
  --color-input: #555d62;
  --color-ring: var(--brand-dark-primary, #7aa5ff);
  --color-primary: var(--brand-dark-primary, #7aa5ff);
  --color-primary-foreground: var(--brand-dark-primary-foreground, #0a0b0c);
  --color-unread: var(--brand-dark-primary, #7aa5ff);
  --color-slate-frame: #050607;
  --color-slate-reader: #0f1112;
  --color-slate-surround: #0f1112;
  --color-slate-hover: #2a2f32;
}
`;

const S = 'body[data-theme-skin="builtin-slate"]';
const L = `${S}:not([data-interface-layout="mountain-view"] *)`;
const ROW = `${L} [data-tour="email-list"] [data-menu-row][role="row"]`;

export const slateSkin = `
${L} [data-side-pane] {
  background-color: var(--color-sidebar);
}

${S} .w-14.bg-secondary {
  background-color: var(--color-slate-frame);
  border-color: var(--color-slate-frame) !important;
}

${S} [data-pane="reader"],
${S} [data-reader-pane] {
  --color-background: var(--color-slate-reader);
}

${S} [data-reader-pane] :has(> [data-reading-card]) {
  background-color: var(--color-slate-surround);
}

${S} [data-folder-row],
${S} [data-folder-row] *,
${S} [data-window-rail] *,
${ROW},
${ROW} * {
  transition: none;
}

${L} [data-folder-row][data-selected]:not(.justify-center),
${L} [data-folder-row][data-selected].justify-center > button {
  background-color: var(--color-sidebar-accent);
}

${L} [data-folder-row][class*="hover:bg-"]:hover,
${L} [data-folder-row] > button[class*="hover:bg-"]:hover {
  background-color: var(--color-slate-hover);
}

${L} [data-tour="email-list"] .border-b:has(> [data-menu-row][role="row"]),
${ROW} {
  border-bottom-color: transparent;
}

${ROW} {
  margin-inline: 0.375rem;
  border-radius: 0.5rem;
}

${ROW}.bg-accent\\/30:not(:hover) {
  background-color: var(--color-background);
}

${ROW}[data-unread="false"] [data-row-text] .text-sm.font-medium.text-muted-foreground,
${ROW}[data-unread="false"] [data-row-text] .font-medium[class~="text-foreground/80"] {
  color: var(--color-foreground);
}

${ROW}[data-unread="false"] [data-row-text] span:has(> bdi) {
  color: color-mix(in srgb, var(--color-foreground) 86%, transparent);
}

${ROW} [data-row-text] p.leading-relaxed {
  font-size: 0.8125rem;
  line-height: 1.6;
}

${ROW} [data-row-text] .w-10.h-10 {
  width: 2.125rem;
  height: 2.125rem;
  font-size: 0.75rem;
}

${S} [data-reader-pane] h2.font-bold.tracking-tight {
  font-size: 1.125rem;
  line-height: 1.5rem;
  font-weight: 600;
  letter-spacing: normal;
}

@media (min-width: 37.5rem) {
  ${L} .h-dvh:not([data-pro-shell]):has(main [data-pane="reader"]) {
    background-color: var(--color-slate-frame);
  }

  ${L} .h-dvh:not([data-pro-shell]):has(main [data-pane="reader"]) > .flex-1 {
    padding-block: 0.5rem;
    padding-inline-end: 0.5rem;
  }

  ${L} .bg-secondary:has(> [data-sidebar-head]):not([data-folder-drawer]) {
    border-start-start-radius: 0.75rem;
    border-end-start-radius: 0.75rem;
    border-inline-end-color: var(--color-slate-frame);
  }

  ${L} .h-dvh:not([data-pro-shell]) main:has([data-pane="reader"]) {
    border-start-end-radius: 0.75rem;
    border-end-end-radius: 0.75rem;
    overflow: hidden;
  }

  ${L} section:has([data-tour="email-list"]) {
    border-inline-end-color: var(--color-slate-frame);
  }
}
`;
