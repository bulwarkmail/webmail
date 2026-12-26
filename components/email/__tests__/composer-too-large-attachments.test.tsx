import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import type { BlobUploadContext } from '@/lib/plugin-hooks';
import { reportUploadProgress } from '@/lib/upload-progress';
import { awaitDialog, cancelAllDialogs } from '@/lib/plugin-sandbox/host-dialog';

// A file the mail server won't take is refused, unless a plugin puts it
// somewhere else (onBeforeBlobUpload) and hands back a link for the message.

vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: () => React.createElement('div', { 'data-testid': 'rich-text-editor' }),
}));

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/identity/sub-address-helper', () => ({ SubAddressHelper: () => null }));
vi.mock('@/components/templates/template-picker', () => ({ TemplatePicker: () => null }));
vi.mock('@/components/templates/template-form', () => ({ TemplateForm: () => null }));
vi.mock('@/components/files/file-preview-modal', () => ({ FilePreviewModal: () => null }));
vi.mock('@/hooks/use-focus-trap', () => ({
  useFocusTrap: () => ({ current: null }),
}));
vi.mock('@/hooks/use-pro-multi-account-identities', async () => (await import('./helpers/composer-mocks')).oneLogin());
vi.mock('@/stores/auth-store', async () => (await import('./helpers/composer-mocks')).authStore());
vi.mock('@/stores/identity-store', async () => (await import('./helpers/composer-mocks')).identityStore());
vi.mock('@/stores/account-store', async () => (await import('./helpers/composer-mocks')).accountStore());
vi.mock('@/stores/email-store', async () => (await import('./helpers/composer-mocks')).emailStore());
vi.mock('@/stores/settings-store', async () => (await import('./helpers/composer-mocks')).settingsStore({ emptySubjectWarningEnabled: false }));
vi.mock('@/stores/contact-store', async () => (await import('./helpers/composer-mocks')).contactStore());
vi.mock('@/stores/template-store', async () => (await import('./helpers/composer-mocks')).templateStore());

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock('@/stores/toast-store', () => ({
  toast: { info: () => {}, error: toastError, success: () => {} },
}));

const hook = vi.hoisted(() => ({
  size: 1,
  pluginIds: () => [],
  transform: vi.fn<(fileId: string, context: BlobUploadContext) => Promise<unknown>>(),
}));

vi.mock('@/lib/plugin-hooks', async () => (await import('./helpers/composer-mocks')).pluginHooks({
  emailHooks: {
    onBeforeAttachmentUpload: { size: 0, intercept: async () => true },
    onBeforeBlobUpload: hook,
    onAfterAttachmentUpload: { emit: () => {} },
  },
  isExternalAttachmentResult: (value: unknown) =>
    typeof value === 'object' && value !== null && (value as { externalAttachment?: boolean }).externalAttachment === true,
}));

const staged = vi.hoisted(() => ({ saveFile: vi.fn(async () => {}), holdFile: vi.fn(), deleteFile: vi.fn(async () => {}), getFile: async () => null }));
vi.mock('@/lib/plugin-storage', () => ({ fileStorage: staged }));

vi.mock('@/lib/email-sanitization', async () => (await import('./helpers/composer-mocks')).noSanitizing());
vi.mock('@/lib/html-escape', async (original) => (await import('./helpers/composer-mocks')).noEscaping(await original()));

vi.mock('@/lib/email-threading', () => ({
  computeReplyThreadingHeaders: () => ({ inReplyTo: [], references: [] }),
}));
vi.mock('@/lib/sub-addressing', () => ({ generateSubAddress: () => '' }));
vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/components/email/quoted-html', async () => (await import('./helpers/composer-mocks')).noQuotedHtml());
vi.mock('@/lib/template-utils', () => ({ substitutePlaceholders: (s: string) => s }));

const DRAFT = {
  to: 'bob@example.com',
  cc: '',
  bcc: '',
  subject: 'Report',
  body: '<p>See the file</p>',
  showCc: false,
  showBcc: false,
  selectedIdentityId: 'id-me',
  subAddressTag: '',
  mode: 'compose' as const,
  draftId: null,
};

const LIMIT = 100;
const uploadBlob = vi.fn(async () => ({ blobId: 'blob-1' }));

function open(plainText = false, onSend?: () => void) {
  useSettingsStore.setState({ plainTextMode: plainText });
  useAuthStore.setState({
    client: {
      uploadBlob,
      hasDelayedSend: () => false,
      getMaxDelayedSend: () => 0,
      getMaxSizeUpload: () => LIMIT,
      getMaxSizeAttachmentsPerEmail: () => 1.5 * LIMIT,
    } as never,
  });
  render(<EmailComposer onSend={onSend} initialData={plainText ? { ...DRAFT, body: 'See the file' } : DRAFT} />);
}

async function attach(...files: File[]) {
  await act(async () => {
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files } });
    await new Promise((r) => setTimeout(r, 0));
  });
}

const file = (name: string, size: number) => new File([new Uint8Array(size)], name);
const offloaded = (fileId: string, name: string) => ({
  externalAttachment: true, html: '', text: '', fileId,
  links: [{ name, url: `https://cloud.example/${name}`, size: 1024 }],
});

