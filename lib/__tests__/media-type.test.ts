import { describe, it, expect } from 'vitest';
import { mediaTypeEssence, withTypeFromName } from '../media-type';

// Mirrors Stalwart 1.0's `essence_normalisation` test (types/src/media_type/mod.rs):
// 1.0 refuses a FileNode `type` that isn't a bare, valid media type.
describe('mediaTypeEssence', () => {
  it('drops parameters and lowercases', () => {
    expect(mediaTypeEssence('Text/Plain; charset=utf-8')).toBe('text/plain');
    expect(mediaTypeEssence('image/png')).toBe('image/png');
    expect(mediaTypeEssence(' text/html ')).toBe('text/html');
    expect(mediaTypeEssence('application/vnd.api+json')).toBe('application/vnd.api+json');
    expect(mediaTypeEssence('application/vnd.openxmlformats-officedocument.wordprocessingml.document'))
      .toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  });

  it('falls back to application/octet-stream for anything else', () => {
    for (const invalid of ['', 'text', 'text/', '/plain', 'te xt/plain', '-a/b', 'a/b/c', `a/${'b'.repeat(128)}`, 'd']) {
      expect(mediaTypeEssence(invalid), JSON.stringify(invalid)).toBe('application/octet-stream');
    }
    expect(mediaTypeEssence(null)).toBe('application/octet-stream');
    expect(mediaTypeEssence(undefined)).toBe('application/octet-stream');
  });

  it('keeps names of the longest length the server takes', () => {
    const longest = `a/${'b'.repeat(127)}`;
    expect(mediaTypeEssence(longest)).toBe(longest);
  });
});

describe('withTypeFromName', () => {
  const typeOf = (name: string, type = '') => withTypeFromName(new File(['x'], name, { type })).type;

  it('takes the type from the extension only when the browser gives none', () => {
    expect(typeOf('House.STEP')).toBe('model/step');
    expect(typeOf('budget.2026.ods')).toBe('application/vnd.oasis.opendocument.spreadsheet');
    expect(typeOf('list.csv', 'application/vnd.ms-excel')).toBe('application/vnd.ms-excel');
    expect(typeOf('drawing.dwg', 'application/octet-stream')).toBe('application/octet-stream');
  });

  it('leaves what a browser would run, and names that say nothing, without one', () => {
    for (const name of ['a.html', 'a.htm', 'a.xhtml', 'a.svg', 'a.js', 'a.mjs', 'a.xml', 'a.rvt', 'README', '.zip', 'a.constructor']) {
      expect(typeOf(name), name).toBe('');
    }
  });

  it('keeps the name, the date and the content', async () => {
    const typed = withTypeFromName(new File(['solid'], 'part.stl', { lastModified: 1234 }));
    expect([typed.name, typed.lastModified, await typed.text()]).toEqual(['part.stl', 1234, 'solid']);
  });
});
