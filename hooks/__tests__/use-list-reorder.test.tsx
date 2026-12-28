import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import React, { useState } from 'react';
import { useListReorder } from '../use-list-reorder';
import { MoveButtons } from '@/components/ui/move-buttons';
import { moveItem } from '@/lib/move-item';

describe('moveItem', () => {
  it('moves an item down and up without changing the list it was given', () => {
    const list = ['a', 'b', 'c', 'd'];
    expect(moveItem(list, 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(moveItem(list, 3, 1)).toEqual(['a', 'd', 'b', 'c']);
    expect(list).toEqual(['a', 'b', 'c', 'd']);
  });
});

function List({ onMove }: { onMove?: (from: number, to: number) => void }) {
  const [items, setItems] = useState(['a', 'b', 'c']);
  const reorder = useListReorder(items.length, (from, to) => {
    onMove?.(from, to);
    setItems((prev) => moveItem(prev, from, to));
  });
  return (
    <ul>
      {items.map((item, index) => (
        <li key={item} data-testid={`row-${item}`} data-over={reorder.dragOverIndex === index || undefined} data-dragged={reorder.dragIndex === index || undefined} {...reorder.rowProps(index)}>
          {item}
          <MoveButtons index={index} count={items.length} name={item} onMove={reorder.move} />
        </li>
      ))}
    </ul>
  );
}

function dataTransfer() {
  const data: Record<string, string> = {};
  return { effectAllowed: '', dropEffect: '', setData: (k: string, v: string) => { data[k] = v; }, getData: (k: string) => data[k], data };
}

const order = () => screen.getAllByRole('listitem').map((li) => li.firstChild?.textContent);

describe('useListReorder', () => {
  it('moves a row by mouse drag, with data set so Firefox starts the drag', () => {
    render(<List />);
    const dt = dataTransfer();
    fireEvent.dragStart(screen.getByTestId('row-a'), { dataTransfer: dt });
    expect(dt.effectAllowed).toBe('move');
    expect(dt.data['text/plain']).toBe('0');
    expect(screen.getByTestId('row-a').dataset.dragged).toBe('true');
    fireEvent.dragOver(screen.getByTestId('row-c'), { dataTransfer: dt });
    expect(screen.getByTestId('row-c').dataset.over).toBe('true');
    fireEvent.drop(screen.getByTestId('row-c'), { dataTransfer: dt });
    expect(order()).toEqual(['b', 'c', 'a']);
    expect(screen.getByTestId('row-a').dataset.dragged).toBeUndefined();
    expect(screen.getByTestId('row-c').dataset.over).toBeUndefined();
  });

  it('does nothing for a drop on the row it started from', () => {
    const onMove = vi.fn();
    render(<List onMove={onMove} />);
    const dt = dataTransfer();
    fireEvent.dragStart(screen.getByTestId('row-b'), { dataTransfer: dt });
    fireEvent.drop(screen.getByTestId('row-b'), { dataTransfer: dt });
    expect(onMove).not.toHaveBeenCalled();
  });

  it('forgets a drag that ended without a drop', () => {
    const onMove = vi.fn();
    render(<List onMove={onMove} />);
    const dt = dataTransfer();
    fireEvent.dragStart(screen.getByTestId('row-a'), { dataTransfer: dt });
    fireEvent.dragEnd(screen.getByTestId('row-a'), { dataTransfer: dt });
    fireEvent.drop(screen.getByTestId('row-c'), { dataTransfer: dt });
    expect(onMove).not.toHaveBeenCalled();
  });

  it('moves a row by keyboard or tap with the Move buttons, never off the ends', () => {
    const onMove = vi.fn();
    render(<List onMove={onMove} />);
    fireEvent.click(screen.getAllByTestId('move-down')[0]);
    expect(order()).toEqual(['b', 'a', 'c']);
    fireEvent.click(screen.getAllByTestId('move-up')[2]);
    expect(order()).toEqual(['b', 'c', 'a']);
    expect(onMove).toHaveBeenCalledTimes(2);
  });
});
