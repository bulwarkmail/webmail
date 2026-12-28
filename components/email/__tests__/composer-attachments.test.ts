import { describe, expect, it } from 'vitest';
import { attachmentsFromDraft, attachmentsFromForward, draftAttachmentRefs, fitWithinTotal } from '../composer-attachments';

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

describe('the pictures of a forwarded message', () => {
  const picture = (cid: string) => ({ blobId: cid, name: `${cid}.png`, type: 'image/png', size: 4, cid, disposition: 'inline' });
  const forwarded = (embedded: string[]) => attachmentsFromForward([picture('used'), picture('unused')], {
    embeddedCids: new Set(embedded), originalCids: new Set(['used']), phishingMarked: false,
  }).map((att) => att.name);

  it('takes one the original never uses along as a file, in HTML and in plain text', () => {
    expect(forwarded(['used'])).toEqual(['unused.png']);
    expect(forwarded([])).toEqual(['unused.png']);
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
