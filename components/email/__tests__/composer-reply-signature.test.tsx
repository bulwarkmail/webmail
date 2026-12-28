import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';
import { useSettingsStore } from '@/stores/settings-store';
import { useIdentityStore } from '@/stores/identity-store';
import type { Identity } from '@/lib/jmap/types';

// ─── Heavy component mocks (mirrors composer-format-toggle.test.tsx) ─

// What the stand-in for the TipTap editor holds (editorShowing).
const editorState = vi.hoisted(() => ({ html: '', waiting: false }));
vi.mock('@/components/email/rich-text-editor', async () => {
  const { RichTextEditor } = (await import('./helpers/composer-mocks')).editorShowing(editorState);
  return { RichTextEditor: (props: React.ComponentProps<typeof RichTextEditor>) =>
    editorState.waiting ? null : <RichTextEditor {...props} /> };
});

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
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

vi.mock('@/stores/identity-store', async () => (await import('./helpers/composer-mocks')).identityStore({
  identities: [
    { id: 'id-me', email: 'me@example.com', name: 'Me', htmlSignature: '<b>Alice</b>', textSignature: 'Alice' },
    { id: 'id-team', email: 'team@example.com', name: 'Team', htmlSignature: '', textSignature: '' },
  ],
}));

vi.mock('@/stores/account-store', async () => (await import('./helpers/composer-mocks')).accountStore());
vi.mock('@/stores/email-store', async () => (await import('./helpers/composer-mocks')).emailStore());

vi.mock('@/stores/settings-store', async () => (await import('./helpers/composer-mocks')).settingsStore({
  // The default position: replies/forwards get the signature appended at
  // send time rather than embedded above the quote.
  signaturePosition: 'below_quote',
  signatureNewMailEnabled: true,
  signatureReplyForwardEnabled: true,
  signatureSeparatorEnabled: true,
  externalContentPolicy: 'block',
  isSenderTrusted: () => false,
}));

vi.mock('@/stores/contact-store', async () => (await import('./helpers/composer-mocks')).contactStore());
vi.mock('@/stores/template-store', async () => (await import('./helpers/composer-mocks')).templateStore());

// ─── Misc dependency mocks ────────────────────────────────────────────────────

vi.mock('@/stores/toast-store', () => ({
  toast: { info: () => {}, error: () => {}, success: () => {} },
}));

vi.mock('@/lib/plugin-hooks', async () => (await import('./helpers/composer-mocks')).pluginHooks());
vi.mock('@/lib/email-sanitization', async () => (await import('./helpers/composer-mocks')).noSanitizing());
vi.mock('@/lib/html-escape', async (original) => (await import('./helpers/composer-mocks')).noEscaping(await original()));

vi.mock('@/lib/email-threading', () => ({
  computeReplyThreadingHeaders: () => ({ inReplyTo: [], references: [] }),
}));
vi.mock('@/lib/sub-addressing', () => ({ generateSubAddress: () => '' }));
vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/components/email/quoted-html', () => ({
  buildQuotedHtmlBlock: (html: string) => `<div data-quoted-html="">${html}</div>`,
  serializeEditorContent: () => editorState.html,
}));
vi.mock('@/lib/template-utils', () => ({ substitutePlaceholders: (s: string) => s }));

// ─── Tests ────────────────────────────────────────────────────────────────────

/**
 * #842: replying did not insert the signature. With the signature above the
 * quote, a reply's body is built before its From is known - the composer
 * picks the identity the mail was sent to in an effect, and the identities
 * may load after the composer opened. A plain-text reply never received the
 * signature that arrived then, and the send path doesn't append one to an
 * above-quote reply, so the mail went out unsigned. An HTML reply got it, but
 * between the "On ... wrote:" line and the quote.
 */

const ME = { id: 'id-me', email: 'me@example.com', name: 'Me', htmlSignature: '<b>Alice</b>', textSignature: 'Alice' };
const UNSIGNED_ME = { ...ME, htmlSignature: '', textSignature: '' };
const SALES = { id: 'id-sales', email: 'sales@example.com', name: 'Sales', htmlSignature: '<i>Sales team</i>', textSignature: 'Sales team' };

const REPLY_TO = {
  from: [{ name: 'Bob', email: 'bob@example.com' }],
  to: [{ email: 'sales@example.com' }],
  subject: 'Question',
  body: 'Original text',
  htmlBody: '<p>Original text</p>',
  receivedAt: '2026-08-01T10:00:00Z',
};
const TO_ME = { ...REPLY_TO, to: [{ email: 'me@example.com' }] };

const sendButton = () => screen.getAllByTestId('composer-send')[0] as HTMLButtonElement;

