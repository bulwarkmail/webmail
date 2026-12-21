import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Attachment, Email } from '@/lib/jmap/types';
import type { LoadListAttachments } from '@/lib/list-attachments';
import {
  listAttachmentScope,
  reloadListAttachmentMemory,
  rememberedListAttachment,
  rememberListAttachment,
} from '@/lib/list-attachment-memory';
import { listRowShowsChips, useListHasAttachment } from '../attachment-chips';

// After a reload the parts of the rows are not in yet. What the last visit
// learned decides the paperclip and the chip row until they are, so a row
// whose parts are all inline doesn't start with a chip row and shrink.

const mail = { id: 'm1', hasAttachment: true } as unknown as Email;
const pdf = { partId: '2', blobId: 'b2', name: 'invoice.pdf', type: 'application/pdf', size: 9000 } as unknown as Attachment;
const scope = listAttachmentScope('login-1', 'acc-1');

function loader() {
  let deliver!: (attachments: Attachment[]) => void;
  const load = Object.assign(
    (_email: Email, onLoad: (attachments: Attachment[]) => void) => { deliver = onLoad; return () => {}; },
    {
      peek: () => undefined,
      remembered: (email: Email) => rememberedListAttachment(scope, email.id),
    },
  ) as unknown as LoadListAttachments;
  return { load, deliver: (attachments: Attachment[]) => deliver(attachments) };
}

describe('remembered list attachments', () => {
  beforeEach(() => {
    localStorage.clear();
    reloadListAttachmentMemory();
  });

  it('starts a row from the last visit and takes the fresh answer over it', async () => {
    rememberListAttachment(scope, 'm1', false);
    await Promise.resolve();
    // A new visit reads storage again.
    reloadListAttachmentMemory();

    const { load, deliver } = loader();
    expect(listRowShowsChips(mail, load)).toBe(false);
    const seen: boolean[] = [];
    const { result } = renderHook(() => {
      const shows = useListHasAttachment(mail, load);
      seen.push(shows);
      return shows;
    });
    expect(seen[0]).toBe(false);

    act(() => deliver([pdf]));
    expect(result.current).toBe(true);
  });

  it('keeps one account apart from another', () => {
    rememberListAttachment(scope, 'm1', false);
    expect(rememberedListAttachment(listAttachmentScope('login-1', 'acc-2'), 'm1')).toBeUndefined();
    expect(rememberedListAttachment(listAttachmentScope('login-2', 'acc-1'), 'm1')).toBeUndefined();
  });
});
