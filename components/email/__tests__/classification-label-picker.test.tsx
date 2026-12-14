import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { ClassificationLabelPicker } from '../classification-label-picker';
import type { ClassificationLabel } from '@/lib/admin/organisation-policy';

const label = { id: 'internal', name: 'Internal', color: '#335577', description: '', marking: '' } as ClassificationLabel;

function press(element: Element) {
  // A real click: the press first, then the click.
  act(() => { fireEvent.mouseDown(element); });
  act(() => { fireEvent.click(element); });
}

describe('ClassificationLabelPicker', () => {
  it('closes on a click on its chip while open', () => {
    render(<ClassificationLabelPicker labels={[label]} selected={null} required={false} onPick={vi.fn()} />);
    const trigger = screen.getByTestId('composer-classification-trigger');
    press(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    press(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('composer-classification-options')).toBeNull();
  });

  it('closes on a press outside and stays open on one inside', () => {
    render(
      <>
        <ClassificationLabelPicker labels={[label]} selected={null} required={false} onPick={vi.fn()} />
        <p>elsewhere</p>
      </>,
    );
    const trigger = screen.getByTestId('composer-classification-trigger');
    press(trigger);
    act(() => { fireEvent.mouseDown(screen.getByTestId('composer-classification-options')); });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    act(() => { fireEvent.mouseDown(screen.getByText('elsewhere')); });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });
});
