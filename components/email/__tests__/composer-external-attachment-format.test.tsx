import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';

// A plugin can offload a large attachment (onBeforeBlobUpload) and hand back
// a link for the body. While it works, the user can switch the message
// between rich text and plain text. The link must go in in the format the
// body has when it arrives, not the one it had when the file was added.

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

vi.mock('@/stores/toast-store', () => ({
  toast: { info: () => {}, error: () => {}, success: () => {} },
}));

// The offloading plugin: resolves when the test says so.
const { offload } = vi.hoisted(() => {
  const offload: { finish: (value: unknown) => void } = { finish: () => {} };
  return { offload };
});

vi.mock('@/lib/plugin-hooks', async () => (await import('./helpers/composer-mocks')).pluginHooks({
  emailHooks: {
    onBeforeAttachmentUpload: { size: 0, intercept: async () => true },
    onBeforeBlobUpload: {
      transform: () => new Promise((resolve) => { offload.finish = resolve; }),
    },
    onAfterAttachmentUpload: { emit: () => {} },
  },
  isExternalAttachmentResult: (value: unknown) =>
    typeof value === 'object' && value !== null && (value as { externalAttachment?: boolean }).externalAttachment === true,
}));

vi.mock('@/lib/plugin-storage', () => ({
  fileStorage: {
    saveFile: async () => {},
    getFile: async () => null,
    deleteFile: async () => {},
  },
}));

vi.mock('@/lib/upload-progress', () => ({
  onUploadProgress: () => () => {},
}));

vi.mock('@/lib/email-sanitization', async () => (await import('./helpers/composer-mocks')).noSanitizing());
vi.mock('@/lib/html-escape', async (original) => (await import('./helpers/composer-mocks')).noEscaping(await original()));

vi.mock('@/lib/email-threading', () => ({
  computeReplyThreadingHeaders: () => ({ inReplyTo: [], references: [] }),
}));
vi.mock('@/lib/sub-addressing', () => ({ generateSubAddress: () => '' }));
vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/components/email/quoted-html', async () => (await import('./helpers/composer-mocks')).noQuotedHtml());
vi.mock('@/lib/template-utils', () => ({ substitutePlaceholders: (s: string) => s }));

const LINK = {
  externalAttachment: true,
  html: '<p><a href="https://cloud.example/s/abc">report.pdf</a></p>',
  text: 'report.pdf: https://cloud.example/s/abc',
};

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

const toggle = () => {
  if (!screen.queryByTestId('composer-format-toggle')) fireEvent.click(screen.getByTestId('composer-options-menu'));
  return screen.getByTestId('composer-format-toggle') as HTMLButtonElement;
};
const textarea = () => document.querySelector('textarea') as HTMLTextAreaElement | null;

async function attachAndWaitForPlugin() {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File(['x'], 'report.pdf', { type: 'application/pdf' });
  await act(async () => {
    fireEvent.change(input, { target: { files: [file] } });
    await new Promise((r) => setTimeout(r, 0));
  });
}

async function finishOffload() {
  await act(async () => {
    offload.finish(LINK);
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe('composer: cloud attachment link after a format switch', () => {
  afterEach(() => {
    useAuthStore.setState({ client: null });
    useSettingsStore.setState({ plainTextMode: false });
    vi.clearAllMocks();
  });

  function mockClient() {
    useAuthStore.setState({
      client: {
        uploadBlob: vi.fn().mockResolvedValue({ blobId: 'blob-1' }),
        hasDelayedSend: () => false,
        getMaxDelayedSend: () => 0,
      } as never,
    });
  }

  it('puts the plain-text link in when switched to plain text meanwhile', async () => {
    mockClient();
    render(<EmailComposer initialData={DRAFT} />);
    await attachAndWaitForPlugin();

    fireEvent.click(toggle());
    expect(textarea()).not.toBeNull();
    await finishOffload();

    expect(textarea()!.value).toBe(`See the file\n${LINK.text}`);
  });

  it('puts the HTML link in when switched to rich text meanwhile', async () => {
    mockClient();
    useSettingsStore.setState({ plainTextMode: true });
    const onSend = vi.fn();
    render(<EmailComposer initialData={{ ...DRAFT, body: 'See the file' }} onSend={onSend} />);
    await attachAndWaitForPlugin();

    fireEvent.click(toggle());
    expect(screen.getByTestId('rich-text-editor')).toBeInTheDocument();
    await finishOffload();

    fireEvent.click(screen.getAllByTestId('composer-send')[0]);
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    const sent = onSend.mock.calls[0][0] as { htmlBody?: string };
    expect(sent.htmlBody).toContain('<a href="https://cloud.example/s/abc">report.pdf</a>');
    expect(sent.htmlBody).not.toContain(LINK.text);
  });
});
