/**
 * Collapsing the cells that only held blocked pictures, on every message
 * opened with remote content blocked: each cell is judged once however many
 * pictures it holds, and ordinary mail gets the same output as before.
 */
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { collapseBlockedImageContainers } from '../email-external-resources';
import { sanitizeEmailBodyForIframe } from '../email-sanitization';

const blockedImage = (i: number) => `<img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" data-blocked-src="https://t.example/${i}.gif" alt="" style="display: none;">`;
const oneCell = (n: number) => `<table><tbody><tr><td>${Array.from({ length: n }, (_, i) => blockedImage(i)).join('')}</td></tr></tbody></table>`;

/** A newsletter: styled cells, links, single pictures, rows of icons, pictures next to text, wrapper divs. */
function newsletter(): string {
  const rows: string[] = [];
  for (let r = 0; r < 2; r++) {
    const cells: string[] = [];
    for (let c = 0; c < 10; c++) {
      const i = r * 10 + c;
      const style = `padding:${c}px 12px;font-family:"Segoe UI",Arial;color:#333;border:1px solid #ddd`;
      if (c === 0) cells.push(`<td style="${style.replace(/"/g, '&quot;')}"><img src="https://cdn.example.com/hero${i}.png" width="600"></td>`);
      else if (c === 1) cells.push(`<td style="text-align:center">${[1, 2, 3].map((k) => `<img src="https://cdn.example.com/icon${k}.png" width="24">`).join(' ')}</td>`);
      else if (c === 2) cells.push(`<td><img src="https://cdn.example.com/p${i}.png"> Read the story</td>`);
      else if (c === 3) cells.push(`<td><div style="margin:0"><img src="https://cdn.example.com/d${i}.png"></div></td>`);
      else if (c === 4) cells.push(`<td><a href="https://example.com/${i}"><img src="https://cdn.example.com/l${i}.png"></a></td>`);
      else if (c === 5) cells.push(`<th style="background:#f4f4f4">&nbsp;<img src="https://cdn.example.com/s${i}.png">&nbsp;</th>`);
      else cells.push(`<td style="${style.replace(/"/g, '&quot;')}">Item ${i} <b>bold</b></td>`);
    }
    rows.push(`<tr>${cells.join('')}</tr>`);
  }
  return `<table width="600" cellpadding="0">${rows.join('')}</table><div><img src="https://t.example/open.gif" width="1" height="1"></div>`;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

afterEach(() => { vi.restoreAllMocks(); });

describe('collapsing cells of blocked pictures', () => {
  // Judging the cell again per picture read the whole cell once per picture:
  // quadratic, and a mail with thousands of pictures in one cell stalled the reader.
  it('judges a cell once, however many pictures it holds', () => {
    const lookups = vi.spyOn(Element.prototype, 'querySelector');
    collapseBlockedImageContainers(oneCell(1));
    const forOne = lookups.mock.calls.length;
    lookups.mockClear();
    collapseBlockedImageContainers(oneCell(100));
    expect(lookups.mock.calls.length).toBe(forOne);
  });

  it('collapses a cell of many pictures once, as before', () => {
    const out = collapseBlockedImageContainers(oneCell(3));
    expect(out).toContain('<td data-blocked-collapsed-style="display: none; height: 0px; padding: 0px; overflow: hidden;" style="display: none; height: 0px; padding: 0px; overflow: hidden;">');
  });

  it('gives ordinary mail the same output as before', () => {
    const { html, blockedExternalContent } = sanitizeEmailBodyForIframe(newsletter(), true);
    expect(blockedExternalContent).toBe(true);
    // The output of the code before the cells were judged once each.
    expect(sha(html)).toBe('d9806176040649db8dd95cce89a05fdbf4a9091511410debe56fc2b8178da194');
  });
});
