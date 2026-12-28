import { afterEach, describe, expect, it } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import { Inbox, Mail, Star } from '@/components/icons';
import { getIconStyle, isFilledPackLoaded, setIconStyle } from '@/components/icons/icon-style';

describe('iconStyle switching', () => {
  afterEach(() => {
    act(() => {
      setIconStyle('outline');
    });
  });

  it('starts in outline mode without loading the filled pack', () => {
    expect(getIconStyle()).toBe('outline');
    expect(isFilledPackLoaded()).toBe(false);
    const { container } = render(<Mail />);
    const svg = container.querySelector('svg');
    expect(svg?.getAttribute('class')).toBe('tabler-icon tabler-icon-mail');
    expect(svg?.getAttribute('fill')).toBe('none');
  });

  it('lazily swaps icons with filled variants when switched to filled, and keeps outline fallbacks and toggles', async () => {
    const { container } = render(
      <div>
        <span data-testid="mail"><Mail /></span>
        <span data-testid="inbox"><Inbox /></span>
        <span data-testid="star"><Star /></span>
      </div>,
    );

    act(() => {
      setIconStyle('filled');
    });

    await waitFor(() => {
      const mailSvg = container.querySelector('[data-testid="mail"] svg');
      expect(mailSvg?.getAttribute('class')).toContain('tabler-icon-mail-filled');
      expect(mailSvg?.getAttribute('fill')).toBe('currentColor');
    });

    expect(isFilledPackLoaded()).toBe(true);
    // Outline-only icons and state toggles stay outline.
    expect(container.querySelector('[data-testid="inbox"] svg')?.getAttribute('fill')).toBe('none');
    expect(container.querySelector('[data-testid="star"] svg')?.getAttribute('fill')).toBe('none');

    act(() => {
      setIconStyle('outline');
    });
    await waitFor(() => {
      const mailSvg = container.querySelector('[data-testid="mail"] svg');
      expect(mailSvg?.getAttribute('class')).toBe('tabler-icon tabler-icon-mail');
      expect(mailSvg?.getAttribute('fill')).toBe('none');
    });
  });
});
