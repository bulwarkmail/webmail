import { describe, it, expect } from 'vitest';
import { parseMailboxLabels, labelsForLocale, siblingLabels } from '@/lib/plugin-mailbox-labels';

const source = {
  status: 'running' as const, enabled: true, managed: true, permissions: ['admin:config'],
  mailboxLabels: parseMailboxLabels(JSON.stringify({ ru: { Bills: 'Счета', Receipts: 'Чеки' }, 'ru-KZ': { Bills: 'Платежи' } })),
};
const bills = { id: 'a', name: 'Bills' };
const name = (node: { name: string }) => node.name;

describe('administrator-provided mailbox display labels', () => {
  it('resolves exact locale first, then the base language, without guessing other translations', () => {
    expect(labelsForLocale([source], 'ru-KZ').get('Bills')).toBe('Платежи');
    expect(labelsForLocale([source], 'ru-KZ').get('Receipts')).toBe('Чеки');
    expect(labelsForLocale([source], 'ru-RU').get('Bills')).toBe('Счета');
    expect(labelsForLocale([source], 'en').size).toBe(0);
  });
  it('ignores user uploads, stopped plugins and providers without config permission', () => {
    for (const change of [{ managed: false }, { enabled: false }, { status: 'error' as const }, { permissions: [] }]) {
      expect(labelsForLocale([{ ...source, ...change }], 'ru').size).toBe(0);
    }
  });
  it('rejects invalid, oversized and directional override data', () => {
    for (const data of ['{', '[]', '{}', 44, null, '{"ru":{"Bills":7}}', '{"ru":{"Bills":"a/b"}}',
      JSON.stringify({ ru: { Bills: '\u202eabc' } }), ' '.repeat(17000) + '{"ru":{"A":"B"}}']) {
      expect(parseMailboxLabels(data)).toBeUndefined();
    }
  });
  it('reserves real names and role translations within a sibling group only', () => {
    const labels = labelsForLocale([source], 'ru');
    expect(siblingLabels([bills, { id: 'b', name: 'счета' }], labels, name)?.size).toBe(0);
    expect(siblingLabels([bills, { id: 'b', name: 'Other' }], labels, n => n.id === 'b' ? 'Счета' : n.name)?.size).toBe(0);
    expect(siblingLabels([bills], labels, name)?.get(bills)).toBe('Счета');
    expect(siblingLabels([{ ...bills, role: 'sent' }], labels, name)?.size).toBe(0);
    expect(siblingLabels([{ ...bills, id: 'shared-account-1' }], labels, name)?.size).toBe(0);
    expect(bills.name).toBe('Bills');
  });
  it('falls back for both sides of a duplicate alias', () => {
    const labels = new Map([['Bills', 'Счета'], ['Invoices', 'Счета']]);
    expect(siblingLabels([bills, { id: 'b', name: 'Invoices' }], labels, name)?.size).toBe(0);
  });
});
