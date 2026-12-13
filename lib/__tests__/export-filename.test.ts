import { describe, expect, it, vi } from 'vitest';
import { exportFileStem } from '@/lib/export-filename';

describe('export file names', () => {
  it('keep letters of any script and the spaces between words', () => {
    expect(exportFileStem('Jürgen Müller', 'contact')).toBe('Jürgen Müller');
    expect(exportFileStem('John Doe', 'contact')).toBe('John Doe');
    expect(exportFileStem('李 雷', 'contact')).toBe('李 雷');
    expect(exportFileStem('Dr. Anna Berg', 'contact')).toBe('Dr. Anna Berg');
  });

  it('turn what file systems refuse into "_"', () => {
    expect(exportFileStem('a/b:c', 'contact')).toBe('a_b_c');
    expect(exportFileStem('Q4 <draft> "final"?', 'event')).toBe('Q4 _draft_ _final');
  });

  it('collapse whitespace and control characters to one space', () => {
    expect(exportFileStem('  Team\tsync\n\nweekly  ', 'event')).toBe('Team sync weekly');
    expect(exportFileStem('Team\u0000\u007fsync', 'event')).toBe('Team sync');
  });

  it('drop leading dots and trailing dots', () => {
    expect(exportFileStem('.hidden', 'event')).toBe('hidden');
    expect(exportFileStem('Notes...', 'event')).toBe('Notes');
  });

  it('cut a long title at 50 characters without splitting one', () => {
    expect(exportFileStem('x'.repeat(80), 'event')).toBe('x'.repeat(50));
    expect(exportFileStem(`${'x'.repeat(49)}🎉 party`, 'event')).toBe(`${'x'.repeat(49)}🎉`);
    expect(exportFileStem(`${'x'.repeat(49)}👩‍👩‍👧 family`, 'event')).toBe(`${'x'.repeat(49)}👩‍👩‍👧`);
    expect(exportFileStem(`${'x'.repeat(48)} y z`, 'event')).toBe(`${'x'.repeat(48)} y`);
  });

  it('stay under 100 UTF-16 units whatever the title is', () => {
    const zalgo = `e${'́'.repeat(400)}`;
    const stem = exportFileStem(zalgo, 'contact');
    expect(stem.length).toBeLessThanOrEqual(100);
    expect(stem.normalize('NFD').startsWith('é')).toBe(true);
    const lines = Array.from({ length: 50 }, (_, i) => `${'ab'[i % 2]}${'́'.repeat(5)}`).join('');
    expect(exportFileStem(lines, 'contact').length).toBeLessThanOrEqual(100);
    expect(exportFileStem('🎉'.repeat(80), 'event')).toBe('🎉'.repeat(50));
  });

  it('cut by code points where the browser has no grapheme segmenter', () => {
    vi.stubGlobal('Intl', {});
    try {
      expect(exportFileStem(`${'x'.repeat(49)}🎉 party`, 'event')).toBe(`${'x'.repeat(49)}🎉`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keep Windows device names from being taken for devices', () => {
    expect(exportFileStem('CON', 'contact')).toBe('_CON');
    expect(exportFileStem('nul', 'contact')).toBe('_nul');
    expect(exportFileStem('com1.backup', 'contact')).toBe('_com1.backup');
    expect(exportFileStem('LPT9', 'event')).toBe('_LPT9');
    expect(exportFileStem('CON .txt', 'contact')).toBe('_CON .txt');
    expect(exportFileStem('COM¹', 'contact')).toBe('_COM¹');
    expect(exportFileStem('lpt³.log', 'contact')).toBe('_lpt³.log');
    expect(exportFileStem('CONIN$', 'contact')).toBe('_CONIN$');
    expect(exportFileStem('conout$.txt', 'contact')).toBe('_conout$.txt');
    expect(exportFileStem('Console', 'contact')).toBe('Console');
    expect(exportFileStem('COM10', 'contact')).toBe('COM10');
  });

  it('fall back when nothing is left', () => {
    expect(exportFileStem(' ... ', 'event')).toBe('event');
    expect(exportFileStem('', 'contact')).toBe('contact');
  });
});