async function send(onSend: ReturnType<typeof vi.fn>) {
  fireEvent.click(sendButton());
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  return onSend.mock.calls[0][0] as { body: string; htmlBody?: string };
}

function setIdentities(list: Array<Partial<Identity>>) {
  useIdentityStore.setState({ identities: list as Identity[] });
}

describe('reply signature above the quote (#842)', () => {
  afterEach(() => {
    useSettingsStore.setState({ plainTextMode: false, signaturePosition: 'below_quote' });
    setIdentities([ME]);
    vi.clearAllMocks();
  });

  describe('plain text', () => {
    it('signs a reply from an alias the composer picks itself', async () => {
      useSettingsStore.setState({ signaturePosition: 'above_quote', plainTextMode: true });
      setIdentities([UNSIGNED_ME, SALES]);
      const onSend = vi.fn();
      render(<EmailComposer mode="reply" replyTo={REPLY_TO} onSend={onSend} />);

      const sent = await send(onSend);
      expect(sent.body).toBe('\n\n-- \nSales team\n\nreply_line\n\n> Original text');
    });

    it('swaps in the signature of the picked alias instead of the default one', async () => {
      useSettingsStore.setState({ signaturePosition: 'above_quote', plainTextMode: true });
      setIdentities([ME, SALES]);
      const onSend = vi.fn();
      render(<EmailComposer mode="replyAll" replyTo={REPLY_TO} onSend={onSend} />);

      const sent = await send(onSend);
      expect(sent.body).toBe('\n\n-- \nSales team\n\nreply_line\n\n> Original text');
    });

    it('signs a forward when the identities load after it opened', async () => {
      useSettingsStore.setState({ signaturePosition: 'above_quote', plainTextMode: true });
      setIdentities([]);
      const onSend = vi.fn();
      const props = { mode: 'forward' as const, replyTo: TO_ME, prefill: { to: ['carol@example.com'] }, onSend };
      const { rerender } = render(<EmailComposer {...props} />);
      setIdentities([ME]);
      rerender(<EmailComposer {...props} />);

      const sent = await send(onSend);
      expect(sent.body.startsWith('\n\n-- \nAlice\n\nforwarded_separator\n')).toBe(true);
    });
  });

  describe('HTML', () => {
    it('inserts the new sender’s signature when identities arrive before the editor', () => {
      editorState.waiting = true;
      setIdentities([]);
      try {
        const view = render(<EmailComposer />);
        setIdentities([SALES]);
        view.rerender(<EmailComposer />);
        editorState.waiting = false;
        view.rerender(<EmailComposer />);
        expect(editorState.html).toContain('Sales team');
      } finally {
        editorState.waiting = false;
      }
    });

    it('puts the signature of the picked alias above the "wrote:" line', async () => {
      useSettingsStore.setState({ signaturePosition: 'above_quote' });
      setIdentities([UNSIGNED_ME, SALES]);
      const onSend = vi.fn();
      render(<EmailComposer mode="reply" replyTo={REPLY_TO} onSend={onSend} />);

      const sent = await send(onSend);
      const html = sent.htmlBody ?? '';
      expect(html).toContain('<i>Sales team</i>');
      expect(html.indexOf('<i>Sales team</i>')).toBeLessThan(html.indexOf('reply_line'));
    });

    // #1503: with the delimiter on, a reply started with the "-- " line, so
    // there was no line above the signature to type the reply into.
    it('leaves an empty line above the delimiter', () => {
      useSettingsStore.setState({ signaturePosition: 'above_quote' });
      setIdentities([ME]);
      render(<EmailComposer mode="reply" replyTo={TO_ME} />);

      const html = screen.getByTestId('rich-text-editor').getAttribute('data-html')!;
      expect(html.startsWith('<p></p><p data-signature-block="separator">-- </p>')).toBe(true);
    });

    it('leaves an empty line above a delimiter that arrives with late identities', async () => {
      useSettingsStore.setState({ signaturePosition: 'above_quote' });
      setIdentities([]);
      const props = { mode: 'reply' as const, replyTo: TO_ME };
      const { rerender } = render(<EmailComposer {...props} />);
      setIdentities([ME]);
      rerender(<EmailComposer {...props} />);

      await waitFor(() => expect(editorState.html).toContain('<b>Alice</b>'));
      const lines = new DOMParser().parseFromString(editorState.html, 'text/html').body.children;
      expect(lines[0].tagName).toBe('P');
      expect(lines[0].textContent).toBe('');
      expect(lines[0].hasAttribute('data-signature-block')).toBe(false);
      expect(lines[1].getAttribute('data-signature-block')).toBe('separator');
    });
  });

  it('still signs a reply below the quote at send time by default', async () => {
    setIdentities([UNSIGNED_ME, SALES]);
    const onSend = vi.fn();
    render(<EmailComposer mode="reply" replyTo={REPLY_TO} onSend={onSend} />);

    const sent = await send(onSend);
    expect(sent.htmlBody).toMatch(/Original text[\s\S]*<i>Sales team<\/i>$/);
    expect(sent.body).toMatch(/Original text[\s\S]*Sales team$/);
  });
});


