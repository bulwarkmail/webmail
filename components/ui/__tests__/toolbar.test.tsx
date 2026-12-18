import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ToolbarSearch } from '../toolbar';

describe('ToolbarSearch', () => {
  it('shows the shortcut key while empty and the clear button once there is text', () => {
    const onClear = vi.fn();
    const { container, rerender } = render(
      <ToolbarSearch value="" onChange={() => {}} onClear={onClear} clearLabel="clear" shortcut="/" aria-label="search" />,
    );
    expect(container.querySelector('kbd')?.textContent).toBe('/');
    expect(screen.getByRole('searchbox').getAttribute('aria-keyshortcuts')).toBe('/');
    expect(screen.queryByRole('button', { name: 'clear' })).toBeNull();

    rerender(<ToolbarSearch value="anna" onChange={() => {}} onClear={onClear} clearLabel="clear" shortcut="/" aria-label="search" />);
    expect(container.querySelector('kbd')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'clear' }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('keeps the clear button on an empty field when asked (a phone search row)', () => {
    render(<ToolbarSearch value="" onChange={() => {}} onClear={() => {}} clearLabel="close" alwaysShowClear aria-label="search" />);
    expect(screen.getByRole('button', { name: 'close' })).toBeTruthy();
  });
});
