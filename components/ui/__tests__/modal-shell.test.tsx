import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import React, { useState } from 'react';
import { ModalShell, type ModalShellProps } from '../modal-shell';

function Page(props: Partial<ModalShellProps>) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>opener</button>
      {open && (
        <ModalShell
          title="Title"
          backdropClassName="fixed inset-0 bg-black/50"
          className="panel"
          labelledBy="t"
          onClose={() => setOpen(false)}
          {...props}
        >
          <h2 id="t">Title</h2>
          <button type="button">first</button>
          <input aria-label="field" />
        </ModalShell>
      )}
    </>
  );
}

describe('ModalShell', () => {
  it('draws the backdrop and a labelled modal panel with the given classes', () => {
    render(<Page backdropProps={{ 'data-testid': 'backdrop' }} panelProps={{ 'data-marker': '' }} role="alertdialog" />);
    fireEvent.click(screen.getByText('opener'));
    const panel = screen.getByRole('alertdialog');
    expect(panel).toHaveAttribute('aria-modal', 'true');
    expect(panel).toHaveAttribute('aria-labelledby', 't');
    expect(panel).toHaveAttribute('data-marker', '');
    expect(panel.className).toBe('panel');
    const backdrop = screen.getByTestId('backdrop');
    expect(backdrop).toHaveAttribute('data-modal-backdrop', '');
    expect(backdrop.className).toBe('fixed inset-0 bg-black/50');
    expect(panel.parentElement).toBe(backdrop);
  });

  it('moves the focus in, closes on Escape and gives the focus back', () => {
    render(<Page />);
    const opener = screen.getByText('opener');
    opener.focus();
    fireEvent.click(opener);
    expect(document.activeElement).toBe(screen.getByText('first'));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('starts where initialFocus says', () => {
    render(<Page initialFocus={(panel) => panel.querySelector('input')} />);
    fireEvent.click(screen.getByText('opener'));
    expect(document.activeElement).toBe(screen.getByLabelText('field'));
  });

  it('leaves Escape to the modal when told to', () => {
    const onClose = vi.fn();
    render(<Page escape={false} onClose={onClose} />);
    fireEvent.click(screen.getByText('opener'));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes on a press on the backdrop only when asked, never on one in the panel', () => {
    const onClose = vi.fn();
    const { unmount } = render(<Page onClose={onClose} backdropProps={{ 'data-testid': 'backdrop' }} />);
    fireEvent.click(screen.getByText('opener'));
    fireEvent.mouseDown(screen.getByTestId('backdrop'));
    expect(onClose).not.toHaveBeenCalled();
    unmount();

    render(<Page onClose={onClose} closeOnBackdrop backdropProps={{ 'data-testid': 'backdrop' }} />);
    fireEvent.click(screen.getByText('opener'));
    fireEvent.mouseDown(screen.getByText('first'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(screen.getByTestId('backdrop'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps Tab inside the panel', () => {
    render(<Page />);
    fireEvent.click(screen.getByText('opener'));
    const field = screen.getByLabelText('field');
    field.focus();
    fireEvent.keyDown(field, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByText('first'));
  });

  it('draws nothing while closed', () => {
    render(<ModalShell open={false} title="T" onClose={() => {}} backdropClassName="b" className="p">x</ModalShell>);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
