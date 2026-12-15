import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FloatingComposeButton, floatingComposeShown } from '../floating-compose-button';

// The floating Compose button is left only where there is no rail: in a Pro
// pane, round, and on a phone, with its label, so the tab bar keeps its width
// for the apps.

describe('FloatingComposeButton', () => {
  it('is round in a Pro pane and opens the composer', () => {
    const onCompose = vi.fn();
    render(<FloatingComposeButton kind="pane" onCompose={onCompose} />);
    const button = screen.getByRole('button', { name: 'sidebar.compose' });
    expect(button.textContent).toBe('');
    fireEvent.click(button);
    expect(onCompose).toHaveBeenCalledTimes(1);
  });

  it('carries its label on a phone', () => {
    render(<FloatingComposeButton kind="phone" onCompose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'sidebar.compose' }).textContent).toBe('sidebar.compose');
  });
});

describe('floatingComposeShown', () => {
  const desktop = { mvShell: false, phone: false, composerOpen: false, isEmbedded: false };

  it('never shows on a desktop in the default layout, where Compose heads the rail', () => {
    expect(floatingComposeShown(desktop)).toBe(false);
  });

  it('shows in a Pro pane and on a phone', () => {
    expect(floatingComposeShown({ ...desktop, isEmbedded: true })).toBe(true);
    expect(floatingComposeShown({ ...desktop, phone: true })).toBe(true);
  });

  it('hides while a composer is open', () => {
    expect(floatingComposeShown({ ...desktop, isEmbedded: true, composerOpen: true })).toBe(false);
    expect(floatingComposeShown({ ...desktop, phone: true, composerOpen: true })).toBe(false);
  });

  it('never shows on the Mountain View desktop, whose folder column has Compose', () => {
    expect(floatingComposeShown({ ...desktop, mvShell: true, isEmbedded: true })).toBe(false);
  });
});
