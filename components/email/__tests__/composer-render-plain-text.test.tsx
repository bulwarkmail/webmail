import { render, fireEvent, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';

// The composer turned its whole body, a reply's quote with it, into plain
// text on every render, only to know at Send whether there is any text.
// Typing in the subject drew the composer, and parsed the quote, each time.
const toText = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('@/lib/html-to-text', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/html-to-text')>();
  return {
    ...real,
    htmlToPlainText: (html: string, options?: Parameters<typeof real.htmlToPlainText>[1]) => {
      toText.calls.push(html);
      return real.htmlToPlainText(html, options);
    },
  };
});

// ─── Heavy component mocks (mirrors reply-addressing.test.tsx) ────────────────

vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: () => React.createElement('div', { 'data-testid': 'rich-text-editor' }),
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
vi.mock('@/lib/signature-utils', async (original) => (await import('./helpers/composer-mocks')).noSignatureInText(await original()));
vi.mock('@/lib/sub-addressing', () => ({ generateSubAddress: () => '' }));
vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/components/email/quoted-html', async () => (await import('./helpers/composer-mocks')).noQuotedHtml());
vi.mock('@/lib/template-utils', () => ({ substitutePlaceholders: (s: string) => s }));

describe('the composer while it is open', () => {
  it('leaves the body alone while the subject is typed', () => {
    render(<EmailComposer initialData={{
      to: 'bob@example.com', cc: '', bcc: '', subject: 'Re: Lunch',
      body: '<p>Hello</p><blockquote><p>QUOTED-TEXT</p></blockquote>',
      showCc: false, showBcc: false, selectedIdentityId: 'id-me', subAddressTag: '', draftId: null, mode: 'reply',
    }} mode="reply" />);
    toText.calls = [];
    const subject = screen.getByTestId('composer-subject');
    for (const value of ['Re: Lunch!', 'Re: Lunch!!', 'Re: Lunch!!!']) {
      fireEvent.change(subject, { target: { value } });
    }
    expect((subject as HTMLInputElement).value).toBe('Re: Lunch!!!');
    expect(toText.calls.filter((html) => html.includes('QUOTED-TEXT'))).toEqual([]);
  });
});
