import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// compose-12: a reply in the reading pane shared it with the message, 60 %
// to 40 %, and both were cut short. The reply now takes the pane below the
// reader's toolbar and subject; the message folds to one line (who wrote it,
// its first words, when) that opens it again, and the reply folds to a bar
// that brings it back, still mounted with its text.

const { ReplyDock } = await import('../reply-dock');

const MESSAGE = { sender: 'Bob Chen', text: '+1 on the draft, two comments', receivedAt: '2026-12-10T01:29:00Z' };

function renderInPane(height = 900, readerTop = 160) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const at = (top: number, h = 0) => ({ top, height: h, width: 800, left: 0, right: 800, bottom: top + h, x: 0, y: top, toJSON() {} }) as DOMRect;
    if (this.hasAttribute('data-pane')) return at(0, height);
    if (this.hasAttribute('data-reader-scroll')) return at(readerTop);
    return at(0);
  });
  return render(
    <div data-pane="">
      <div data-reader-subject=""><h2>Re: Rollback plan</h2></div>
      <div data-reader-scroll=""><p>message body</p></div>
      <ReplyDock message={MESSAGE}><textarea aria-label="reply text" defaultValue="Thanks Bob" /></ReplyDock>
    </div>,
  );
}

const dockOf = (container: HTMLElement) => container.querySelector('[data-reply-dock]') as HTMLElement;

afterEach(() => vi.restoreAllMocks());

describe('the reply dock', () => {
  it('takes the pane under the toolbar and subject, on a tall pane too', () => {
    const { container } = renderInPane(900, 160);
    expect(dockOf(container).style.height).toBe('740px');
    const { container: short } = renderInPane(560, 120);
    expect(dockOf(short).style.height).toBe('440px');
  });

  it('folds the message to a line with its sender, first words and time', () => {
    const { container } = renderInPane();
    const line = container.querySelector('[data-dock-message]') as HTMLElement;
    expect(line).toHaveTextContent('Bob Chen');
    expect(line).toHaveTextContent('+1 on the draft, two comments');
    expect(line).toHaveAttribute('aria-expanded', 'false');
    expect(line.title).toBe('show_message');
    // Above the reply.
    expect(line.compareDocumentPosition(screen.getByLabelText('reply text')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('opens the message from the line and comes back to the reply, which keeps its text', () => {
    const { container } = renderInPane();
    fireEvent.click(container.querySelector('[data-dock-message]') as HTMLElement);
    const dock = dockOf(container);
    // The message has the pane again; the reply is a bar at its foot.
    expect(dock.style.height).toBe('');
    expect(screen.getByLabelText('reply text').closest('.hidden')).not.toBeNull();
    const back = screen.getByRole('button', { name: 'back_to_reply' });
    expect(back).toHaveAttribute('aria-expanded', 'true');
    expect(document.activeElement).toBe(back);

    fireEvent.click(back);
    expect(dock.style.height).toBe('740px');
    expect((screen.getByLabelText('reply text') as HTMLTextAreaElement).value).toBe('Thanks Bob');
    expect(screen.getByLabelText('reply text').closest('.hidden')).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('[data-dock-message]'));
  });

  it('has no divider to drag any more', () => {
    renderInPane();
    expect(screen.queryByTestId('reply-dock-resize')).toBeNull();
  });
});
