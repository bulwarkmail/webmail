import { describe, expect, it } from 'vitest';
import { exportFileStem } from '@/lib/export-filename';

describe('export file names', () => {
  it('keep letters of any script instead of turning them into underscores', () => {
    expect(exportFileStem('Jürgen Müller', 'contact')).toBe('Jürgen_Müller');
    expect(exportFileStem('李 雷', 'contact')).toBe('李_雷');
    expect(exportFileStem('a/b:c', 'contact')).toBe('a_b_c');
  });

  it('drop control characters, leading dots and the tail of a long title', () => {
    expect(exportFileStem('Team\tsync\nweekly', 'event')).toBe('Team_sync_weekly');
    expect(exportFileStem('.hidden', 'event')).toBe('hidden');
    expect(exportFileStem('x'.repeat(80), 'event')).toBe('x'.repeat(50));
  });

  it('fall back when nothing is left', () => {
    expect(exportFileStem(' ... ', 'event')).toBe('event');
    expect(exportFileStem('', 'contact')).toBe('contact');
  });
});
