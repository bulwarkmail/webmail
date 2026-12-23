import { describe, expect, it } from 'vitest';
import { inlinePieces } from '../markdown-inline';
import { expectLinear } from './helpers/linear-time';

const shown = (line: string) => inlinePieces(line).map((piece) => (piece.kind === 'text' ? piece.text : `${piece.kind}(${piece.text})`)).join('|');

describe('inlinePieces', () => {
  it('finds bold, code and italic text', () => {
    expect(shown('plain')).toBe('plain');
    expect(shown('a **b** `c *d*` *e* f')).toBe('a |bold(b)| |code(c *d*)| |italic(e)| f');
    expect(shown('**a***b*')).toBe('bold(a)|italic(b)');
    expect(shown('*a **b** c*')).toBe('italic(a **b** c)');
    expect(shown('2 * 3 and `open **x')).toBe('2 * 3 and `open **x');
    expect(inlinePieces('')).toEqual([]);
  });

  it('takes time in step with a long line', () => {
    for (const unit of ['*', '**', '*a ', '*a* ', '**a** ', '`a` ', '**a***b ', '`**` ', '`', '** ', '*a**', '*\u2028']) {
      expectLinear(JSON.stringify(unit), (n) => inlinePieces(unit.repeat(n / unit.length)), 30_000);
    }
  }, 120_000);
});