describe('composer: files the mail server is too small for', () => {
  beforeEach(() => { hook.size = 1; });
  afterEach(() => {
    useAuthStore.setState({ client: null });
    useSettingsStore.setState({ plainTextMode: false });
    vi.clearAllMocks();
  });

  it('refuses them at once when no plugin takes files', async () => {
    hook.size = 0;
    open();
    await attach(file('film.mp4', LIMIT + 1));
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(hook.transform).not.toHaveBeenCalled();
    expect(screen.queryByText('film.mp4')).toBeNull();
  });

  it('lets a plugin put one elsewhere, without a copy in the browser, and links to it', async () => {
    hook.transform.mockImplementation(async (fileId, context) => offloaded(fileId, context.name));
    open(true);
    await attach(file('film.mp4', LIMIT + 1));
    expect(hook.transform.mock.calls[0][1]).toMatchObject({ name: 'film.mp4', size: LIMIT + 1, tooLarge: 'file', limit: LIMIT });
    expect(staged.saveFile).not.toHaveBeenCalled();
    expect(staged.holdFile).toHaveBeenCalledTimes(1);
    expect(staged.deleteFile).toHaveBeenCalled();
    expect(uploadBlob).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(document.querySelector('textarea')!.value).toBe('See the file\n\nfilm.mp4 (1 KB)\nhttps://cloud.example/film.mp4');
  });

  it("names the account the message is written from, also after a switch to another one", async () => {
    hook.transform.mockImplementation(async (fileId, context) => offloaded(fileId, context.name));
    useAuthStore.setState({ activeAccountId: 'alice' });
    open(true);
    useAuthStore.setState({ activeAccountId: 'bob' });
    await attach(file('film.mp4', LIMIT + 1));
    expect(hook.transform.mock.calls[0][1].accountId).toBe('alice');
    useAuthStore.setState({ activeAccountId: null });
  });

  it('refuses one the plugin leaves alone, instead of uploading it', async () => {
    hook.transform.mockImplementation(async (fileId) => fileId);
    open();
    await attach(file('film.mp4', LIMIT + 1));
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(uploadBlob).not.toHaveBeenCalled();
    expect(screen.queryByText('film.mp4')).toBeNull();
  });

  it('says which of several files no longer fit, and leaves room for later ones', async () => {
    let finish = () => {};
    hook.transform.mockImplementation((fileId, context) => (context.tooLarge
      ? new Promise((resolve) => { finish = () => resolve(offloaded(fileId, context.name)); })
      : Promise.resolve(fileId)));
    open();
    await attach(file('a.zip', LIMIT), file('b.zip', LIMIT));
    await waitFor(() => expect(hook.transform).toHaveBeenCalledTimes(2));
    expect(hook.transform.mock.calls.map(([, c]) => c.tooLarge)).toEqual([null, 'total']);
    expect(hook.transform.mock.calls[0][1].batch.files).toEqual([
      { name: 'a.zip', size: LIMIT, tooLarge: null }, { name: 'b.zip', size: LIMIT, tooLarge: 'total' },
    ]);
    // b.zip goes elsewhere, so it takes no room in the message.
    await attach(file('c.txt', LIMIT / 2));
    expect(hook.transform.mock.calls[2][1].tooLarge).toBeNull();
    await act(async () => { finish(); });
  });

  // Nextcloud asks once for all files, and takes a closed dialog as "leave them out".
  describe('a change of account closes the dialog that asks about them', () => {
    const leftOut = { externalAttachment: true, html: '', text: '' };

    it.each([
      ['a replacement with nothing in it', () => leftOut],
      ['no replacement', (fileId: string) => fileId],
    ])('keeps every file and stops a waiting send, after %s', async (_name, answer) => {
      let asked: Promise<boolean> | null = null;
      hook.transform.mockImplementation(async (fileId) => {
        asked ??= awaitDialog({ pluginId: 'cloud', kind: 'confirm', title: 'Upload them?', message: '' });
        await asked;
        return answer(fileId);
      });
      const onSend = vi.fn();
      open(false, onSend);
      await attach(file('film.mp4', LIMIT + 1), file('second.mp4', LIMIT + 1));
      fireEvent.click(screen.getAllByTestId('composer-send')[0]);

      await act(async () => { cancelAllDialogs(); });
      await waitFor(() => expect(toastError).toHaveBeenCalledWith('validation.attachment_upload_failed'));
      expect(toastError.mock.calls.filter(([text]) => text === 'upload_failed')).toHaveLength(2);
      expect(screen.getByText('film.mp4')).toBeInTheDocument();
      expect(screen.getByText('second.mp4')).toBeInTheDocument();
      expect(onSend).not.toHaveBeenCalled();
    });

    it('still leaves out what the user left out', async () => {
      hook.transform.mockResolvedValue(leftOut);
      open();
      await attach(file('film.mp4', LIMIT + 1));
      expect(screen.queryByText('film.mp4')).toBeNull();
      expect(toastError).not.toHaveBeenCalled();
    });
  });

  it('tells the plugin to stop once the user takes the file out', async () => {
    let id = '';
    hook.transform.mockImplementation((fileId) => { id = fileId; return new Promise(() => {}); });
    open();
    await attach(file('film.mp4', LIMIT + 1));
    let wanted: boolean | undefined;
    act(() => { wanted = reportUploadProgress(id, 30, 100); });
    expect(wanted).toBe(true);
    expect(screen.getByText('30%')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /cancel/i, description: undefined }));
    expect(reportUploadProgress(id, 40, 100)).toBe(false);
  });
});
