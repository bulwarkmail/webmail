import { describe, expect, it } from 'vitest';
import { areTableColumns, DEFAULT_TABLE_COLUMNS, gridOfColumns, moveColumn, readTableColumns, toggleColumn, type TableColumn } from '@/lib/table-columns';

const ids = (columns: readonly TableColumn[]) => columns.map(({ id }) => id);

describe('table columns', () => {
  it('read from storage are known ones, each once, with a width a column can have', () => {
    expect(readTableColumns([{ id: 'subject', width: 9 }, { id: 'subject' }, { id: 'nope' }, null, { id: 'date', width: 'wide' }])).toEqual([{ id: 'subject', width: 40 }, { id: 'date' }]);
    expect(readTableColumns('x')).toBe(DEFAULT_TABLE_COLUMNS);
    expect(readTableColumns([])).toBe(DEFAULT_TABLE_COLUMNS);
  });

  it('move before or after another one', () => {
    const columns: TableColumn[] = [{ id: 'star' }, { id: 'subject', width: 200 }, { id: 'date' }];
    expect(ids(moveColumn(columns, 'date', 'star', 'before'))).toEqual(['date', 'star', 'subject']);
    expect(moveColumn(columns, 'star', 'subject', 'after')).toEqual([{ id: 'subject', width: 200 }, { id: 'star' }, { id: 'date' }]);
    expect(ids(moveColumn(columns, 'size', 'star', 'after'))).toEqual(ids(columns));
  });

  it('come back at their usual place, and the last one stays', () => {
    expect(ids(toggleColumn([{ id: 'star' }, { id: 'date' }], 'subject'))).toEqual(['star', 'subject', 'date']);
    expect(ids(toggleColumn([{ id: 'date' }], 'date'))).toEqual(['date']);
  });

  it('give the room left to the subject, or to the last one without it', () => {
    expect(gridOfColumns([{ id: 'star' }, { id: 'subject' }, { id: 'date', width: 100 }])).toBe('var(--list-icon-column, 28px) minmax(100px, 1fr) minmax(56px, 100px)');
    expect(gridOfColumns([{ id: 'sender' }, { id: 'size' }])).toBe('minmax(56px, 180px) minmax(72px, 1fr)');
  });
});

describe('columns from a theme', () => {
  it('count only as they stand', () => {
    expect(areTableColumns([{ id: 'star' }, { id: 'subject', width: 200 }])).toBe(true);
    // Eight unknown ones are not the eight a table starts with.
    expect(areTableColumns(Array.from({ length: 8 }, (_, i) => ({ id: `x${i}` })))).toBe(false);
    expect(areTableColumns([{ id: 'subject' }, { id: 'subject' }])).toBe(false);
    expect(areTableColumns([{ id: 'subject', width: 9000 }])).toBe(false);
  });
});
