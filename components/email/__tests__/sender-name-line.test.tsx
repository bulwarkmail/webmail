// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useAuthStore } from '@/stores/auth-store';
import { AddressText } from '../address-context-menu';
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

  describe('with an international domain', () => {
    const before = useAuthStore.getState();
    afterEach(() => useAuthStore.setState(before, true));

    it("reads the user's own as written and leaves anyone else's in ASCII form", () => {
      useAuthStore.setState({ username: 'me@xn--bcher-kva.de' });
      const shown = (address: string) => {
        const line = render(<SenderNameLine name="Ann" address={address} />);
        const text = render(<AddressText name="Ann" email={address} />);
        return [line.container.querySelector('[data-sender-address]')!.textContent, text.container.textContent];
      };
      expect(shown('ann@xn--bcher-kva.de')).toEqual(['<ann@bücher.de>', 'ann@bücher.de']);
      expect(shown('ann@xn--mnchen-3ya.de')).toEqual(['<ann@xn--mnchen-3ya.de>', 'ann@xn--mnchen-3ya.de']);
    });
  });

  it('shows an address that stands in for the name once', () => {
    const { container } = render(<SenderNameLine name="x7@mailer.example" address="x7@mailer.example" />);
    expect(container.textContent).toBe('x7@mailer.example');
  });
});
