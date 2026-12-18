import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { Button } from '../button';

describe('Button', () => {
  it('keeps the drawn size and adds a 44px hit area on coarse pointers only', () => {
    render(<Button size="icon-sm" aria-label="Hit" />);
    const button = screen.getByLabelText('Hit');
    expect(button).toHaveClass('relative', 'large-targets:after:min-h-11', 'large-targets:after:min-w-11');
    expect(button.className).not.toMatch(/(^|\s)after:/);
  });

  it('lets a positioned className replace relative', () => {
    render(<Button className="absolute bottom-4" aria-label="Fab" />);
    const button = screen.getByLabelText('Fab');
    expect(button).toHaveClass('absolute');
    expect(button).not.toHaveClass('relative');
  });
});
