// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { SLOT_CATALOG, type SlotArea } from '../plugin-slot-catalog';
import { ALL_PERMISSIONS } from '../plugin-types';

const root = path.resolve(__dirname, '../..');

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.next', '__tests__'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)) out.push(full);
  }
  return out;
}

const sources = ['app', 'components', 'hooks', 'lib'].flatMap((d) => sourceFiles(path.join(root, d)))
  .map((f) => fs.readFileSync(f, 'utf8'))
  .join('\n');

/** A mount: `<PluginSlot name="x"`, `<PluginActions surface="x"`, or a slot passed as `slot="x"` / `slot: 'x'`. */
function isMounted(name: string): boolean {
  const n = name.replace(/[-]/g, '\\-');
  return new RegExp(`(?:name|surface|slot)\\s*[=:]\\s*\\{?\\s*["'\`]${n}["'\`]`).test(sources)
    // A fallback name: slot={(current.slot ?? 'plugin-dialog')}
    || new RegExp(`slot\\s*\\?\\?\\s*["']${n}["']`).test(sources);
}

// Areas whose surfaces are still being mounted on this branch. Each commit
// that finishes an area removes it here; the test then insists every
// surface in it has a mount site.
const NOT_YET_MOUNTED = new Set<SlotArea>([]);

describe('slot catalogue', () => {
  it('gates every surface behind permissions the host knows', () => {
    const known = new Set<string>(ALL_PERMISSIONS);
    const unknown: string[] = [];
    for (const [name, spec] of Object.entries(SLOT_CATALOG)) {
      for (const perm of spec.permissions) if (!known.has(perm)) unknown.push(`${name}: ${perm}`);
      if (spec.props !== '*') {
        for (const perm of Object.values(spec.props)) if (perm && !known.has(perm)) unknown.push(`${name} prop: ${perm}`);
      }
    }
    expect(unknown).toEqual([]);
  });

  const areas = [...new Set(Object.values(SLOT_CATALOG).map((s) => s.area))];
  it.each(areas)('mounts every %s surface somewhere in the app', (area) => {
    const missing = Object.entries(SLOT_CATALOG)
      .filter(([name, spec]) => spec.area === area && !isMounted(name))
      .map(([name]) => name);
    if (NOT_YET_MOUNTED.has(area)) {
      expect(missing.length, `${area} is fully mounted; remove it from NOT_YET_MOUNTED`).toBeGreaterThan(0);
    } else {
      expect(missing).toEqual([]);
    }
  });
});

describe('slots on phones and tablets', () => {
  const FORMS = ['mounted', 'moved', 'folded', 'not-shown'];
  it.each(Object.keys(SLOT_CATALOG))('%s says what becomes of it on a phone and a tablet', (name) => {
    const spec = SLOT_CATALOG[name as keyof typeof SLOT_CATALOG] as { phone?: { form: string; where: string }; tablet?: { form: string; where: string } };
    for (const device of ['phone', 'tablet'] as const) {
      const rule = spec[device];
      expect(rule, `${name} has no ${device} field`).toBeTruthy();
      expect(FORMS).toContain(rule!.form);
      expect(rule!.where.trim().length).toBeGreaterThan(5);
    }
  });

  it('lists the host layout props on the slots that get them', () => {
    for (const name of ['app-page', 'side-panel', 'app-side-panel', 'email-detail-sidebar', 'composer-sidebar', 'composer-sidebar-right'] as const) {
      const props = SLOT_CATALOG[name].props as Record<string, unknown>;
      expect(Object.keys(props), name).toEqual(expect.arrayContaining(['deviceType', 'hostShowsTitle']));
    }
  });

  it('opens every panel slot as a full-screen view on a phone', () => {
    for (const name of ['side-panel', 'app-side-panel', 'email-detail-sidebar', 'composer-sidebar', 'composer-sidebar-right', 'navigation-rail-bottom'] as const) {
      expect(SLOT_CATALOG[name].phone.form, name).not.toBe('mounted');
      expect(SLOT_CATALOG[name].phone.where + SLOT_CATALOG['composer-sidebar'].phone.where, name).toMatch(/full-screen view/);
    }
  });
});

// The docs list five old frame slots as deprecated; the catalog said so for one.
describe('deprecated slots', () => {
  it('name the host-drawn surface that replaces each, and nothing else is deprecated', () => {
    const replaced = Object.fromEntries(Object.entries(SLOT_CATALOG)
      .filter(([, spec]) => 'replacedBy' in spec && spec.replacedBy)
      .map(([name, spec]) => [name, (spec as { replacedBy: string }).replacedBy]));
    expect(replaced).toEqual({
      'toolbar-actions': 'reader-actions',
      'context-menu-email': 'message-row-actions',
      'attachment-actions': 'attachment-menu',
      'composer-toolbar': 'composer-toolbar-actions',
      'composer-attachment-source': 'composer-attach-menu',
    });
    for (const [name, by] of Object.entries(replaced)) {
      expect(SLOT_CATALOG[name as keyof typeof SLOT_CATALOG].kind, name).toBe('frame');
      expect(SLOT_CATALOG[by as keyof typeof SLOT_CATALOG].kind, by).toBe('action');
      expect(SLOT_CATALOG[name as keyof typeof SLOT_CATALOG].where, name).toMatch(/deprecated/);
    }
  });
});
