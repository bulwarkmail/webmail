// @vitest-environment node
import { expect, it } from 'vitest';
import { completePolicy } from '../config-manager';
import { DEFAULT_THEME_POLICY } from '../types';

it('names a theme that moved to the directory by its new id, as default and as forced', () => {
  const policy = completePolicy({
    themePolicy: { ...DEFAULT_THEME_POLICY, defaultThemeId: 'builtin-catppuccin' },
    forceEnabledThemes: ['builtin-nord', 'nord', 'builtin-onyx'],
  });
  expect(policy.themePolicy.defaultThemeId).toBe('catppuccin');
  expect(policy.forceEnabledThemes).toEqual(['nord', 'builtin-onyx']);
});
