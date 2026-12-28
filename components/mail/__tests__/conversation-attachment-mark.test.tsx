// In a conversation the attachment clicked may be in another message than the
// selected one: whether its links are off is that message's matter.
import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';

const openAttachment = vi.hoisted(() => vi.fn(async () => false));
vi.mock('../use-open-attachment', () => ({ useOpenAttachment: () => ({ openAttachment }) }));

import { useMailAttachments } from '../use-mail-attachments';
import { ConversationEmailBody } from '@/components/email/thread-conversation-view';

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const mail = (id: string, keywords: Record<string, boolean> = {}) => ({
  id, threadId: 't', mailboxIds: {}, keywords, size: 1, receivedAt: '2026-12-25T10:00:00Z', hasAttachment: true,
  from: [{ email: 'a@example.org' }], attachments: [{ partId: 'p', blobId: `blob-${id}`, name: 'a.pdf', type: 'application/pdf', size: 3, disposition: 'attachment' }],
}) as unknown as Email;

describe('an attachment of a message in a conversation', () => {
  it('is handed on with its own message', () => {
    const open = vi.fn();
    render(<ConversationEmailBody email={mail('other', { $phishing: true })} allowExternal={false} onAllowExternal={() => {}} onDownloadAttachment={open} />);
    fireEvent.click(screen.getByText('a.pdf'));
    expect(open.mock.calls[0][3]).toMatchObject({ message: { id: 'other', reported: true } });
  });

  it.each([[true, false], [false, true]])('opens by its own mark (%s), not the selected message\'s (%s)', async (reported, selected) => {
    openAttachment.mockClear();
    const { result } = renderHook(() => useMailAttachments({
      client: null, emails: [], viewMailboxes: [], searchFilters: DEFAULT_SEARCH_FILTERS, selectedEmail: mail('selected', selected ? { $phishing: true } : {}),
    } as unknown as Parameters<typeof useMailAttachments>[0]));
    await result.current.handleDownloadConversationAttachment('blob-other', 'a.pdf', 'application/pdf', { client: null, message: { id: 'other', reported } });
    expect(openAttachment).toHaveBeenCalledWith(expect.objectContaining({ messageId: 'other' }), expect.anything(), expect.objectContaining({ linksOff: reported }));
  });
});
