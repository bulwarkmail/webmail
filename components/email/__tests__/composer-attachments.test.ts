import { describe, expect, it } from 'vitest';
import { attachmentsFromDraft, draftAttachmentRefs, fitWithinTotal } from '../composer-attachments';

describe('fitWithinTotal', () => {
  it('keeps everything without a limit', () => {
    const files = [{ size: 10 }, { size: 20 }];
    expect(fitWithinTotal(files, [{ size: 1000 }], 0)).toBe(files);
  });

  it('leaves out what no longer fits and still tries the next ones', () => {
    const files = [{ size: 40, n: 'a' }, { size: 80, n: 'b' }, { size: 10, n: 'c' }];
    expect(fitWithinTotal(files, [{ size: 50 }], 100).map((f) => f.n)).toEqual(['a', 'c']);
  });
});

describe('draft attachment references', () => {
  it('round-trip a phishing mark, a cid and the blob owner, and drop uploads still running', () => {
    const refs = draftAttachmentRefs([
      { name: 'a.pdf', type: 'application/pdf', size: 3, blobId: 'b1', editBlocked: true, sourceAccountId: 'login-2', sourceJmapAccountId: 'owner' },
      { name: 'img.png', type: 'image/png', size: 4, blobId: 'b2', cid: 'c@x', disposition: 'inline' },
      { name: 'late.txt', type: 'text/plain', size: 5, uploading: true },
    ]);
    expect(refs.map((r) => r.blobId)).toEqual(['b1', 'b2']);
    expect(attachmentsFromDraft(refs)).toEqual([
      { name: 'a.pdf', type: 'application/pdf', size: 3, blobId: 'b1', sourceAccountId: 'login-2', sourceJmapAccountId: 'owner', editBlocked: true, fromDraftPart: true },
      { name: 'img.png', type: 'image/png', size: 4, blobId: 'b2', cid: 'c@x', disposition: 'inline', fromDraftPart: true },
    ]);
  });
});
