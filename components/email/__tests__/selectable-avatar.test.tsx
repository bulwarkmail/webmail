import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { SelectableAvatar } from '../selectable-avatar';

// Isolate from the real Avatar (image fetching, libravatar hashing) — we only
// care about the selection wrapper behaviour here.
vi.mock('@/components/ui/avatar', () => ({
  Avatar: (props: { name?: string }) => <span data-testid="avatar">{props.name}</span>,
}));

describe('SelectableAvatar', () => {
  it('renders the wrapped avatar', () => {
    render(<SelectableAvatar name="Marta" checked={false} onToggle={() => {}} selectLabel="Select" />);
    expect(screen.getByTestId('avatar')).toHaveTextContent('Marta');
  });

  it('fires onToggle and stops propagation when the avatar is clicked', () => {
    const onToggle = vi.fn();
    const onRowClick = vi.fn();
    render(
      <div onClick={onRowClick}>
        <SelectableAvatar name="Marta" checked={false} onToggle={onToggle} selectLabel="Select" />
      </div>,
    );
    fireEvent.click(screen.getByRole('checkbox'));
    expect(onToggle).toHaveBeenCalledTimes(1);
    // Clicking the avatar must not bubble up to open/select the row.
    expect(onRowClick).not.toHaveBeenCalled();
  });

  // A hover looked like "selected": the same filled check showed on both.
  it('shows the filled check only when selected, and an empty circle on hover', () => {
    const { rerender } = render(
      <SelectableAvatar name="Marta" checked={false} onToggle={() => {}} selectLabel="Select" />,
    );
    expect(screen.queryByTestId('avatar-check')).toBeNull();
    const hover = screen.getByTestId('avatar-check-hover');
    expect(hover.className.split(/\s+/)).toContain('group-hover/select:opacity-100');
    // And from the keyboard.
    expect(hover.className.split(/\s+/)).toContain('group-focus-visible/select:opacity-100');
    expect(hover.querySelector('svg')).toBeNull();
    // The hover circle sat on an opaque page-coloured disc, a black hole on a
    // hovered row in dark mode. The avatar fades out instead and the circle
    // lets the row's own background through.
    const hoverClasses = hover.className.split(/\s+/);
    expect(hoverClasses).not.toContain('bg-background');
    expect(hoverClasses).toContain('bg-foreground/10');
    const face = screen.getByTestId('avatar-face').className.split(/\s+/);
    expect(face).toContain('group-hover/select:opacity-0');
    expect(face).toContain('group-focus-visible/select:opacity-0');
    rerender(<SelectableAvatar name="Marta" checked onToggle={() => {}} selectLabel="Select" />);
    expect(screen.getByTestId('avatar-check').querySelector('svg')).not.toBeNull();
    expect(screen.queryByTestId('avatar-check-hover')).toBeNull();
    expect(screen.getByTestId('avatar-face').className).not.toContain('group-hover/select:opacity-0');
  });

  it('reflects the checked state via aria-checked', () => {
    const { rerender } = render(
      <SelectableAvatar name="Marta" checked={false} onToggle={() => {}} selectLabel="Select" />,
    );
    expect(screen.getByRole('checkbox')).toHaveAttribute('aria-checked', 'false');
    rerender(<SelectableAvatar name="Marta" checked onToggle={() => {}} selectLabel="Select" />);
    expect(screen.getByRole('checkbox')).toHaveAttribute('aria-checked', 'true');
  });
});
