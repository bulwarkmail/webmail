import { act, render, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

// A file of its own: the whole set, once loaded, stays loaded for the module.
const set = vi.hoisted(() => ({ offline: true }));
vi.mock('@tabler/icons-react', async (importOriginal) => {
  const real = await importOriginal<typeof import('@tabler/icons-react')>();
  return { ...real, get icons() { if (set.offline) throw new Error('Failed to fetch'); return real.icons; } };
});
const { iconForName } = await import('../named');

it('draws an icon that could not be loaded once the connection is back', async () => {
  const Icon = iconForName('brand-mastodon')!;
  const { container } = render(<Icon />);
  await act(async () => {});
  expect(container.querySelector('svg path')).toBeNull();
  set.offline = false;
  act(() => { window.dispatchEvent(new Event('online')); });
  await waitFor(() => expect(container.querySelector('svg path')).not.toBeNull(), { timeout: 10_000 });
});
