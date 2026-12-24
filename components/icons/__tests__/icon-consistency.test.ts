// One meaning, one glyph: every place that defines the icon for a core
// meaning (mailbox roles, the mail actions shared by toolbar, context menu,
// hover and swipe, the apps in the rail and the desktop menu, error and
// warning) must resolve to the glyph decided for it. And no component draws
// icons around the pack: no direct @tabler/icons-react import outside
// components/icons, no hand-drawn <path> outside the kept artwork.

import { readFileSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MARKUP_PATHS } from '../markup';

const ROOT = process.cwd();
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');

/** Export name in components/icons/index.ts -> Tabler glyph name. */
const EXPORT_GLYPH: Record<string, string> = (() => {
  const out: Record<string, string> = {};
  for (const m of read('components/icons/index.ts').matchAll(/^\s*Icon(\w+) as (\w+),/gm)) {
    out[m[2]] = m[1].replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([A-Za-z])(\d)/g, '$1-$2').toLowerCase();
  }
  return out;
})();

/** Local name -> export name for a file's import from @/components/icons. */
function iconImports(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]@\/components\/icons['"]/g)) {
    for (const spec of m[1].split(',')) {
      const parts = spec.trim().replace(/^type\s+/, '').split(/\s+as\s+/);
      if (parts[0]) out[(parts[1] ?? parts[0]).trim()] = parts[0].trim();
    }
  }
  return out;
}

/** Every glyph a pattern's first group names in `file`. */
function glyphsAt(file: string, pattern: RegExp): string[] {
  const src = read(file);
  const imports = iconImports(src);
  return [...src.matchAll(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g'))].map((m) => {
    const exported = imports[m[1]];
    return exported ? EXPORT_GLYPH[exported] ?? `?${exported}` : `?${m[1]}`;
  });
}

type Site = [file: string, pattern: RegExp, min?: number];
const key = (k: string): RegExp => new RegExp(`"${k.replace(/\./g, '\\.')}": (\\w+)`);
const prop = (k: string): RegExp => new RegExp(`^\\s+${k}: (\\w+),`, 'm');
const appId = (id: string): RegExp => new RegExp(`id: "${id}",[^\\n]*?icon: (\\w+)`);

/** The folder role icons the sidebar, the Move lists and the Rules menu all read. */
const ROLES = 'components/icons/mailbox-role-icon.ts';
const FOLDERS = 'components/settings/folder-settings.tsx';
const MENU_BAR = 'components/layout/window-menu-bar.tsx';
const ACTIONS = 'components/email/message-actions.ts';
const HOVER = 'components/email/email-hover-actions.tsx';
const SWIPE = 'components/email/list-row-parts.tsx';
const RAIL = 'components/layout/navigation-rail.tsx';
const TOP_BAR = 'components/layout/mv-top-bar.tsx';
const SHELL = 'components/boot-skeleton/shell.tsx';
const PALETTE = 'components/command-palette/command-palette-modal.tsx';
const TABS = 'components/pro/pro-tab-looks.tsx';

