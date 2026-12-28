import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { NumberInput } from '../number-input';

function setup(initial: number) {
  const onChange = vi.fn();
  function Harness() {
    const [value, setValue] = useState(initial);
    return <NumberInput aria-label="n" min={60} max={10080} value={value} onChange={(n) => { onChange(n); setValue(n); }} />;
  }
  render(<Harness />);
  const field = screen.getByLabelText('n') as HTMLInputElement;
  return { field, onChange, type: (value: string) => fireEvent.change(field, { target: { value } }) };
}

describe('NumberInput', () => {
  it('can be emptied and retyped, handing on only numbers within the limits', () => {
    const { field, onChange, type } = setup(90);
    for (const text of ['', '1', '12', '120']) {
      type(text);
      expect(field.value).toBe(text);
    }
    expect(onChange.mock.calls).toEqual([[120]]);
  });

  it('corrects the number when the field is left, and keeps the last one when it is empty', () => {
    const { field, onChange, type } = setup(90);
    type('5');
    fireEvent.blur(field);
    expect(field.value).toBe('60');
    expect(onChange).toHaveBeenLastCalledWith(60);
    type('');
    fireEvent.blur(field);
    expect(field.value).toBe('60');
  });
});
