import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import type { FilterRule } from '@/lib/jmap/sieve-types';
import { generateScript } from '@/lib/sieve/generator';
import { SieveEditorModal } from '../sieve-editor-modal';

const visualRule: FilterRule = {
  id: 'r1',
  name: 'Receipts',
  enabled: true,
  matchType: 'all',
  conditions: [{ field: 'from', comparator: 'contains', value: 'shop@example.com' }],
  actions: [{ type: 'move', value: 'Receipts' }],
  stopProcessing: false,
};

const handWritten = 'require ["fileinto"];\nif header :contains "Subject" "x" {\n    fileinto "X";\n}\n';

const question = () => document.querySelector('[data-inline-question]');

function renderEditor(content: string, onSave = vi.fn()) {
  render(
    <SieveEditorModal content={content} onSave={onSave} onClose={() => {}} onValidate={async () => ({ isValid: true })} />,
  );
  return onSave;
}

// The Save button stays "Save": it never turns into "Save anyway" and never
// needs a second click. Only a save that would drop the visual builder's
// rules asks, once, in the button row.
describe('SieveEditorModal after a save that was refused', () => {
  it('switches between the current script and what was typed, and loses neither', () => {
    const onCurrentShown = vi.fn();
    const editor = (conflict: { script: string } | null) => (
      <SieveEditorModal content="# theirs" conflict={conflict} onCurrentShown={onCurrentShown} onSave={vi.fn()} onClose={() => {}} onValidate={vi.fn()} />
    );
    const { rerender } = render(editor(null));
    const text = () => screen.getByLabelText('script_content');
    fireEvent.change(text(), { target: { value: '# mine' } });
    expect(screen.queryByText('changed')).toBeNull();

    rerender(editor({ script: '# theirs' }));
    expect(screen.getByText('changed')).toBeInTheDocument();
    expect(text()).toHaveValue('# mine');
    expect(onCurrentShown).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'show_current' }));
    expect(text()).toHaveValue('# theirs');
    expect(onCurrentShown).toHaveBeenCalledTimes(1);
    fireEvent.change(text(), { target: { value: '# theirs, edited' } });

    fireEvent.click(screen.getByRole('button', { name: 'show_mine' }));
    expect(text()).toHaveValue('# mine');
    fireEvent.click(screen.getByRole('button', { name: 'show_current' }));
    expect(text()).toHaveValue('# theirs, edited');
  });
});

describe('SieveEditorModal refused again over a newer script', () => {
  /** Refused once, and the current script shown. */
  function refusedOnce() {
    const editor = (conflict: { script: string } | null) => (
      <SieveEditorModal content="# start" conflict={conflict} onSave={vi.fn()} onClose={() => {}} onValidate={vi.fn()} />
    );
    const { rerender } = render(editor(null));
    fireEvent.change(screen.getByLabelText('script_content'), { target: { value: '# mine' } });
    rerender(editor({ script: '# theirs' }));
    fireEvent.click(screen.getByRole('button', { name: 'show_current' }));
    return () => rerender(editor({ script: '# newer' }));
  }
  const text = () => screen.getByLabelText('script_content');
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

  it('keeps what was typed while the current script is shown', () => {
    const refuse = refusedOnce();
    refuse();
    expect(text()).toHaveValue('# mine');
    expect(screen.getByText('changed')).toBeInTheDocument();
    click('show_current');
    expect(text()).toHaveValue('# newer');
    click('show_mine');
    expect(text()).toHaveValue('# mine');
  });

  it('keeps what was typed in the current script as well', () => {
    const refuse = refusedOnce();
    fireEvent.change(text(), { target: { value: '# theirs and mine' } });
    refuse();
    expect(text()).toHaveValue('# theirs and mine');
    click('show_mine');
    expect(text()).toHaveValue('# mine');
    click('show_current');
    expect(text()).toHaveValue('# newer');
    click('show_mine');
    expect(text()).toHaveValue('# theirs and mine');
  });
});

describe('SieveEditorModal save', () => {
  it('saves at once when the visual rules are not lost', () => {
    const onSave = renderEditor(handWritten);
    fireEvent.change(screen.getByLabelText('script_content'), { target: { value: `${handWritten}# note\n` } });

    fireEvent.click(screen.getByRole('button', { name: 'save' }));

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith(`${handWritten}# note\n`);
    expect(question()).toBeNull();
  });

  it('asks once before a script the builder cannot read replaces the visual rules', async () => {
    const onSave = renderEditor(generateScript([visualRule]));
    fireEvent.change(screen.getByLabelText('script_content'), { target: { value: handWritten } });

    fireEvent.click(screen.getByRole('button', { name: 'save' }));

    expect(await screen.findByText('overwrite_title')).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByRole('button', { name: 'save' }).at(-1)!);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(handWritten);
  });

  it('does not save when the user keeps editing', async () => {
    const onSave = renderEditor(generateScript([visualRule]));
    fireEvent.change(screen.getByLabelText('script_content'), { target: { value: handWritten } });

    fireEvent.click(screen.getByRole('button', { name: 'save' }));
    fireEvent.click(await screen.findByRole('button', { name: 'keep_editing' }));

    await waitFor(() => expect(question()).toBeNull());
    expect(onSave).not.toHaveBeenCalled();
  });
});
