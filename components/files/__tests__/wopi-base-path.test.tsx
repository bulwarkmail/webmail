import { render, renderHook, waitFor, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useWopiStatus } from '@/hooks/use-wopi-status';
import { DocumentHost } from '@/components/documents/document-host';
import { useAccountStore } from '@/stores/account-store';
import { useOpenDocumentsStore } from '@/stores/open-documents-store';
import { useAuthStore } from '@/stores/auth-store';

// Behind a reverse proxy at a sub-path (e.g. /webmail) a bare
// fetch('/api/...') reaches the mail server instead of the webmail and comes
// back 404, which left office editing permanently "unavailable" there. Both
// WOPI requests have to carry the mount prefix.

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key, useLocale: () => 'de', useFormatter: () => ({ dateTime: () => '' }) }));

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  window.history.pushState({}, '', '/webmail/de/mail');
  fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.pushState({}, '', '/');
});

describe('WOPI requests under a sub-path mount', () => {
  it('probes the editor status under the mount prefix', async () => {
    useAuthStore.setState({ isAuthenticated: true, client: {} as never });
    renderHook(() => useWopiStatus(true));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/webmail/api/wopi/status', undefined));
  });

  it('launches the editor under the mount prefix', async () => {
    useAccountStore.setState({ accounts: [{ id: 'a', cookieSlot: 0 }] as never });
    useOpenDocumentsStore.getState().open({ kind: 'file', id: 'f1', login: 'a', owner: 'acc', name: 'report.docx' }, { place: 'overlay' });
    render(<DocumentHost />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0][0]).toBe('/webmail/api/wopi/launch');
  });
});
