import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { FileBrowser } from '../file-browser';
import { browserProps, showRoot } from './helpers/file-browser';

// The folder sidebar's stored width: a value that is no use (hand-edited or
// left by an old version) gives the default width, as the boot skeleton
// drew it, not a width of its own.

vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/components/settings/share-collection-dialog', () => ({ ShareCollectionDialog: () => null }));
vi.mock('@/hooks/use-media-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-media-query')>()),
  useIsFullDesktop: () => true,
  useIsMobile: () => false,
}));

function renderBrowser() {
  const client = showRoot();
  render(<FileBrowser {...browserProps(client)} />);
}

const sidebar = () => document.querySelector<HTMLElement>('[data-pane="sidebar"]')!;

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

describe('Files sidebar width', () => {
  it.each(['-50', 'Infinity', 'wide'])('starts at the default width for a stored "%s"', (stored) => {
    localStorage.setItem('files-sidebar-width', stored);
    renderBrowser();
    expect(sidebar().style.width).toBe('256px');
  });

  it('keeps a usable stored width, inside the limits', () => {
    localStorage.setItem('files-sidebar-width', '1000');
    renderBrowser();
    expect(sidebar().style.width).toBe('400px');
  });
});
