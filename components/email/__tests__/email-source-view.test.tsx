import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import type { EmailBlobContext } from '@/stores/email/types';
import { EmailSourceView, SOURCE_DISPLAY_LIMIT, sourceBlocks } from '../email-source-view';

// View source shows the message as the server holds it (the .eml), not a
// summary built in the client, in the place of the message's body.

const RAW = 'Return-Path: <a@example.org>\r\nDKIM-Signature: v=1; a=rsa-sha256\r\nSubject: Hello\r\n\r\nHi there\r\n';
const email = { id: 'm1', blobId: 'b1' } as Email;
function show(fetchBlob = vi.fn().mockResolvedValue(new Blob([RAW]))) {
  const onClose = vi.fn();
  render(<EmailSourceView email={email} source={{ client: { fetchBlob }, accountId: 'acc' } as unknown as EmailBlobContext} onClose={onClose} />);
  return { fetchBlob, onClose };
}

describe('EmailSourceView', () => {
  it('shows the raw message', async () => {
    const { fetchBlob } = show();
    expect((await screen.findByTestId('email-source')).textContent).toBe(RAW.replaceAll('\r\n', '\n'));
    expect(fetchBlob).toHaveBeenCalledWith('b1', 'message.eml', 'message/rfc822', 'acc');
  });

  it('goes back on Escape, which the page does not hear', async () => {
    const pageEscape = vi.fn();
    window.addEventListener('keydown', pageEscape);
    const { onClose } = show();
    await screen.findByTestId('email-source');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(pageEscape).not.toHaveBeenCalled();
    window.removeEventListener('keydown', pageEscape);
  });

  it('says so when the source cannot be loaded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    show(vi.fn().mockRejectedValue(new Error('404')));
    expect((await screen.findByRole('alert')).textContent).toBe('source_load_failed');
  });

  it('cuts a very large message on screen and says so', async () => {
    show(vi.fn().mockResolvedValue(new Blob(['x'.repeat(SOURCE_DISPLAY_LIMIT + 5)])));
    expect((await screen.findByTestId('email-source')).textContent).toHaveLength(SOURCE_DISPLAY_LIMIT);
    expect(screen.getByText('source_truncated')).toBeInTheDocument();
  });

  it('keeps every line in its blocks, and ends none on an empty one', () => {
    const lines = Array.from({ length: 450 }, (_, i) => (i > 90 && i < 110 ? '' : `line ${i}`));
    const blocks = sourceBlocks(lines.join('\r\n'));
    expect(blocks.join('\n').split('\n')).toEqual(lines);
    expect(blocks.length).toBeGreaterThan(2);
    expect(blocks.filter((block) => block.endsWith('\n'))).toEqual([]);
  });
});
