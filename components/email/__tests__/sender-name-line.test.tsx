// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SenderNameLine } from '../sender-name-line';

describe('the sender of a conversation message', () => {
  it('shows the whole address beside a name of any length, in a line that grows rather than clips', () => {
    const { container } = render(<SenderNameLine name={'Customer Service '.repeat(20)} address="x7@mailer.example" />);
    const line = container.querySelector<HTMLElement>('[data-sender-line]')!;
    expect(line.querySelector('[data-sender-address]')!.textContent).toBe('<x7@mailer.example>');
    expect(line.className).not.toMatch(/overflow-hidden|\bh-\d/);
    expect(line.querySelector('[data-sender-address]')!.className).not.toMatch(/truncate|nowrap/);
    expect(line.querySelector('[data-sender-name] > span')!.className).toContain('truncate');
  });

  it('shows an address that stands in for the name once', () => {
    const { container } = render(<SenderNameLine name="x7@mailer.example" address="x7@mailer.example" />);
    expect(container.textContent).toBe('x7@mailer.example');
  });
});
