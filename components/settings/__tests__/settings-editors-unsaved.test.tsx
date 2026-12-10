import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RuleEditor } from '@/components/filters/rule-editor';
import { SieveEditorModal } from '@/components/filters/sieve-editor-modal';

// R5: the filter rule and Sieve editors ask "Discard changes?"
// before dropping what was typed, whatever closes them, and ignore a click
// outside while they hold unsaved input. R4: they render in a portal on
// <body>, so their backdrop covers the whole window.

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

/** The dimmed backdrop around the open dialog. */
function backdrop(): HTMLElement {
  const dialogs = screen.getAllByRole('dialog');
  return dialogs[dialogs.length - 1].parentElement as HTMLElement;
}

function clickOutside() {
  const el = backdrop();
  fireEvent.mouseDown(el);
  fireEvent.click(el);
}

function pressEscape() {
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
}

describe('filter rule dialog', () => {
  it('closes on Escape without asking while nothing was typed', async () => {
    const onClose = vi.fn();
    render(<RuleEditor mailboxes={[]} onSave={vi.fn()} onClose={onClose} />);
    pressEscape();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'discard' })).toBeNull();
  });

  it('ignores a click outside and asks before Escape drops a typed name', async () => {
    const onClose = vi.fn();
    render(<RuleEditor mailboxes={[]} onSave={vi.fn()} onClose={onClose} />);
    fireEvent.click(document.querySelector<HTMLElement>('[data-intent="other"]')!);
    fireEvent.change(screen.getByLabelText('rule_name'), { target: { value: 'Newsletters' } });

    clickOutside();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('Newsletters')).toBeTruthy();

    pressEscape();
    fireEvent.click(await screen.findByRole('button', { name: 'keep_editing' }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('Newsletters')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    fireEvent.click(await screen.findByRole('button', { name: 'discard' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('renders in a portal on body', () => {
    const { container } = render(<RuleEditor mailboxes={[]} onSave={vi.fn()} onClose={vi.fn()} />);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(screen.getByRole('dialog').closest('body')).toBe(document.body);
  });
});

describe('Sieve editor', () => {
  it('asks before Escape drops an edited script, and ignores a click outside', async () => {
    const onClose = vi.fn();
    render(<SieveEditorModal content="keep;" onSave={vi.fn()} onClose={onClose} onValidate={vi.fn()} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'keep;\nstop;' } });

    clickOutside();
    expect(onClose).not.toHaveBeenCalled();

    pressEscape();
    fireEvent.click(await screen.findByRole('button', { name: 'discard' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