const MEANINGS: { meaning: string; glyph: string; sites: Site[] }[] = [
  { meaning: 'Inbox', glyph: 'inbox', sites: [[ROLES, prop('inbox')], [FOLDERS, prop('inbox')], [MENU_BAR, key('go.inbox')]] },
  { meaning: 'Drafts', glyph: 'file-pencil', sites: [[ROLES, prop('drafts')], [FOLDERS, prop('drafts')], [MENU_BAR, key('go.drafts')]] },
  { meaning: 'Sent', glyph: 'send', sites: [[ROLES, prop('sent')], [FOLDERS, prop('sent')], [MENU_BAR, key('go.sent')]] },
  { meaning: 'Trash, delete', glyph: 'trash', sites: [[ROLES, prop('trash')], [FOLDERS, prop('trash')], [MENU_BAR, key('message.delete')], [ACTIONS, /item\("delete", (\w+)/, 2], [HOVER, /delete: \{\s*icon: (\w+)/], [SWIPE, /delete: \{ icon: (\w+)/]] },
  { meaning: 'Junk, report spam', glyph: 'shield-exclamation', sites: [[ROLES, prop('junk')], [FOLDERS, prop('junk')], [MENU_BAR, key('message.spam')], [ACTIONS, /inJunk \? ShieldCheck : (\w+)/, 2], [SWIPE, /spam: \{ icon: (\w+)/]] },
  { meaning: 'Archive', glyph: 'archive', sites: [[ROLES, prop('archive')], [FOLDERS, prop('archive')], [MENU_BAR, key('message.archive')], [ACTIONS, /item\("archive", (Archive)/, 2], [HOVER, /archive: \{\s*icon: (\w+)/], [SWIPE, /archive: \{ icon: (\w+)/]] },
  { meaning: 'Important', glyph: 'label-important', sites: [[ROLES, prop('important')], [FOLDERS, prop('important')]] },
  { meaning: 'Snoozed', glyph: 'alarm-snooze', sites: [[ROLES, prop('snoozed')], [FOLDERS, prop('snoozed')]] },
  { meaning: 'Scheduled', glyph: 'calendar-clock', sites: [[ROLES, prop('scheduled')], [FOLDERS, prop('scheduled')]] },
  { meaning: 'Reply', glyph: 'arrow-back-up', sites: [[ACTIONS, /item\("reply", (\w+)/], [MENU_BAR, key('message.reply')]] },
  { meaning: 'Reply all', glyph: 'arrow-back-up-double', sites: [[ACTIONS, /item\("reply_all", (\w+)/], [MENU_BAR, key('message.replyAll')]] },
  { meaning: 'Forward', glyph: 'arrow-forward-up', sites: [[ACTIONS, /item\("forward", (\w+)/], [MENU_BAR, key('message.forward')]] },
  { meaning: 'Forward as attachment', glyph: 'mail-forward', sites: [[ACTIONS, /item\("forward_as_attachment", (\w+)/, 2]] },
  { meaning: 'Star', glyph: 'star', sites: [[ACTIONS, /item\("star", (?:allStarred \? StarOff : )?(\w+)/, 2], [MENU_BAR, key('message.star')], [HOVER, /star: \{\s*icon: (\w+)/], [SWIPE, /star: \{ icon: (\w+)/]] },
  { meaning: 'Rules', glyph: 'filter-cog', sites: [[ACTIONS, /key: "rules", icon: (\w+)/, 2], ['components/settings/settings-tab-icons.ts', prop('filters')]] },
  { meaning: 'Report phishing', glyph: 'fish-hook', sites: [[ACTIONS, /item\("report_phishing", (\w+)/, 2]] },
  { meaning: 'Compose', glyph: 'edit', sites: [[MENU_BAR, key('file.newMessage')], [MENU_BAR, key('file.quickCompose')], ['components/layout/mobile-header.tsx', /<(PenSquare) className="h-5 w-5" \/>/]] },
  { meaning: 'Mail app', glyph: 'mail', sites: [[MENU_BAR, key('go.mail')], [SHELL, /id: "mail", icon: (\w+)/], [TABS, prop('mail')]] },
  { meaning: 'Calendar app', glyph: 'calendar', sites: [[RAIL, appId('calendar')], [TOP_BAR, appId('calendar')], [SHELL, appId('calendar')], [PALETTE, /app\("go-calendar", (\w+)/], [TABS, prop('calendar')], [MENU_BAR, key('go.calendar')], ['components/admin/admin-page-icons.ts', /'org-calendars': (\w+)/]] },
  { meaning: 'Tasks app, new task', glyph: 'list-check', sites: [[RAIL, appId('tasks')], [TOP_BAR, appId('tasks')], [SHELL, appId('tasks')], [PALETTE, /app\("go-tasks", (\w+)/], [TABS, prop('tasks')], [MENU_BAR, key('file.newTask')]] },
  { meaning: 'Contacts', glyph: 'users', sites: [[RAIL, appId('contacts')], [TOP_BAR, appId('contacts')], [SHELL, appId('contacts')], [PALETTE, /app\("go-contacts", (\w+)/], [TABS, prop('contacts')], [MENU_BAR, key('go.contacts')], ['components/settings/settings-tab-icons.ts', prop('contacts')], ['components/layout/mv-side-panel.tsx', /id: "contacts" as const,[^\n]*?icon: (\w+)/], ['components/contacts/contacts-sidebar.tsx', /<(\w+) className="w-4 h-4 flex-shrink-0" \/>\s*<span[^>]*>\{t\("tabs\.all"\)\}/], ['components/email/email-composer.tsx', /<ComposerToolbarMenuItem icon=\{(\w+)\} onSelect=\{\(\) => \{ close\(\); setShowDirectoryPicker\(true\); \}\}>/]] },
  { meaning: 'Contact group', glyph: 'users-group', sites: [['components/contacts/contacts-sidebar.tsx', /key=\{group\.id\}\s*isActive=\{isActive\}\s*icon=\{<(\w+) /], ['components/contacts/contact-group-detail.tsx', /<(\w+) className=\{cn\("text-primary"/], ['components/contacts/directory-browser.tsx', /type === "group"\) return <(\w+) /], ['components/calendar/participant-input.tsx', /<(\w+) className="w-4 h-4 text-primary" aria-hidden \/>/], ['components/email/recipient-chip-input.tsx', /chip\.group && <(\w+) /]] },
  { meaning: 'Files app', glyph: 'folder', sites: [[RAIL, appId('files')], [TOP_BAR, appId('files')], [SHELL, appId('files')], [PALETTE, /app\("go-files", (\w+)/], [TABS, prop('files')], [MENU_BAR, key('go.files')], ['components/settings/settings-tab-icons.ts', prop('files')], ['components/files/files-sidebar.tsx', /<(\w+) className="w-4 h-4 shrink-0" \/>\s*<span className="truncate">\{t\("my_files"\)\}/]] },
  { meaning: 'Day view', glyph: 'columns-1', sites: [[MENU_BAR, key('view.calendar.day')], ['components/calendar/use-calendar-commands.ts', /mode: "day", key: "d", icon: (\w+)/]] },
  { meaning: 'Week view', glyph: 'columns-3', sites: [[MENU_BAR, key('view.calendar.week')], ['components/calendar/use-calendar-commands.ts', /mode: "week", key: "w", icon: (\w+)/]] },
  { meaning: 'Month view', glyph: 'layout-grid', sites: [[MENU_BAR, key('view.calendar.month')], ['components/calendar/use-calendar-commands.ts', /mode: "month", key: "m", icon: (\w+)/]] },
  { meaning: 'Schedule view', glyph: 'layout-list', sites: [[MENU_BAR, key('view.calendar.agenda')], ['components/calendar/use-calendar-commands.ts', /mode: "agenda", key: "a", icon: (\w+)/]] },
  { meaning: 'Today', glyph: 'calendar-dot', sites: [[MENU_BAR, key('go.today')], ['components/calendar/use-calendar-commands.ts', /id: "today",[^\n]*?icon: (\w+)/], ['components/calendar/empty-space-context-menu.tsx', /icon=\{(\w+)\} label=\{t\("events\.go_to_today"\)\}/]] },
  { meaning: 'Error', glyph: 'alert-circle', sites: [['app/global-error.tsx', /<(\w+) className="w-10 h-10/], ['components/filters/sieve-editor-modal.tsx', /<(AlertCircle) className="w-4 h-4 mt-0\.5/], ['components/global-search/search-result-list.tsx', /<(\w+) className="w-3\.5 h-3\.5 shrink-0 text-amber-500"/]] },
  { meaning: 'Warning', glyph: 'alert-triangle', sites: [['components/ui/avatar.tsx', /<(\w+) className=\{warningIconClasses\[size\]\}/], ['app/(main)/admin/_pages/version.tsx', /label: t\('severity_deprecated'\), tone: 'danger', Icon: (\w+)/]] },
];

describe('one glyph per meaning', () => {
  it('knows every glyph it checks for', () => {
    for (const { glyph } of MEANINGS) {
      expect(existsSync(join(ROOT, 'node_modules/@tabler/icons/icons/outline', `${glyph}.svg`)), glyph).toBe(true);
    }
  });

  for (const { meaning, glyph, sites } of MEANINGS) {
    it(`${meaning} draws ${glyph} everywhere`, () => {
      for (const [file, pattern, min = 1] of sites) {
        const found = glyphsAt(file, pattern);
        expect(found.length, `${file} ${pattern}`).toBeGreaterThanOrEqual(min);
        for (const g of found) expect(g, `${meaning} in ${file}`).toBe(glyph);
      }
    });
  }
});

describe('folder role icons come from one map', () => {
  // The meanings above check the map: a list with its own switch over the
  // roles would draw past it.
  for (const file of ['components/layout/sidebar/sidebar-row.tsx', 'components/email/move-target-list.tsx', 'components/email/rules-menu.tsx']) {
    it(`${file} reads the shared map`, () => {
      const src = read(file);
      expect(src).toMatch(/from ['"]@\/components\/icons\/mailbox-role-icon['"]/);
      expect(src).not.toMatch(/case ['"](inbox|sent|drafts|trash|junk|archive)['"]: return \w+/);
    });
  }
});

// Artwork that is not a line icon and stays as it is: flags, charts,
// spinners, masks, illustrations, the game, and the brand.
const ARTWORK = new Set([
  'components/ui/flag-icons.tsx',
  'components/layout/navigation-rail.tsx',
  'components/ui/pull-to-refresh-indicator.tsx',
  'components/tour/tour-overlay.tsx',
  'components/settings/accessibility-preset-preview.tsx',
  'components/settings/spam-siege-game.tsx',
]);

const sourceFiles = (): string[] =>
  execSync('git ls-files -- app components lib hooks', { cwd: ROOT, maxBuffer: 1 << 26 })
    .toString()
    .split('\n')
    .filter((f) => /\.(tsx?|mts)$/.test(f) && !/__tests__|\.test\.|\.spec\./.test(f) && !f.startsWith('components/icons/'));

// These two read every source file, which takes a while on a busy machine.
const SCAN_TIMEOUT = 60_000;

describe('icons come from the pack, through components/icons', () => {
  it('nothing outside components/icons imports @tabler/icons-react', () => {
    const offenders = sourceFiles().filter((f) => /from\s*['"]@tabler\/icons-react['"]|import\(['"]@tabler\/icons-react['"]\)/.test(read(f)));
    expect(offenders).toEqual([]);
  }, SCAN_TIMEOUT);

  it('no component draws an icon with its own <path>', () => {
    const offenders = sourceFiles().filter((f) => {
      if (ARTWORK.has(f) || !f.endsWith('.tsx')) return false;
      return /<path\s[^>]*\bd=/.test(read(f));
    });
    expect(offenders).toEqual([]);
  }, SCAN_TIMEOUT);

  it('keeps the markup glyphs equal to the pack', () => {
    for (const [name, paths] of Object.entries(MARKUP_PATHS)) {
      const svg = read(`node_modules/@tabler/icons/icons/outline/${name}.svg`);
      const pack = [...svg.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]).filter((d) => d !== 'M0 0h24v24H0z');
      expect([...paths], name).toEqual(pack);
    }
  });
});
