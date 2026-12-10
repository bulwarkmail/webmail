import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Download, Mail, Trash2 } from '@/components/icons';
import { SelectionBar, SelectionPane, type SelectionAction } from '../selection-pane';

// The selection's side pane (Contacts, Files) and its phone bar: one list of
// actions, the primary one as a button, the rest as labelled rows or a menu.

const actions = (over: Partial<Record<string, Partial<SelectionAction>>> = {}): SelectionAction[] => [
  { key: 'export', label: 'Export', icon: Download, onClick: vi.fn(), ...over.export },
  { key: 'delete', label: 'Delete', icon: Trash2, onClick: vi.fn(), destructive: true, shortcut: 'Del', keyshortcuts: 'Delete', ...over.delete },
];

describe('SelectionPane', () => {
  it('names the selection, leads with the primary action and lists the rest as rows', () => {
    const send = vi.fn();
    const list = actions();
    render(<SelectionPane title="2 selected" subtitle="Ada, Ben" primary={{ key: 'send', label: 'Send email', icon: Mail, onClick: send }} actions={list} onClear={vi.fn()} />);
    const pane = screen.getByRole('region', { name: '2 selected' });
    expect(within(pane).getByRole('heading', { name: '2 selected' })).toBeInTheDocument();
    expect(pane.textContent).toContain('Ada, Ben');
    fireEvent.click(screen.getByRole('button', { name: 'Send email' }));
    expect(send).toHaveBeenCalled();
    const rows = Array.from(pane.querySelectorAll('[data-selection-row] button')).map((b) => b.textContent);
    expect(rows).toEqual(['Export', 'Delete']);
    const del = screen.getByRole('button', { name: 'Delete' });
    expect(del).toHaveAttribute('aria-keyshortcuts', 'Delete');
    expect(del.className).toContain('text-destructive');
    fireEvent.click(del);
    expect(list[1].onClick).toHaveBeenCalled();
  });

  it('takes no second click on a running action', () => {
    const list = actions({ export: { busy: true } });
    render(<SelectionPane title="2 selected" actions={list} onClear={vi.fn()} />);
    const busy = screen.getByRole('button', { name: 'Export' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
  });

  it('clears the selection from its last line', () => {
    const onClear = vi.fn();
    render(<SelectionPane title="2 selected" actions={[]} onClear={onClear} />);
    const clear = screen.getByTestId('selection-pane-clear');
    expect(clear).toHaveAttribute('aria-keyshortcuts', 'Escape');
    fireEvent.click(clear);
    expect(onClear).toHaveBeenCalled();
  });
});

describe('SelectionBar (phone)', () => {
  it('shows the count and the primary action, and the rest in its menu', () => {
    const list = actions();
    const send = vi.fn();
    const onClear = vi.fn();
    render(<SelectionBar count="2 selected" primary={{ key: 'send', label: 'Send email', icon: Mail, onClick: send }} actions={list} onClear={onClear} />);
    expect(screen.getByRole('toolbar', { name: '2 selected' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send email' }));
    expect(send).toHaveBeenCalled();
    expect(screen.queryByRole('menuitem', { name: /Export/ })).toBeNull();
    fireEvent.click(screen.getByTestId('selection-bar-more'));
    const items = screen.getAllByRole('menuitem').map((i) => i.textContent);
    expect(items).toEqual(['Export', 'Delete']);
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete/ }));
    expect(list[1].onClick).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'batch_actions.clear_selection' }));
    expect(onClear).toHaveBeenCalled();
  });
});
