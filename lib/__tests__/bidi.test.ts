import { describe, expect, it } from 'vitest';
import { shownFileName } from '@/lib/attachment-name';
import { stripBidiControls } from '@/lib/bidi';

describe('stripBidiControls', () => {
  it('removes the characters that reorder what the reader sees', () => {
    // An RTL override makes `report‮fdp.exe` read as `reportexe.pdf`.
    expect(stripBidiControls('report‮fdp.exe')).toBe('reportfdp.exe');
    expect(stripBidiControls('⁦a⁩‎b‏‪‫‬‭')).toBe('ab');
  });

  it('leaves ordinary text, including right-to-left scripts, alone', () => {
    expect(stripBidiControls('Rechnung März.pdf')).toBe('Rechnung März.pdf');
    expect(stripBidiControls('تقرير.pdf')).toBe('تقرير.pdf');
  });
});

describe('shownFileName', () => {
  it('keeps the extension in sight', () => {
    expect(shownFileName('invoice.pdf' + '\u2800'.repeat(60) + '.exe')).toBe('invoice.pdf .exe');
    expect(shownFileName('invoice.pdf' + '\u00a0'.repeat(60) + '.exe')).toBe('invoice.pdf .exe');
    expect(shownFileName('invoice\u200b.p\u2060df')).toBe('invoice.pdf');
  });

  it('leaves ordinary names alone', () => {
    for (const name of ['Rechnung März (2).pdf', 'تقرير.pdf', 'می\u200cخواهم.txt', '👩\u200d💻.png']) expect(shownFileName(name)).toBe(name);
  });
});
