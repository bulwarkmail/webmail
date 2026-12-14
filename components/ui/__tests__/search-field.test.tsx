import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { SearchField } from '../search-field';

describe('SearchField', () => {
  it('names the field by its label, shows it as placeholder and passes typing on', () => {
    const onChange = vi.fn();
    render(<SearchField label="Search templates" value="" onChange={onChange} className="h-9" />);
    const field = screen.getByRole('textbox', { name: 'Search templates' });
    expect(field).toHaveAttribute('placeholder', 'Search templates');
    expect(field.className).toContain('ps-9');
    expect(field.className).toContain('h-9');
    fireEvent.change(field, { target: { value: 'x' } });
    expect(onChange).toHaveBeenCalled();
  });

  it('sits in a relative box unless told otherwise', () => {
    const { container, rerender } = render(<SearchField label="Find" />);
    expect((container.firstChild as HTMLElement).className).toBe('relative');
    rerender(<SearchField label="Find" wrapperClassName="relative mb-2" />);
    expect((container.firstChild as HTMLElement).className).toBe('relative mb-2');
  });
});
