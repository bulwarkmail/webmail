import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';

// ─── Heavy component mocks (mirrors reply-addressing.test.tsx) ────────────────

// Shows where the composer asked for the toolbar, and whether for the bar over a selection.
vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: ({ toolbarPlacement, selectionToolbar, onShowToolbar }: { toolbarPlacement?: string; selectionToolbar?: boolean; onShowToolbar?: () => void }) =>
    React.createElement('div', {
      'data-testid': 'rich-text-editor',
      'data-toolbar': toolbarPlacement ?? 'top',
      'data-selection-toolbar': String(!!selectionToolbar),
      // Stands for Alt+F10 in the text.
      onKeyDown: onShowToolbar,
      tabIndex: 0,
    }),
}));

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/ui/avatar', () => ({ Avatar: () => null }));
vi.mock('@/components/identity/sub-address-helper', () => ({ SubAddressHelper: () => null }));
vi.mock('@/components/templates/template-picker', () => ({ TemplatePicker: () => null }));
vi.mock('@/components/templates/template-form', () => ({ TemplateForm: () => null }));
vi.mock('@/components/files/file-preview-modal', () => ({ FilePreviewModal: () => null }));
vi.mock('@/hooks/use-focus-trap', () => ({
  useFocusTrap: () => ({ current: null }),
}));
vi.mock('@/hooks/use-pro-multi-account-identities', async () => (await import('./helpers/composer-mocks')).oneLogin());

// ─── Store mocks ──────────────────────────────────────────────────────────────

vi.mock('@/stores/auth-store', async () => (await import('./helpers/composer-mocks')).authStore());
vi.mock('@/stores/identity-store', async () => (await import('./helpers/composer-mocks')).identityStore());
vi.mock('@/stores/account-store', async () => (await import('./helpers/composer-mocks')).accountStore());
vi.mock('@/stores/email-store', async () => (await import('./helpers/composer-mocks')).emailStore());
vi.mock('@/stores/settings-store', async () => (await import('./helpers/composer-mocks')).settingsStore());
vi.mock('@/stores/contact-store', async () => (await import('./helpers/composer-mocks')).contactStore());
vi.mock('@/stores/template-store', async () => (await import('./helpers/composer-mocks')).templateStore());

// ─── Misc dependency mocks ────────────────────────────────────────────────────

vi.mock('@/stores/toast-store', () => ({
  toast: { info: () => {}, error: () => {}, success: () => {} },
}));

vi.mock('@/lib/plugin-hooks', async () => (await import('./helpers/composer-mocks')).pluginHooks());
vi.mock('@/lib/email-sanitization', async () => (await import('./helpers/composer-mocks')).noSanitizing());

vi.mock('@/lib/email-threading', () => ({
  computeReplyThreadingHeaders: () => ({ inReplyTo: [], references: [] }),
}));
vi.mock('@/lib/signature-utils', async (original) => (await import('./helpers/composer-mocks')).noTextSignature(await original()));
vi.mock('@/lib/sub-addressing', () => ({ generateSubAddress: () => '' }));
vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/components/email/quoted-html', async () => (await import('./helpers/composer-mocks')).noQuotedHtml());
vi.mock('@/lib/template-utils', () => ({ substitutePlaceholders: (s: string) => s }));

// ─── Tests ────────────────────────────────────────────────────────────────────

// On a phone the formatting toolbar took two rows above the text.

const DATA = {
  to: 'bob@example.com',
  cc: '',
  bcc: '',
  subject: 'Lunch',
  body: '<p>Hello there</p>',
  showCc: false,
  showBcc: false,
  selectedIdentityId: 'id-me',
  subAddressTag: '',
  mode: 'compose' as const,
  draftId: null,
};

describe('the formatting toolbar', () => {
  beforeEach(() => {
    localStorage.removeItem('composer-formatting-bar');
  });

  it('is folded away behind Formatting, with the bar over a selection instead', () => {
    render(<EmailComposer initialData={DATA} />);
    const editor = screen.getByTestId('rich-text-editor');
    expect(editor).toHaveAttribute('data-toolbar', 'hidden');
    expect(editor).toHaveAttribute('data-selection-toolbar', 'true');

    const toggle = screen.getByRole('button', { name: 'formatting' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle);
    expect(editor).toHaveAttribute('data-toolbar', 'top');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
  });

  it('stays open on this device once opened, until it is folded again', () => {
    const first = render(<EmailComposer initialData={DATA} />);
    fireEvent.click(screen.getByRole('button', { name: 'formatting' }));
    first.unmount();

    const second = render(<EmailComposer initialData={DATA} />);
    expect(screen.getByTestId('rich-text-editor')).toHaveAttribute('data-toolbar', 'top');
    fireEvent.click(screen.getByRole('button', { name: 'formatting' }));
    second.unmount();

    render(<EmailComposer initialData={DATA} />);
    expect(screen.getByTestId('rich-text-editor')).toHaveAttribute('data-toolbar', 'hidden');
  });

  it('opens from the keyboard (Alt+F10 in the text)', () => {
    render(<EmailComposer initialData={DATA} />);
    const editor = screen.getByTestId('rich-text-editor');
    expect(editor).toHaveAttribute('data-toolbar', 'hidden');
    fireEvent.keyDown(editor, { key: 'F10', altKey: true });
    expect(editor).toHaveAttribute('data-toolbar', 'top');
  });
});
