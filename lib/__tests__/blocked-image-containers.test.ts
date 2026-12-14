/**
 * Collapsing the cells that only held blocked pictures, on every message
 * opened with remote content blocked: linear in the number of pictures, and
 * the same output as before for ordinary mail.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { expectLinear } from './helpers/linear-time';
import { collapseBlockedImageContainers } from '../email-external-resources';
import { sanitizeEmailBodyForIframe } from '../email-sanitization';

const blockedImage = (i: number) => `<img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" data-blocked-src="https://t.example/${i}.gif" alt="" style="display: none;">`;
const oneCell = (n: number) => `<table><tbody><tr><td>${Array.from({ length: n }, (_, i) => blockedImage(i)).join('')}</td></tr></tbody></table>`;

/** A newsletter: styled cells, links, single pictures, rows of icons, pictures next to text, wrapper divs. */
function newsletter(): string {
  const rows: string[] = [];
  for (let r = 0; r < 300; r++) {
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

describe('collapsing cells of blocked pictures', () => {
  it('grows linearly with the pictures in one cell', () => {
    expectLinear('5,000 to 20,000 pictures', (n) => collapseBlockedImageContainers(oneCell(n)), 5_000);
    expectLinear('20,000 to 80,000 pictures', (n) => collapseBlockedImageContainers(oneCell(n)), 20_000);
  }, 300_000);

  it('collapses a cell of many pictures once, as before', () => {
    const out = collapseBlockedImageContainers(oneCell(3));
    expect(out).toContain('<td data-blocked-collapsed-style="display: none; height: 0px; padding: 0px; overflow: hidden;" style="display: none; height: 0px; padding: 0px; overflow: hidden;">');
  });

  it('gives ordinary mail the same output as before', () => {
    const { html, blockedExternalContent } = sanitizeEmailBodyForIframe(newsletter(), true);
    expect(blockedExternalContent).toBe(true);
    // The output of the code before the cells were judged once each.
    expect(sha(html)).toBe('7a1afe2081680eece2f3de567a97f91d8f4e6f9ce3070a6f871cf86e8ff3c569');
  }, 60_000);
});
