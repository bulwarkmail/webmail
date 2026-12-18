import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ACCOUNT_COLORS,
  accountColorsClash,
  accountRowText,
  accountTintKey,
  getMaxAccounts,
  MAX_ACCOUNT_SLOTS,
  pickAccountColor,
  reassignClashingAccountColors,
  reorderNonDefaultIds,
  sortDefaultFirst,
  type OrderableAccount,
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

const acct = (id: string, isDefault = false): OrderableAccount => ({ id, isDefault });

describe('sortDefaultFirst', () => {
  it('pins the default account to the front, preserving the rest order', () => {
    const accounts = [acct('a'), acct('b', true), acct('c')];
    expect(sortDefaultFirst(accounts).map((a) => a.id)).toEqual(['b', 'a', 'c']);
  });

  it('does not mutate the input array', () => {
    const accounts = [acct('a'), acct('b', true)];
    const snapshot = accounts.map((a) => a.id);
    sortDefaultFirst(accounts);
    expect(accounts.map((a) => a.id)).toEqual(snapshot);
  });
});

describe('reorderNonDefaultIds', () => {
  // default 'd' stays index 0; non-defaults are a, b, c
  const accounts = [acct('d', true), acct('a'), acct('b'), acct('c')];

  it('moves a non-default onto a later position, keeping default pinned', () => {
    expect(reorderNonDefaultIds(accounts, 'a', 'c')).toEqual(['d', 'b', 'c', 'a']);
  });

  it('moves a non-default earlier', () => {
    expect(reorderNonDefaultIds(accounts, 'c', 'a')).toEqual(['d', 'c', 'a', 'b']);
  });

  it('returns null for a no-op (same id)', () => {
    expect(reorderNonDefaultIds(accounts, 'a', 'a')).toBeNull();
  });

  it('returns null when the default is dragged or targeted', () => {
    expect(reorderNonDefaultIds(accounts, 'd', 'a')).toBeNull();
    expect(reorderNonDefaultIds(accounts, 'a', 'd')).toBeNull();
  });
});

function account(id: string, displayName: string, email: string) {
  return { id, displayName, label: email, email, username: email };
}

describe('accountRowText', () => {
  it('shows the name over the address when the name is unique', () => {
    const work = account('w', 'Nora Lindqvist', 'nora@meridianlabs.example');
    const other = account('o', 'Sarah Kim', 'sarah@example.com');
    expect(accountRowText(work, [work, other])).toEqual({
      title: 'Nora Lindqvist',
      subtitle: 'nora@meridianlabs.example',
    });
  });

  it('leads with the address alone when another account has the same name', () => {
    const work = account('w', 'Nora Lindqvist', 'nora@meridianlabs.example');
    const home = account('h', ' nora lindqvist', 'nora@lindqvist.example');
    expect(accountRowText(work, [work, home])).toEqual({ title: 'nora@meridianlabs.example', subtitle: null });
    expect(accountRowText(home, [work, home])).toEqual({ title: 'nora@lindqvist.example', subtitle: null });
  });

  it('does not repeat the address when the label is the address', () => {
    const bare = { id: 'b', displayName: '', label: 'Bare@Example.com', email: 'bare@example.com', username: 'bare@example.com' };
    expect(accountRowText(bare, [bare])).toEqual({ title: 'bare@example.com', subtitle: null });
  });

  it('titles an account without any name by its address', () => {
    // Entries from an older store can lack both names.
    const unnamed = { id: 'u', email: 'u@example.com', username: 'u@example.com' } as unknown as Parameters<typeof accountRowText>[0];
    const named = account('n', 'Nora Lindqvist', 'nora@meridianlabs.example');
    expect(accountRowText(unnamed, [unnamed, named])).toEqual({ title: 'u@example.com', subtitle: null });
    expect(accountRowText(named, [unnamed, named]).title).toBe('Nora Lindqvist');
  });
});

describe('account limit protocol detection', () => {
  afterEach(() => vi.restoreAllMocks());

  it('recognizes HTTP/2 from document navigation before resources load', () => {
    vi.spyOn(performance, 'getEntriesByType').mockImplementation(type => type === 'navigation' ? [{ nextHopProtocol: 'h2' } as PerformanceResourceTiming] : []);
    expect(getMaxAccounts()).toBe(MAX_ACCOUNT_SLOTS);
  });

  it('retains the conservative cap when no multiplexed protocol was observed', () => {
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ nextHopProtocol: 'http/1.1' } as PerformanceResourceTiming]);
    expect(getMaxAccounts()).toBe(5);
  });
});
