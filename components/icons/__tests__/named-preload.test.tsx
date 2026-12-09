import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { iconForName, preloadIcons } from '../named';

// A file of its own: the whole set, once loaded, stays loaded for the module.
describe('loading icons by name ahead of their first render', () => {
  it('leaves the whole set alone when every name is curated or empty', () => {
    expect(preloadIcons(['user', 'check', undefined, null, ''])).toBeNull();
  });

  it('loads the whole set for a name outside the curated ones, so that icon draws on its first render', async () => {
    const loading = preloadIcons(['user', 'brand-mastodon']);
    expect(loading).not.toBeNull();
    await loading;
    const Icon = iconForName('brand-mastodon')!;
    const { container } = render(<Icon />);
    expect(container.querySelector('svg path')).not.toBeNull();
  }, 30_000);
});
