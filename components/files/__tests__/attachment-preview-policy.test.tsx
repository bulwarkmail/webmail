import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}));

import { EmlPreview } from '../eml-preview';
import { htmlAttachmentDocument } from '../file-preview-modal';
import { framePolicyStyle } from '@/lib/device-frame';

// The previews of a message attached as .eml and of an HTML attachment are
// frames that run no script (sandbox=""), so the reader's drag and
// context-menu blocker can't run in them and the page's handlers never see
// their events. Their documents left the device policy's style out, so under
// "No downloads" a picture there could be dragged out (review 14, finding 1).

const NO_DOWNLOADS = framePolicyStyle(false, true);
const NO_PRINT = framePolicyStyle(true, false);

function emlFrame(props: { downloadsOff?: boolean; printOff?: boolean }): string {
  const { container } = render(
    <EmlPreview message={{ subject: 's', html: '<img src="cid:a">', attachments: [] }} {...props} />,
  );
  return container.querySelector('iframe')?.getAttribute('srcdoc') ?? '';
}

describe('the attachment previews under a device policy', () => {
  it('put the policy style into an attached message\'s frame, ahead of the mail', () => {
    const doc = emlFrame({ downloadsOff: true });
    expect(doc).toContain(NO_DOWNLOADS);
    expect(doc.indexOf(NO_DOWNLOADS)).toBeLessThan(doc.indexOf('<body>'));
    expect(emlFrame({ printOff: true })).toContain(NO_PRINT);
  });

  it('put the policy style into an HTML attachment\'s frame', () => {
    const doc = htmlAttachmentDocument('<img src="cid:a">', true, undefined, { noPrint: false, noDownloads: true });
    expect(doc).toContain(NO_DOWNLOADS);
    expect(doc.indexOf(NO_DOWNLOADS)).toBeLessThan(doc.indexOf('<body>'));
  });

  it('add nothing where the policy is off', () => {
    expect(emlFrame({})).not.toContain('bulwark-policy');
    expect(htmlAttachmentDocument('<img src="cid:a">', true)).not.toContain('bulwark-policy');
  });
});

describe('the HTML attachment as the preview modal shows it', () => {
  it('carries the policy style of the file\'s account', async () => {
    const { usePolicyStore } = await import('@/stores/policy-store');
    const { DEFAULT_POLICY } = await import('@/lib/admin/types');
    const { DEFAULT_ORGANISATION_POLICY } = await import('@/lib/admin/organisation-policy');
    const { FilePreviewModal } = await import('../file-preview-modal');
    const policy = { ...DEFAULT_POLICY, organisation: { ...DEFAULT_ORGANISATION_POLICY, devices: { ...DEFAULT_ORGANISATION_POLICY.devices, noDownloads: true } } };
    const initial = usePolicyStore.getState();
    usePolicyStore.setState({ policy, rawPolicy: policy, subject: null, loaded: true });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    try {
      const { container, findByTitle } = render(
        <FilePreviewModal
          name="page.html"
          onClose={() => {}}
          onDownload={() => {}}
          getFileContent={async () => ({ blob: new Blob(['<p>x</p><img src="cid:a">'], { type: 'text/html' }), contentType: 'text/html' })}
          policyAccount={null}
        />,
      );
      await findByTitle('page.html');
      const doc = container.ownerDocument.querySelector('iframe[title="page.html"]')?.getAttribute('srcdoc') ?? '';
      expect(doc).toContain(NO_DOWNLOADS);
    } finally {
      usePolicyStore.setState(initial, true);
      vi.restoreAllMocks();
    }
  });
});
