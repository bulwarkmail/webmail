import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyScriptTransforms } from '../account-filters';
import { clearAllHooks, filterHooks } from '@/lib/plugin-hooks';
import { pluginErrorTracker } from '@/lib/plugin-hook-bus';
import { setKnownPlugins } from '@/lib/plugin-sandbox/known-plugins';
import { generateScript } from '@/lib/sieve/generator';
import { parseScript } from '@/lib/sieve/parser';
import { pluginSectionIds } from '@/lib/sieve/plugin-sections';
import type { InstalledPlugin } from '@/lib/plugin-types';

// What a save does with each section the script had: the running plugin
// writes its own again, a removed plugin's goes, everything else stays as
// it was.

const OLD = [
  '# BEGIN category-tabs (managed by the Inbox Category Tabs plugin)',
  'if header :contains "from" ["old.example"] { setflag "$category-social"; }',
  '# END category-tabs',
].join('\n');

const NEW = OLD.replace('old.example', 'new.example');

const HAND_WRITTEN = [
  '# BEGIN my-archive (managed by me)',
  'if header :contains "subject" "old" { fileinto "Archive"; }',
  '# END my-archive',
].join('\n');

const plugin = (id: string) => ({ id, name: id, enabled: true, status: 'installed' }) as unknown as InstalledPlugin;

/** The script a save hands to the transform, from a script read with these sections. */
function saved(...sections: string[]): string {
  const parsed = parseScript(`${generateScript([], undefined)}\n${sections.join('\n\n')}\n`);
  return generateScript(parsed.rules, parsed.vacation, {
    externalRequires: parsed.externalRequires,
    pluginSections: parsed.pluginSections,
  });
}

/** category-tabs' transform: its section replaced, or taken out with ''. */
function splice(script: string, section: string): string {
  const begin = script.indexOf('# BEGIN category-tabs');
  const end = script.indexOf('# END category-tabs');
  const base = begin === -1 ? script : script.slice(0, begin) + script.slice(end + '# END category-tabs'.length);
  return section ? `${base.trimEnd()}\n\n${section}\n` : `${base.trimEnd()}\n`;
}

describe('plugin sections on a filters save', () => {
  beforeEach(() => {
    setKnownPlugins([plugin('category-tabs')]);
  });
  afterEach(() => {
    clearAllHooks();
    pluginErrorTracker.resetAll();
    setKnownPlugins([]);
    localStorage.clear();
  });

  it('take the section a running plugin writes in place of the old one', async () => {
    let seen = '';
    filterHooks.onSieveScriptGenerate.register('category-tabs', (script: string) => {
      seen = script;
      return splice(script, NEW);
    });
    const out = await applyScriptTransforms(saved(OLD), 'a');
    expect(seen).not.toContain('old.example');
    expect(out).toContain(NEW);
    expect(out).not.toContain('old.example');
    expect(out.match(/# BEGIN category-tabs/g)).toHaveLength(1);
  });

  it('drop the section a running plugin does not write again', async () => {
    // Leaving Sieve mode, the plugin has nothing to add.
    filterHooks.onSieveScriptGenerate.register('category-tabs', () => undefined);
    const out = await applyScriptTransforms(saved(OLD, HAND_WRITTEN), 'a');
    expect(out).not.toContain('category-tabs');
    expect(out).toContain(HAND_WRITTEN);
  });

  it('keep the section of an installed plugin that is not running, verbatim and with its require', async () => {
    const out = await applyScriptTransforms(saved(OLD), 'a');
    expect(out).toContain(`\n${OLD}\n`);
    expect(out).toMatch(/^require \[[^\]]*"imap4flags"/m);
  });

  it('keep the section of a plugin the circuit breaker switched off', async () => {
    filterHooks.onSieveScriptGenerate.register('category-tabs', (script: string) => splice(script, ''));
    for (let i = 0; i < 3; i++) pluginErrorTracker.record('category-tabs', new Error('boom'));
    const out = await applyScriptTransforms(saved(OLD), 'a');
    expect(out).toContain(OLD);
  });

  it('keep the sections of other plugins while one plugin runs', async () => {
    const other = OLD.replaceAll('category-tabs', 'auto-tag');
    setKnownPlugins([plugin('category-tabs'), plugin('auto-tag')]);
    filterHooks.onSieveScriptGenerate.register('category-tabs', (script: string) => splice(script, NEW));
    const out = await applyScriptTransforms(saved(OLD, other), 'a');
    expect(out).toContain(other);
    expect(out).toContain(NEW);
  });

  it('drop the section of a plugin removed from this browser', async () => {
    setKnownPlugins([]);
    const out = await applyScriptTransforms(saved(OLD, HAND_WRITTEN), 'a');
    expect(out).not.toContain('category-tabs');
    expect(out).toContain(HAND_WRITTEN);
  });

  it('keep the section of a plugin installed again after its removal', async () => {
    setKnownPlugins([]);
    setKnownPlugins([plugin('category-tabs')]);
    const out = await applyScriptTransforms(saved(OLD), 'a');
    expect(out).toContain(OLD);
  });

  it('keep a block whose id is no plugin this browser has seen', async () => {
    const out = await applyScriptTransforms(saved(HAND_WRITTEN), 'a');
    expect(out).toContain(`\n${HAND_WRITTEN}\n`);
    expect(out).toMatch(/^require \[[^\]]*"fileinto"/m);
  });
});

// The old section was already taken out for the plugin to write again; a
// handler that threw (or timed out) put nothing back, and its rules went
// with the save.
describe('a running plugin whose handler fails on a save', () => {
  beforeEach(() => {
    setKnownPlugins([plugin('category-tabs')]);
  });
  afterEach(() => {
    clearAllHooks();
    pluginErrorTracker.resetAll();
    setKnownPlugins([]);
    localStorage.clear();
  });

  it('keeps its section from before', async () => {
    filterHooks.onSieveScriptGenerate.register('category-tabs', (() => { throw new Error('boom'); }) as never);
    const out = await applyScriptTransforms(saved(OLD, HAND_WRITTEN), null);
    expect(out).toContain('old.example');
    expect(out.match(/# BEGIN category-tabs/g)).toHaveLength(1);
    expect(out).toContain('# BEGIN my-archive');
  });

  it('keeps the section whole, whatever letter its id or a value ends with', async () => {
    setKnownPlugins([plugin('category-tabs'), plugin('notes')]);
    const notes = HAND_WRITTEN.replaceAll('my-archive', 'notes');
    for (const id of ['category-tabs', 'notes']) {
      filterHooks.onSieveScriptGenerate.register(id, (() => { throw new Error('boom'); }) as never);
    }
    const out = await applyScriptTransforms(saved(OLD, notes), null);
    expect(pluginSectionIds(out)).toEqual(['category-tabs', 'notes']);
    expect(out).toContain(OLD);
    expect(out).toContain(notes);
    // A second save finds the same sections and adds none.
    expect(pluginSectionIds(await applyScriptTransforms(out, null))).toEqual(['category-tabs', 'notes']);
  });

  it('keeps it only once when another handler after it wrote one', async () => {
    filterHooks.onSieveScriptGenerate.register('category-tabs', (() => { throw new Error('boom'); }) as never);
    filterHooks.onSieveScriptGenerate.register('other', ((script: string) => splice(script, NEW)) as never);
    const out = await applyScriptTransforms(saved(OLD), null);
    expect(out.match(/# BEGIN category-tabs/g)).toHaveLength(1);
  });
});
