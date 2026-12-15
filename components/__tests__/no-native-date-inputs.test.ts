// @vitest-environment node
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../..');

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' || entry.name === 'node_modules' ? [] : sources(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

describe('date fields follow the app date format (#1824)', () => {
  it('uses no browser date field, which follows the browser or OS language instead', () => {
    const native = /type\s*[=:]\s*\{?\s*["'](date|datetime-local|month|week)["']/;
    const offenders = ['app', 'components'].flatMap((dir) => sources(path.join(root, dir)))
      .filter((file) => native.test(fs.readFileSync(file, 'utf-8')))
      .map((file) => path.relative(root, file));
    expect(offenders).toEqual([]);
  });
});
