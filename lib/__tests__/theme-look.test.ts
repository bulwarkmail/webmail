import { describe, expect, it } from 'vitest';
import { BUILTIN_THEMES } from '@/lib/builtin-themes';
import { readThemeLook } from '@/lib/theme-look';

// The drawings of the themes in Settings take corners, surfaces and marks from the theme's own stylesheets.

const skin = `
body[data-theme-skin="x"] { --own-radius: 6px; }
html.dark body[data-theme-skin="x"] { --own-pane: #222222; }
@media (max-width: 40rem) { body[data-theme-skin="x"] [data-button] { border-radius: 40px; } }
body[data-theme-skin="x"] [data-button="default"]:hover { border-radius: 30px; }
body[data-theme-skin="x"] :is([data-button], [data-field]) { border-radius: var(--own-radius); }
html.dark body[data-theme-skin="x"] [data-unread="true"] > [data-card] { background-color: #333333; }
body[data-theme-skin="other"] [data-pro-rail] { background-color: red; }
`;

describe('readThemeLook', () => {
  it('reads what the skin says about a part in this mode, and no more', () => {
    const light = readThemeLook({ id: 'x', css: ':root { --radius-md: 2px; } .dark { --radius-md: 3px; }', skin, isDark: false, density: 'regular' });
    expect(light.tokens).toMatchObject({ '--radius-md': '2px', '--own-radius': '6px' });
    expect(light.parts.button?.radius).toBe('var(--own-radius)');
    expect(light.parts.cardUnread?.background).toBeUndefined();
    expect(light.parts.rail?.background).toBeUndefined();

    const dark = readThemeLook({ id: 'x', css: '', skin, isDark: true, density: 'regular' });
    expect(dark.tokens).toMatchObject({ '--own-pane': '#222222' });
    expect(dark.parts.cardUnread?.background).toBe('#333333');
  });

  it('sees the square corners and the marked folder of Flat fields', () => {
    const flat = BUILTIN_THEMES.find(({ id }) => id === 'builtin-flat-fields')!;
    const { tokens, parts } = readThemeLook({ ...flat, isDark: false, density: 'regular' });
    expect(tokens).toMatchObject({ '--radius-md': '2px' });
    expect(parts.avatar?.radius).toBe('0px');
    expect(parts.folderOn?.edge).toBe('var(--color-primary)');
  });
});
