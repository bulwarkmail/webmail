import { describe, expect, it } from 'vitest';
import { foldPath } from '../fold-path';

// Four parts of 100, an arrow of 10 and a "…" of 20: 430 in full.
const path = (room: number | null) => ({ widths: [100, 100, 100, 100], separator: 10, more: 20, room });
const none = { from: 1, to: 1 };

describe('foldPath', () => {
  it('shows the whole path where it fits', () => {
    expect(foldPath(none, path(430))).toEqual({ from: 1, to: 1 });
  });

  it('folds from the root side and keeps the root and the folder on screen', () => {
    expect(foldPath(none, path(429))).toEqual({ from: 1, to: 2 });
    expect(foldPath(none, path(300))).toEqual({ from: 1, to: 3 });
  });

  it('folds the root too when there is no room for it, but never the folder on screen', () => {
    expect(foldPath(none, path(200))).toEqual({ from: 0, to: 3 });
    expect(foldPath(none, path(5))).toEqual({ from: 0, to: 3 });
  });

  it('keeps what is folded anyway, also before anything is measured', () => {
    expect(foldPath({ from: 1, to: 2 }, path(1000))).toEqual({ from: 1, to: 2 });
    expect(foldPath({ from: 1, to: 2 }, path(null))).toEqual({ from: 1, to: 2 });
  });

  it('leaves a path of one part alone', () => {
    expect(foldPath({ from: 0, to: 0 }, { ...path(5), widths: [100] })).toEqual({ from: 0, to: 0 });
  });
});
