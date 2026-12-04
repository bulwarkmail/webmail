import { describe, expect, it } from 'vitest';
import {
  checkThemeFontFace,
  checkThemeFonts,
  MAX_THEME_FONT_FACES,
  parseThemeFonts,
  themeFontFormat,
  themeFontRows,
  themeFontsCss,
  themeFontsFromRows,
} from '@/lib/theme-fonts';

// Font files the admin lists for themes (#1277): only files on this site,
// and nothing in a field can end the CSS string or rule it is written into.

describe('checkThemeFontFace', () => {
  it('takes a family and a path, trimmed, and the optional fields', () => {
    expect(checkThemeFontFace({
      family: ' Source Sans 3 ',
      src: ' /brand/fonts/source-sans-3.woff2 ',
      weight: '200  900',
      style: 'Italic',
      unicodeRange: 'u+0000-00ff, U+0131',
    })).toEqual({ face: {
      family: 'Source Sans 3',
      src: '/brand/fonts/source-sans-3.woff2',
      weight: '200 900',
      style: 'italic',
      unicodeRange: 'U+0000-00FF, U+0131',
    } });
  });

  it('leaves out empty optional fields', () => {
    expect(checkThemeFontFace({ family: 'Brand', src: '/fonts/brand.woff', weight: '', style: '', unicodeRange: ' ' }))
      .toEqual({ face: { family: 'Brand', src: '/fonts/brand.woff' } });
  });

  it('takes a version query on the path', () => {
    expect(checkThemeFontFace({ family: 'Brand', src: '/fonts/brand.woff2?v=3' })).toHaveProperty('face');
  });

  it.each([
    ['https://cdn.example.com/brand.woff2', 'another host'],
    ['//cdn.example.com/brand.woff2', 'a protocol-relative URL'],
    ['fonts/brand.woff2', 'a relative path'],
    ['data:font/woff2;base64,AAAA', 'a data URL'],
    ['/fonts/brand file.woff2', 'a space'],
    ['/fonts/brand.woff2")}body{color:red', 'a quote'],
    ['/fonts/a\\b.woff2', 'a backslash'],
  ])('refuses %s (%s)', (src) => {
    const checked = checkThemeFontFace({ family: 'Brand', src });
    expect(checked).toHaveProperty('error');
  });

  it('refuses a file that is not a font', () => {
    expect(checkThemeFontFace({ family: 'Brand', src: '/fonts/brand.css' })).toEqual({
      error: '/fonts/brand.css is not a font file. Use .woff2, .woff, .ttf or .otf.',
    });
  });

  it.each(['Brand"', "Brand'", 'Brand\\', 'Brand;}', '-Brand', 'Brand<style>'])('refuses the family name %s', (family) => {
    expect(checkThemeFontFace({ family, src: '/fonts/brand.woff2' })).toHaveProperty('error');
  });

  it('takes family names in other scripts', () => {
    expect(checkThemeFontFace({ family: 'Noto Sans Armenian', src: '/f/a.woff2' })).toHaveProperty('face');
    expect(checkThemeFontFace({ family: 'Шрифт 2', src: '/f/b.woff2' })).toHaveProperty('face');
  });

  it('needs a family and a file', () => {
    expect(checkThemeFontFace({ src: '/fonts/brand.woff2' })).toEqual({ error: 'A font has no family name.' });
    expect(checkThemeFontFace({ family: 'Brand' })).toEqual({ error: 'The font "Brand" has no file.' });
    expect(checkThemeFontFace('Brand')).toHaveProperty('error');
  });

  it.each(['400', 'bold', 'normal', '100 900', '1000'])('takes the weight %s', (weight) => {
    expect(checkThemeFontFace({ family: 'Brand', src: '/f.woff2', weight })).toHaveProperty('face');
  });

  it.each(['0', '1001', '900 100', 'heavy', '400;color:red', '100 500 900'])('refuses the weight %s', (weight) => {
    expect(checkThemeFontFace({ family: 'Brand', src: '/f.woff2', weight })).toHaveProperty('error');
  });

  it('refuses a style other than normal, italic or oblique', () => {
    expect(checkThemeFontFace({ family: 'Brand', src: '/f.woff2', style: 'slanted' })).toHaveProperty('error');
  });

  it('refuses a Unicode range that is not one', () => {
    expect(checkThemeFontFace({ family: 'Brand', src: '/f.woff2', unicodeRange: 'U+0000-00FF;color:red' })).toHaveProperty('error');
    expect(checkThemeFontFace({ family: 'Brand', src: '/f.woff2', unicodeRange: 'latin' })).toHaveProperty('error');
    expect(checkThemeFontFace({ family: 'Brand', src: '/f.woff2', unicodeRange: 'U+4??' })).toHaveProperty('face');
  });
});

