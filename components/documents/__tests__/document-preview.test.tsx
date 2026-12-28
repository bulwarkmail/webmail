import { expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';

// A tab or window of its own reads from the message whether links are off,
// before it shows the file, after a reload too.
const seen: { linksOff?: boolean; loaded: boolean }[] = [];
vi.mock('@/components/files/file-preview-modal', async () => {
  const { useEffect, useState } = await import('react');
  return {
    FilePreviewModal: ({ linksOff, getFileContent }: { linksOff?: boolean; getFileContent: () => Promise<unknown> }) => {
      const [loaded, setLoaded] = useState(false);
      useEffect(() => { void getFileContent().then(() => setLoaded(true)); }, [getFileContent]);
      seen.push({ linksOff, loaded });
      return null;
    },
  };
});

import { DocumentPreview } from '../document-preview';
import { useAuthStore } from '@/stores/auth-store';

const client = {
  getAccountId: () => 'own',
  fetchBlob: async () => new Blob(['x']),
  getEmailFields: async () => [{ id: 'm1', keywords: { $phishing: true } }],
};
useAuthStore.setState({ getClientForAccount: (() => client) as never });

it('turns the links off for an attachment of a reported message', async () => {
  render(<DocumentPreview doc={{ kind: 'attachment', id: 'b1', login: 'a', owner: 'own', messageId: 'm1', name: 'a.pdf' }} onClose={() => {}} />);
  await waitFor(() => expect(seen.at(-1)?.loaded).toBe(true));
  expect(seen.filter((state) => state.loaded).every((state) => state.linksOff)).toBe(true);
});
