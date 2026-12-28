// @vitest-environment node
import { expect, it } from 'vitest';
import { applyLitePolicy } from '@/lib/lite-config';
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

it.each([['the server', completePolicy], ['Lite', applyLitePolicy]])('does not offer the package of a theme that was hidden (%s)', (_where, read) => {
  const { themePolicy } = read({
    themePolicy: { ...DEFAULT_THEME_POLICY, disabledBuiltinThemes: ['builtin-nord', 'builtin-qui'], disabledThemes: ['corp'] },
  });
  expect(themePolicy.disabledBuiltinThemes).toEqual(['builtin-qui']);
  expect(themePolicy.disabledThemes).toEqual(['corp', 'nord']);
});
