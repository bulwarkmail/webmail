import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ImagePreviewModal } from '../image-preview-modal';

async function renderViewer() {
  const onClose = vi.fn();
  render(
    <ImagePreviewModal
      name="photo.jpg"
      onClose={onClose}
      onDownload={async () => {}}
      getImageUrl={async () => 'data:image/png;base64,AAAA'}
    />,
  );
  const img = await screen.findByAltText('photo.jpg');
  return { onClose, img, box: img.parentElement! };
}

function tap(el: Element, x = 10, y = 10) {
  fireEvent.pointerDown(el, { pointerId: 1, button: 0, clientX: x, clientY: y, pointerType: 'mouse' });
  fireEvent.pointerUp(el, { pointerId: 1, button: 0, clientX: x, clientY: y, pointerType: 'mouse' });
}

describe('ImagePreviewModal', () => {
  it('closes when the area around the image is clicked', async () => {
    const { onClose, box } = await renderViewer();
    // Not in the first 400 ms: that is still the click that opened it (pim-3).
    const later = Date.now() + 1000;
    const now = vi.spyOn(Date, 'now').mockReturnValue(later);
    tap(box);
    now.mockRestore();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('says so when the picture cannot be shown', async () => {
    const { img } = await renderViewer();
    fireEvent.error(img);
    expect(screen.queryByAltText('photo.jpg')).toBeNull();
    expect(screen.getByText('preview_error')).toBeInTheDocument();
  });

  it('stays open when the image itself is clicked', async () => {
    const { onClose, img } = await renderViewer();
    tap(img);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('does not close after a drag that starts beside the image', async () => {
    const { onClose, box } = await renderViewer();
    fireEvent.pointerDown(box, { pointerId: 1, button: 0, clientX: 10, clientY: 10, pointerType: 'mouse' });
    fireEvent.pointerMove(box, { pointerId: 1, clientX: 80, clientY: 60, pointerType: 'mouse' });
    fireEvent.pointerUp(box, { pointerId: 1, button: 0, clientX: 80, clientY: 60, pointerType: 'mouse' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('zooms with the buttons and resets to fit', async () => {
    const { img } = await renderViewer();
    fireEvent.click(screen.getByRole('button', { name: 'zoom_in' }));
    expect(img.style.transform).toContain('scale(1.5)');
    act(() => { fireEvent.keyDown(window, { key: '0' }); });
    expect(img.style.transform).toContain('scale(1)');
  });

  it('closes on Back instead of leaving Files, like the other previews', async () => {
    const push = vi.spyOn(window.history, 'pushState');
    const { onClose } = await renderViewer();
    // The history entry is added a tick after opening.
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    expect(push).toHaveBeenCalledTimes(1);

    act(() => { window.dispatchEvent(new PopStateEvent('popstate', { state: null })); });
    expect(onClose).toHaveBeenCalledTimes(1);
    push.mockRestore();
  });

  it('frees an image that arrives after the preview moved on', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    let arrive: (url: string) => void = () => {};
    const getImageUrl = (name: string) => new Promise<string>((resolve) => { if (name === 'big.jpg') arrive = resolve; });
    const { rerender } = render(<ImagePreviewModal name="big.jpg" onClose={() => {}} getImageUrl={getImageUrl} />);
    rerender(<ImagePreviewModal name="next.jpg" onClose={() => {}} getImageUrl={getImageUrl} />);
    await act(async () => { arrive('blob:big'); });
    expect(revoke).toHaveBeenCalledWith('blob:big');
    revoke.mockRestore();
  });
});
