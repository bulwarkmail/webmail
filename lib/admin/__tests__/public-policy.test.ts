import { describe, expect, it } from 'vitest';
import { publicPolicy } from '../public-policy';
import { DEFAULT_POLICY, type SignInTheme } from '../types';

// The text settings of bulwarkmail/native that the webmail does not have
// (src/stores/settings-store.ts, releases 0.1.88 to 0.1.101). Written out here
// so that dropping one from APP_TEXT_SETTING_KEYS fails.
const APP_TEXT_KEYS = [
  'activeThemeId', 'attachmentPosition', 'calendarDefaultView', 'calendarTimeFormat', 'filesDefaultSortDir',
  'filesDefaultSortKey', 'filesDefaultViewMode', 'filesFolderLayout', 'mobileFontSize', 'openAtStart',
  'quietHoursEnd', 'quietHoursStart', 'readingPane', 'swipeMode', 'theme',
];

describe('publicPolicy', () => {
  it('keeps the locks and defaults the mobile app reads with a password sign-in', () => {
    const defaults = Object.fromEntries(APP_TEXT_KEYS.map((key) => [key, 'x']));
    const restrictions = Object.fromEntries(APP_TEXT_KEYS.map((key) => [key, { locked: true, value: 'x' }]));
    const answer = publicPolicy({ ...DEFAULT_POLICY, defaults, restrictions }, null);
    expect(answer.defaults).toEqual(defaults);
    expect(answer.restrictions).toEqual(restrictions);
  });

  it('keeps the sign-in page\'s theme among the forced ones', () => {
    const policy = { ...DEFAULT_POLICY, forceEnabledThemes: ['corp', 'other', 'builtin-onyx'] };
    expect(publicPolicy(policy, { id: 'corp' } as SignInTheme).forceEnabledThemes).toEqual(['corp', 'builtin-onyx']);
    expect(publicPolicy(policy, null).forceEnabledThemes).toEqual(['builtin-onyx']);
  });

  it('passes the lock and yes/no or number values of a setting nobody listed, and no text or list', () => {
    const answer = publicPolicy({
      ...DEFAULT_POLICY,
      defaults: { requireBiometrics: true, lockAfter: 5, note: 'internal', hosts: ['internal'] },
      restrictions: {
        requireBiometrics: { locked: true, value: true },
        server: { locked: true, value: 'internal', allowedValues: ['internal'] },
      },
    }, null);
    expect(answer.defaults).toEqual({ requireBiometrics: true, lockAfter: 5 });
    expect(answer.restrictions).toEqual({ requireBiometrics: { locked: true, value: true }, server: { locked: true } });
  });
});
