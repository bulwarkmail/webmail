import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RuleEditor } from '@/components/filters/rule-editor';
import { SieveEditorModal } from '@/components/filters/sieve-editor-modal';

// R5: the filter rule and Sieve editors ask in their button row before
// dropping what was typed, whatever closes them. R4: they render in a portal on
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

  it('asks before a click outside, Escape or Cancel drops a typed name', async () => {
    const onClose = vi.fn();
    render(<RuleEditor mailboxes={[]} onSave={vi.fn()} onClose={onClose} />);
    fireEvent.click(document.querySelector<HTMLElement>('[data-intent="other"]')!);
    fireEvent.change(screen.getByLabelText('rule_name'), { target: { value: 'Newsletters' } });

    clickOutside();
    expect(await screen.findByRole('button', { name: 'keep_editing' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'save' }).closest('.hidden')).not.toBeNull();
    pressEscape();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'keep_editing' })).toBeNull());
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

  it('takes a second click on the cross as Keep editing, but not the second half of a double click', async () => {
    const onClose = vi.fn();
    render(<RuleEditor mailboxes={[]} onSave={vi.fn()} onClose={onClose} />);
    fireEvent.click(document.querySelector<HTMLElement>('[data-intent="other"]')!);
    fireEvent.change(screen.getByLabelText('rule_name'), { target: { value: 'Newsletters' } });
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
    try {
      const cross = screen.getByRole('button', { name: 'close' });
      fireEvent.click(cross);
      await screen.findByRole('button', { name: 'discard' });
      now.mockReturnValue(1100);
      fireEvent.click(cross);
      expect(screen.getByRole('button', { name: 'discard' })).toBeTruthy();
      now.mockReturnValue(2000);
      fireEvent.click(cross);
      await waitFor(() => expect(screen.queryByRole('button', { name: 'discard' })).toBeNull());
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      now.mockRestore();
    }
  });

  it('asks when the first step is closed after going back to it with input', async () => {
    const onClose = vi.fn();
    render(<RuleEditor mailboxes={[]} onSave={vi.fn()} onClose={onClose} />);
    fireEvent.click(document.querySelector<HTMLElement>('[data-intent="other"]')!);
    fireEvent.change(screen.getByLabelText('rule_name'), { target: { value: 'Newsletters' } });
    fireEvent.click(screen.getByRole('button', { name: 'back' }));
    pressEscape();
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
  it('asks before a click outside drops an edited script', async () => {
    const onClose = vi.fn();
    render(<SieveEditorModal content="keep;" onSave={vi.fn()} onClose={onClose} onValidate={vi.fn()} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'keep;\nstop;' } });

    clickOutside();
    fireEvent.click(await screen.findByRole('button', { name: 'discard' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
