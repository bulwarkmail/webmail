import { describe, expect, it } from 'vitest';
import { expectLinear } from '@/lib/__tests__/helpers/linear-time';
import { extractStructuredData } from '../extract';
import { parseLenientJson } from '../json-repair';

describe('the booking markup of one message', () => {
  it('is repaired in time that grows with its length', () => {
    for (const [label, json] of [
      ['open lists', (n: number) => '['.repeat(n)],
      ['objects without commas', (n: number) => `[${'{}'.repeat(n / 2)}`],
      ['objects with blanks between', (n: number) => `[${'{} '.repeat(n / 3)}`],
      ['one long run of blanks', (n: number) => `[{}${' '.repeat(n)}{}`],
    ] as const) {
      expectLinear(label, (n) => parseLenientJson(json(n)), 49_000);
    }
  }, 120_000);

  const block = (name: string, size: number) =>
    `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Order","orderNumber":"${name}","x":"${'x'.repeat(size)}"}</script>`;
  const numbers = (html: string) => extractStructuredData(html).map(({ item }) => (item as { orderNumber: string }).orderNumber);

  it('is read up to a total length', () => {
    expect(numbers(Array.from({ length: 20 }, (_, i) => block(String(i), 2_000)).join(''))).toHaveLength(20);
    expect(numbers(Array.from({ length: 20 }, (_, i) => block(String(i), 150_000)).join(''))).toHaveLength(6);
  });
});
