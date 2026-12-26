import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { InlineNameField, type InlineNameFieldProps } from '../inline-name-field';

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));

function List(props: Partial<InlineNameFieldProps>) {
  const [naming, setNaming] = useState(true);
  return (
    <>
      <button>elsewhere</button>
      {naming ? <InlineNameField label="New folder in Archive" onSave={() => {}} {...props} onClose={() => setNaming(false)} /> : <p>closed</p>}
    </>
  );
}
const field = () => screen.getByRole('textbox', { name: 'New folder in Archive' });
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const clickElsewhere = () => act(() => screen.getByRole('button', { name: 'elsewhere' }).focus());
const taken = (name: string) => (name === 'Trash' ? 'taken' : null);

describe('a name typed in its list', () => {
  it('saves the trimmed name with Enter and closes', async () => {
    const onSave = vi.fn();
    render(<List onSave={onSave} />);
    expect(field()).toHaveFocus();
    type(' Invoices ');
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(await screen.findByText('closed')).toBeInTheDocument();
    expect(onSave).toHaveBeenCalledExactlyOnceWith('Invoices');
  });

  it('cancels with Escape, which goes no further', () => {
    const onSave = vi.fn();
    const outer = vi.fn();
    render(<div onKeyDown={outer}><List onSave={onSave} /></div>);
    type('Invoices');
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(screen.getByText('closed')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
    expect(outer).not.toHaveBeenCalled();
  });

  it.each([
    ['saves a valid name', 'Invoices', 1],
    ['cancels an empty one', '  ', 0],
    ['cancels a name that is taken', 'Trash', 0],
  ])('%s on a click elsewhere', async (_what, name, saved) => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const onSave = vi.fn();
    render(<List onSave={onSave} validate={taken} />);
    type(name);
    clickElsewhere();
    expect(await screen.findByText('closed')).toBeInTheDocument();
    expect(onSave).toHaveBeenCalledTimes(saved);
  });

  it('says why a name does not go before anything is sent', () => {
    const onSave = vi.fn();
    render(<List onSave={onSave} validate={taken} />);
    type('Trash');
    expect(field()).toHaveAccessibleDescription('taken');
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(field()).toHaveValue('Trash');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('keeps the field and the text when the server refuses, and sends it again on Enter', async () => {
    const onSave = vi.fn().mockResolvedValueOnce('refused').mockResolvedValueOnce(null);
    render(<List onSave={onSave} />);
    type('Invoices');
    fireEvent.keyDown(field(), { key: 'Enter' });
    await waitFor(() => expect(field()).toHaveAccessibleDescription('refused'));
    expect(field()).toHaveValue('Invoices');
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(await screen.findByText('closed')).toBeInTheDocument();
    expect(onSave).toHaveBeenCalledTimes(2);
  });

  it('cancels on a click elsewhere where only Enter may save', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const onSave = vi.fn();
    render(<List onSave={onSave} saveElsewhere={false} />);
    type('Invoices');
    clickElsewhere();
    expect(await screen.findByText('closed')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('tells whoever asked for the name when its list goes away', async () => {
    const onClose = vi.fn();
    const { rerender } = render(<InlineNameField label="New folder in Archive" onSave={() => {}} onClose={onClose} />);
    rerender(<p>another page</p>);
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it('saves the name when its list goes away with it', () => {
    const onSave = vi.fn();
    const { unmount } = render(<List onSave={onSave} />);
    type('Invoices');
    unmount();
    expect(onSave).toHaveBeenCalledExactlyOnceWith('Invoices');
  });
});
