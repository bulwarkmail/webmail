import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FilePreviewModal } from '../file-preview-modal';
import { PreviewArea } from '../preview-area';
import { ZoomableImage } from '../zoomable-image';
import { isAppShortcutBlocked, isMailCovered } from '@/lib/keyboard';
import { isUndoKey } from '@/hooks/use-undo-shortcut';
import { PaneIdContext, ProTabFocusContext } from '@/hooks/use-pane-context';

vi.mock('@/lib/standalone-display', () => ({ canOpenUrlInNewWindow: () => false }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const never = () => new Promise<{ blob: Blob; contentType: string }>(() => {});

function Mail({ onClose = () => {} }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <input aria-label="Search mail" />
      <div style={{ position: 'relative' }}>
        <section inert={open}><button onClick={() => setOpen(true)}>statement.pdf</button></section>
        {open && (
          <PreviewArea>
            <FilePreviewModal name="statement.pdf" layer="area" onClose={() => { onClose(); setOpen(false); }} onDownload={vi.fn()} getFileContent={never} />
          </PreviewArea>
        )}
      </div>
    </div>
  );
}

function openIt() {
  const opener = screen.getByRole('button', { name: 'statement.pdf' });
  opener.focus();
  fireEvent.click(opener);
  return opener;
}

describe('an attachment shown in the mail area', () => {
  it('is a named region beside the page, not a dialog over it', () => {
    render(<Mail />);
    openIt();
    const region = screen.getByRole('region', { name: 'statement.pdf' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(region.className).not.toMatch(/fixed/);
    expect(region).toHaveFocus();
  });

  it('goes back with its first button, and the focus returns to the attachment', () => {
    render(<Mail />);
    const opener = openIt();
    const first = screen.getByRole('region', { name: 'statement.pdf' }).querySelector('button');
    expect(first).toHaveAccessibleName('close_preview');
    fireEvent.click(first!);
    expect(screen.queryByRole('region', { name: 'statement.pdf' })).toBeNull();
    expect(opener).toHaveFocus();
  });

  it('closes with Escape, but not with an Escape typed in the search beside it', () => {
    const onClose = vi.fn();
    render(<Mail onClose={onClose} />);
    openIt();
    fireEvent.keyDown(screen.getByLabelText('Search mail'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes with Escape from a tab beside it, but not from an open menu there', () => {
    const onClose = vi.fn();
    render(<><button>Tab of the message</button><button aria-haspopup="menu" aria-expanded="false">Account</button><Mail onClose={onClose} /></>);
    openIt();
    const account = screen.getByRole('button', { name: 'Account' });
    account.setAttribute('aria-expanded', 'true');
    fireEvent.keyDown(account, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    account.setAttribute('aria-expanded', 'false');
    fireEvent.keyDown(screen.getByRole('button', { name: 'Tab of the message' }), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('leaves the focus in the search when it closes because of a search', () => {
    const { rerender } = render(<><input aria-label="Search mail" /><PreviewArea><p>file</p></PreviewArea></>);
    const search = screen.getByLabelText('Search mail');
    act(() => search.focus());
    rerender(<><input aria-label="Search mail" /></>);
    expect(search).toHaveFocus();
  });

  it('covers the mail for its shortcuts and Undo until it closes, and leaves the folders their keys', () => {
    render(<Mail />);
    const undo = () => isUndoKey(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }), true);
    expect(isMailCovered()).toBe(false);
    expect(undo()).toBe(true);
    openIt();
    expect(isMailCovered()).toBe(true);
    expect(undo()).toBe(false);
    expect(isAppShortcutBlocked(new KeyboardEvent('keydown', { key: 'ArrowRight' }))).toBe(false);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(isMailCovered()).toBe(false);
  });

  it('covers the mail before its viewer has loaded', () => {
    render(<PreviewArea>{null}</PreviewArea>);
    expect(isMailCovered()).toBe(true);
  });

  it('stays open on a click beside the picture', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:picture');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const onClose = vi.fn();
    render(<PreviewArea><FilePreviewModal name="picture.png" layer="area" onClose={onClose} onDownload={vi.fn()} getFileContent={async () => ({ blob: new Blob(['x'], { type: 'image/png' }), contentType: 'image/png' })} /></PreviewArea>);
    const box = (await screen.findByAltText('picture.png')).parentElement!;
    vi.advanceTimersByTime(1000);
    fireEvent.pointerDown(box, { pointerId: 1, clientX: 5, clientY: 5, button: 0 });
    fireEvent.pointerUp(box, { pointerId: 1, clientX: 5, clientY: 5, button: 0 });
    vi.advanceTimersByTime(1000);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('turns the picture only for keys pressed in it, in the tab in front', () => {
    const turned = () => screen.getByAltText('picture').style.transform.includes('rotate(90deg)');
    const { unmount } = render(<><button>Inbox</button><PreviewArea><ZoomableImage src="data:," alt="picture" /></PreviewArea></>);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Inbox' }), { key: 'r' });
    expect(turned()).toBe(false);
    fireEvent.keyDown(document.body, { key: 'r' });
    expect(turned()).toBe(true);
    unmount();
    render(
      <PaneIdContext.Provider value="main">
        <ProTabFocusContext.Provider value={false}><PreviewArea><ZoomableImage src="data:," alt="picture" /></PreviewArea></ProTabFocusContext.Provider>
      </PaneIdContext.Provider>,
    );
    fireEvent.keyDown(document.body, { key: 'r' });
    expect(turned()).toBe(false);
  });

  it('leaves the keys alone while its Pro tab is not the focused one', () => {
    const onClose = vi.fn();
    render(
      <PaneIdContext.Provider value="main">
        <ProTabFocusContext.Provider value={false}><Mail onClose={onClose} /></ProTabFocusContext.Provider>
      </PaneIdContext.Provider>,
    );
    openIt();
    expect(isMailCovered()).toBe(false);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });
});