describe('checkThemeFonts', () => {
  it('stores nothing for an empty value', () => {
    expect(checkThemeFonts(null)).toEqual({ faces: [] });
    expect(checkThemeFonts([])).toEqual({ faces: [] });
  });

  it('names the first font that can not be used', () => {
    expect(checkThemeFonts([
      { family: 'Brand', src: '/fonts/brand.woff2' },
      { family: 'Other', src: 'https://cdn.example.com/other.woff2' },
    ])).toEqual({ error: 'https://cdn.example.com/other.woff2 is not a path on this site. Use a path like /fonts/brand.woff2, with no host.' });
  });

  it('refuses a value that is not a list, and too many fonts', () => {
    expect(checkThemeFonts({ family: 'Brand' })).toHaveProperty('error');
    const many = Array.from({ length: MAX_THEME_FONT_FACES + 1 }, (_, i) => ({ family: 'Brand', src: `/f/${i}.woff2` }));
    expect(checkThemeFonts(many)).toHaveProperty('error');
  });
});

describe('parseThemeFonts', () => {
  it('keeps the usable faces of an environment value and drops the rest', () => {
    expect(parseThemeFonts([
      { family: 'Brand', src: '/fonts/brand.woff2' },
      { family: 'Broken', src: 'https://cdn.example.com/x.woff2' },
      'nonsense',
    ])).toEqual([{ family: 'Brand', src: '/fonts/brand.woff2' }]);
  });

  it('is empty for anything but a list', () => {
    expect(parseThemeFonts(null)).toEqual([]);
    expect(parseThemeFonts('[{"family":"Brand"}]')).toEqual([]);
  });
});

describe('themeFontsCss', () => {
  it('writes one @font-face rule per file', () => {
    expect(themeFontsCss([
      { family: 'Source Sans 3', src: '/brand/fonts/ss3.woff2', weight: '200 900' },
      { family: 'Source Sans 3', src: '/brand/fonts/ss3-italic.ttf', style: 'italic', unicodeRange: 'U+0000-00FF' },
    ])).toBe([
      '@font-face{font-family:"Source Sans 3";src:url("/brand/fonts/ss3.woff2") format("woff2");font-weight:200 900;font-style:normal;font-display:swap}',
      '@font-face{font-family:"Source Sans 3";src:url("/brand/fonts/ss3-italic.ttf") format("truetype");font-weight:normal;font-style:italic;font-display:swap;unicode-range:U+0000-00FF}',
    ].join('\n'));
  });

  it('adds the base path of a sub-path install', () => {
    expect(themeFontsCss([{ family: 'Brand', src: '/fonts/brand.woff2' }], (p) => `/webmail${p}`))
      .toContain('url("/webmail/fonts/brand.woff2")');
  });

  it('percent-encodes characters that could end the url()', () => {
    expect(themeFontsCss([{ family: 'Brand', src: "/fonts/it's(1).woff2" }])).toContain('url("/fonts/it%27s%281%29.woff2")');
  });

  it('is empty without faces', () => {
    expect(themeFontsCss([])).toBe('');
  });
});

describe('themeFontFormat', () => {
  it('reads the format from the extension, ignoring a query', () => {
    expect(themeFontFormat('/f/a.WOFF2?v=1')).toBe('woff2');
    expect(themeFontFormat('/f/a.otf')).toBe('opentype');
    expect(themeFontFormat('/f/a.svg')).toBeNull();
  });
});

describe('dashboard rows', () => {
  it('shows every stored entry as a row, usable or not', () => {
    expect(themeFontRows([{ family: 'Brand', src: 'https://x/y.woff2', weight: 400 }, null])).toEqual([
      { family: 'Brand', src: 'https://x/y.woff2', weight: '', style: '', unicodeRange: '' },
      { family: '', src: '', weight: '', style: '', unicodeRange: '' },
    ]);
  });

  it('saves the rows trimmed, without empty fields or empty rows', () => {
    expect(themeFontsFromRows([
      { family: ' Brand ', src: '/f/a.woff2 ', weight: '', style: 'italic', unicodeRange: '' },
      { family: '', src: ' ', weight: '', style: '', unicodeRange: '' },
    ])).toEqual([{ family: 'Brand', src: '/f/a.woff2', style: 'italic' }]);
  });
});
