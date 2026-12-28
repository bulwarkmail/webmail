import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { FilePreviewModal } from '../file-preview-modal';

// In an installed app (PWA) "open in new tab" hands the blob: URL to the
// system browser, which cannot load it: the button opened a blank window
// (#865). It must not be offered there; the in-app preview and download stay.

function mockDisplayMode(mode: string) {
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    matches: query === `(display-mode: ${mode})`,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })));
}

beforeEach(() => {
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:test');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** "Open in new tab", in the bar or in its menu next to other entries; null when it isn't offered. */
function newTabEntry(): HTMLElement | null {
  const menu = screen.queryByRole('button', { name: 'more_actions' });
  if (menu) fireEvent.click(menu);
  return screen.queryByRole('button', { name: 'open_in_new_tab' }) ?? screen.queryByRole('menuitem', { name: 'open_in_new_tab' });
}

function renderPng() {
  render(
    <FilePreviewModal
      name="photo.png"
      onClose={() => {}}
      onDownload={() => {}}
      getFileContent={async () => ({ blob: new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }), contentType: 'image/png' })}
    />,
  );
}

describe('FilePreviewModal open in new tab', () => {
  it('is not offered in an installed app, where the image still previews in-app', async () => {
    mockDisplayMode('standalone');
    renderPng();
    expect((await screen.findByAltText('photo.png')).getAttribute('src')).toBe('blob:test');
    expect(newTabEntry()).toBeNull();
  });
});

describe('FilePreviewModal of a reported message', () => {
  // The browser's own tab would have the links on again.
  it('offers no new tab while links are off', async () => {
    mockDisplayMode('browser');
    render(
      <FilePreviewModal
        name="photo.png"
        linksOff
        onClose={() => {}}
        onDownload={() => {}}
        getFileContent={async () => ({ blob: new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }), contentType: 'image/png' })}
      />,
    );
    await screen.findByAltText('photo.png');
    expect(newTabEntry()).toBeNull();
  });
});
