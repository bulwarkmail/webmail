import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import hooks from '@/lib/theme-hooks.json';

// The attributes a theme's skin.css may rely on. Bolt hangs all its rules on them, so a
// hook that goes away takes a part of the look with it: rename or remove one only
// together with lib/theme-hooks.json, the theme and the docs.

const SOURCE = ['app', 'components', 'stores', 'hooks', 'lib']
  .flatMap((dir) => readdirSync(dir, { recursive: true, encoding: 'utf8' }).map((file) => join(dir, file)))
  .filter((file) => /\.tsx?$/.test(file) && !file.includes('__tests__'))
  .map((file) => readFileSync(file, 'utf8'))
  .join('\n');

const camel = (hook: string) => hook.slice('data-'.length).replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase());

describe('the hooks for themes', () => {
  it.each(Object.values(hooks).flatMap((area) => Object.keys(area)))('%s is still set', (hook) => {
    const set = new RegExp(`(^|[\\s"'\`{])${hook}(=|["'\`]\\s*[:,\\]]|$)|dataset\\.${camel(hook)}\\s*=`, 'm');
    expect(set.test(SOURCE)).toBe(true);
  });
});
