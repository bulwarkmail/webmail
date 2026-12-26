import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';
import { MvComposeInline, MvComposeWindow } from '../mv-compose-window';

// ─── Heavy component mocks (mirrors reply-addressing.test.tsx) ────────────────

// Shows where the composer asked for the formatting toolbar to go.
vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: ({ toolbarPlacement }: { toolbarPlacement?: string }) =>
    React.createElement('div', { 'data-testid': 'rich-text-editor', 'data-placement': toolbarPlacement ?? 'top' }),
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

// In Mountain View's compose window the composer draws Gmail's window chrome.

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

const windowState = () => document.querySelector('[data-mv-compose-window]')!.getAttribute('data-state');

describe('composer in the Mountain View compose window', () => {
  it('folds and opens the window from its own title bar', () => {
    render(<MvComposeWindow><EmailComposer initialData={DATA} /></MvComposeWindow>);
    const titleBar = document.querySelector('[data-mv-compose-titlebar]') as HTMLElement;
    expect(titleBar).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'minimize' }));
    expect(windowState()).toBe('minimized');
    // Folded, the title bar itself opens it again.
    fireEvent.click(titleBar);
    expect(windowState()).toBe('normal');

    fireEvent.click(screen.getByRole('button', { name: 'maximize' }));
    expect(windowState()).toBe('maximized');
  });

  it('keeps the formatting bar folded away until Aa is pressed, then pins it to the bottom', () => {
    render(<MvComposeWindow><EmailComposer initialData={DATA} /></MvComposeWindow>);
    const editor = screen.getByTestId('rich-text-editor');
    expect(editor).toHaveAttribute('data-placement', 'hidden');

    fireEvent.click(screen.getByRole('button', { name: 'formatting' }));
    expect(editor).toHaveAttribute('data-placement', 'bottom');
  });

  it('writes a reply in place with a bar that pops it out, and no window controls', () => {
    const onPopOut = vi.fn();
    render(<MvComposeInline onPopOut={onPopOut}><EmailComposer initialData={{ ...DATA, mode: 'reply' as never }} mode="reply" /></MvComposeInline>);
    expect(document.querySelector('[data-mv-compose-inline-bar]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'minimize' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'pop_out' }));
    expect(onPopOut).toHaveBeenCalledTimes(1);
  });

  it('keeps its own header outside the window, the toolbar behind Formatting above the text', () => {
    localStorage.removeItem('composer-formatting-bar');
    render(<EmailComposer initialData={DATA} />);
    expect(document.querySelector('[data-mv-compose-titlebar]')).toBeNull();
    expect(screen.getByTestId('rich-text-editor')).toHaveAttribute('data-placement', 'hidden');
    fireEvent.click(document.querySelector('[data-formatting-toggle]')!);
    expect(screen.getByTestId('rich-text-editor')).toHaveAttribute('data-placement', 'top');
    fireEvent.click(document.querySelector('[data-formatting-toggle]')!);
  });
});
