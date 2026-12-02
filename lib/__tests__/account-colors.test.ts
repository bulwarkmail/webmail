import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_COLORS,
  accountColorsClash,
  accountTintKey,
  pickAccountColor,
  reassignClashingAccountColors,
} from '../account-utils';
import { cvdHue } from '../cvd-palette';

// #1968: accounts were coloured by a hash of the address, so three accounts
// could get red, pink-red and red-orange. A new account now gets a hue no
// other account has, far-apart hues first and no red; accounts stored with
// clashing colours get a new one once.

const RED = '#dc2626';
const PINK = '#db2777';
const ORANGE = '#ea580c';

function picks(count: number): string[] {
  const taken: string[] = [];
  for (let i = 0; i < count; i++) taken.push(pickAccountColor(taken));
  return taken;
}

describe('pickAccountColor', () => {
  it('gives the first seven accounts hues that do not clash', () => {
    const colors = picks(7);
    expect(new Set(colors).size).toBe(7);
    for (let i = 0; i < colors.length; i++) {
      for (let j = i + 1; j < colors.length; j++) expect(accountColorsClash(colors[i], colors[j])).toBe(false);
    }
  });

  it('gives the first five accounts five different colour-blind-safe colours', () => {
    expect(new Set(picks(5).map((c) => cvdHue(c))).size).toBe(5);
  });

  it('never gives red', () => {
    expect(ACCOUNT_COLORS).not.toContain(RED);
    for (const color of picks(12)) expect(accountColorsClash(color, RED)).toBe(false);
  });

  it('skips a hue another account has, or one close to it', () => {
    expect(pickAccountColor([])).toBe('#2563eb');
    expect(pickAccountColor(['#2563eb'])).not.toBe('#2563eb');
    // Indigo is close to blue: an account in indigo keeps blue from the next one.
    expect(pickAccountColor(['#6366f1'])).not.toBe('#2563eb');
  });
});

describe('reassignClashingAccountColors', () => {
  it('gives the red account of red, pink and orange a new colour, once', () => {
    const accounts = [{ id: 'a', avatarColor: RED }, { id: 'b', avatarColor: PINK }, { id: 'c', avatarColor: ORANGE }];
    const result = reassignClashingAccountColors(accounts);
    expect(result[0].avatarColor).not.toBe(RED);
    expect(result[1].avatarColor).toBe(PINK);
    expect(result[2].avatarColor).toBe(ORANGE);
    const colors = result.map((a) => a.avatarColor);
    expect(accountColorsClash(colors[0], colors[1]) || accountColorsClash(colors[0], colors[2])).toBe(false);
    // Run again, nothing moves.
    expect(reassignClashingAccountColors(result)).toBe(result);
  });

  it('moves the later of two accounts with the same colour', () => {
    const result = reassignClashingAccountColors([{ avatarColor: '#0d9488' }, { avatarColor: '#0d9488' }]);
    expect(result[0].avatarColor).toBe('#0d9488');
    expect(accountColorsClash(result[1].avatarColor, '#0d9488')).toBe(false);
  });

  it('leaves accounts that are told apart alone', () => {
    const accounts = [{ avatarColor: '#2563eb' }, { avatarColor: '#16a34a' }];
    expect(reassignClashingAccountColors(accounts)).toBe(accounts);
  });
});

describe('accountTintKey', () => {
  it('has a tint of its own for every account colour', () => {
    const keys = ACCOUNT_COLORS.map((c) => accountTintKey(c));
    expect(keys).not.toContain('gray-dark');
    expect(new Set(keys).size).toBe(ACCOUNT_COLORS.length);
  });
});