describe('reply quote attribution markers', () => {
  afterEach(() => {
    useSettingsStore.setState({ plainTextMode: false, signaturePosition: 'below_quote' });
  });

  it.each(['reply', 'replyAll'] as const)('marks the HTML original in %s mode', (mode) => {
    render(<EmailComposer mode={mode} replyTo={TO_ME} />);
    const html = screen.getByTestId('rich-text-editor').getAttribute('data-html')!;
    expect(html).toContain('data-reply-quote-start="true"');
    expect(html).toContain('Original text');
  });

  it('marks the attribution of a plain-text original composed in rich-text mode', () => {
    render(<EmailComposer mode="reply" replyTo={{ ...TO_ME, htmlBody: undefined }} />);
    const html = screen.getByTestId('rich-text-editor').getAttribute('data-html')!;
    expect(html).toContain('data-reply-quote-start="true"');
    expect(html).toContain('<blockquote');
  });

  it('marks the forward header without folding it', () => {
    render(<EmailComposer mode="forward" replyTo={TO_ME} />);
    const html = screen.getByTestId('rich-text-editor').getAttribute('data-html')!;
    expect(html).not.toContain('data-reply-quote-start');
    expect(html).toContain('<p data-forward-header="true">forwarded_separator<br>');
    expect(html).toContain('Original text');
  });

  it('marks the forward header of a plain-text original composed in rich-text mode', () => {
    render(<EmailComposer mode="forward" replyTo={{ ...TO_ME, htmlBody: undefined }} />);
    const html = screen.getByTestId('rich-text-editor').getAttribute('data-html')!;
    expect(html).not.toContain('data-reply-quote-start');
    expect(html).toMatch(/<p data-forward-header="true">forwarded_separator<br>[^]*<\/p>Original text/);
  });

  it('preserves a simple plugin attribution', () => {
    render(<EmailComposer mode="reply" replyTo={{ ...TO_ME, quoteHeaderHtml: '<p><b>From:</b> Bob</p>', quoteWrapInBlockquote: false }} />);
    const html = screen.getByTestId('rich-text-editor').getAttribute('data-html')!;
    expect(html).toContain('<p data-reply-quote-start="true"><b>From:</b> Bob</p>');
  });
});

// The forwarded header had From, Date and Subject only; Gmail and Outlook
// also say who the mail went to.
describe('forwarded header recipients', () => {
  afterEach(() => {
    useSettingsStore.setState({ plainTextMode: false, signaturePosition: 'below_quote' });
    setIdentities([ME]);
  });
  const FORWARDED = {
    ...REPLY_TO,
    to: [{ name: 'Anna Becker', email: 'anna@example.com' }, { email: 'team@example.com' }],
    cc: [{ name: 'Carol', email: 'carol@example.com' }],
  };

  it('lists To and Cc in a plain text forward', async () => {
    useSettingsStore.setState({ plainTextMode: true });
    const onSend = vi.fn();
    render(<EmailComposer mode="forward" replyTo={FORWARDED} prefill={{ to: ['dave@example.com'] }} onSend={onSend} />);
    const sent = await send(onSend);
    expect(sent.body).toContain('subject_label: Question\nforward_to_label: Anna Becker <anna@example.com>, team@example.com\nforward_cc_label: Carol <carol@example.com>\n\nOriginal text');
  });

  // escapeHtml is mocked to pass values through in this file.
  it('lists To and Cc in an HTML forward', () => {
    render(<EmailComposer mode="forward" replyTo={FORWARDED} />);
    const html = screen.getByTestId('rich-text-editor').getAttribute('data-html')!;
    expect(html).toContain('subject_label: Question<br>forward_to_label: Anna Becker <anna@example.com>, team@example.com<br>forward_cc_label: Carol <carol@example.com><br><br>');
  });

  it('leaves out a Cc line when nobody was copied', () => {
    render(<EmailComposer mode="forward" replyTo={{ ...FORWARDED, cc: [] }} />);
    const html = screen.getByTestId('rich-text-editor').getAttribute('data-html')!;
    expect(html).toContain('forward_to_label: ');
    expect(html).not.toContain('forward_cc_label');
  });
});
