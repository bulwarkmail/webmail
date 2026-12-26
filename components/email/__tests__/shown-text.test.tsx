// @vitest-environment jsdom
// A subject and a sender's name are the sender's text: everywhere they are drawn, characters that turn
// the text around them or hide in it are gone, and a name passes for no other address.
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { groupEmailsByThread } from '@/lib/thread-utils';
import { defaultQuoteHeader } from '@/lib/quote-header';
import { useSettingsStore } from '@/stores/settings-store';
import { useUIStore } from '@/stores/ui-store';
import { buildMessagePrintFields } from '../message-print-fields';
import { SearchSnippetText } from '../search-snippet-text';
import { AttachmentNameText } from '../attachment-name-text';
import { ThreadListItem } from '../thread-list-item';

vi.mock('@/hooks/use-email-drag', () => ({ useEmailDrag: () => ({ dragHandlers: {}, isDragging: false }) }));

const HIDDEN = /[\u202a-\u202e\u200b\u2060\ufeff]/;
const mail = (id: string, overrides: Partial<Email> = {}): Email => ({
  id, threadId: 't', mailboxIds: { inbox: true }, keywords: { $seen: true }, size: 1, receivedAt: '2026-01-15T10:00:00Z',
  from: [{ name: '\u202eelpmaxe.knab@ecivres', email: 'x7@mailer.example' }], to: [{ email: 'me@example.org' }],
  subject: 'Invoice \u202egpj.exe\u200b', hasAttachment: false, ...overrides,
}) as Email;

const settingsAtStart = useSettingsStore.getState();
beforeEach(() => { useUIStore.setState({ isMobile: false, isCompact: false, isDesktop: true }); });
afterEach(() => { cleanup(); useSettingsStore.setState(settingsAtStart, true); });

function row(emails: Email[], settings = {}) {
  useSettingsStore.setState({ mailLayout: 'split', listColumns: false, showPreview: true, ...settings });
  return render(<ThreadListItem thread={groupEmailsByThread(emails)[0]} isExpanded={false} onToggleExpand={() => {}} onEmailSelect={() => {}} />).container;
}

describe('sender-written text', () => {
  it.each([['one message', [mail('a')]], ['a conversation', [mail('a'), mail('b', { receivedAt: '2026-01-15T11:00:00Z' })]]])('is clean in the list row of %s', (_name, emails) => {
    const html = row(emails).innerHTML;
    expect(html).toContain('Invoice gpj.exe');
    // data-subject is what tests and automations look a row up by: the subject as sent.
    expect(html.replace(/ data-subject="[^"]*"/g, '')).not.toMatch(HIDDEN);
  });

  it('is clean in a printout', () => {
    const fields = buildMessagePrintFields({
      email: mail('a', { from: [{ name: 'Ann <ann@bank.example>', email: 'x7@mailer.example' }] }), html: '', isHtml: true, attachments: [],
      timeFormat: '24h', noSubject: '-', unknownSender: '-', partlySigned: '',
    });
    expect(fields.subject).toBe('Invoice gpj.exe');
    expect(fields.sender).toBe('Ann <x7@mailer.example>');
  });

  it('can\'t turn the address after it in a reply\'s attribution', () => {
    const { text } = defaultQuoteHeader({ mode: 'forward', email: mail('a'), timeFormat: '24h', unknownLabel: '-' });
    expect(text).toContain('<x7@mailer.example>');
    expect(text).not.toMatch(HIDDEN);
  });

  it('is clean in a search hit', () => {
    expect(render(<SearchSnippetText snippet={'<mark>Invoice</mark> \u202egpj.exe'} />).container.textContent).toBe('Invoice gpj.exe');
  });

  it('shows a long file name\'s extension', () => {
    const { container } = render(<AttachmentNameText name={'invoice for the month of december'.repeat(4) + '.exe'} />);
    expect(container.querySelector('.shrink-0')!.textContent).toBe('.exe');
  });

  it('keeps a name of wide characters in its room, a short Latin one whole', () => {
    const wide = render(<AttachmentNameText name={'\u5831'.repeat(19) + '.xlsx'} className="max-w-[150px]" />).container;
    expect(wide.firstElementChild!.className).toContain('max-w-[150px]');
    expect(wide.querySelector('.shrink-0')!.textContent).toBe('.xlsx');
    expect(render(<AttachmentNameText name="report-2026.xlsx" className="max-w-[150px]" />).container.innerHTML).toBe('<span class="min-w-0 truncate">report-2026.xlsx</span>');
  });

  it('stays as written in right-to-left and Persian mail', () => {
    const html = row([mail('a', { from: [{ name: 'سارة أحمد', email: 's@mailer.example' }], subject: 'می\u200cخواهم \u2067שלום\u2069' })]).innerHTML;
    expect(html).toContain('سارة أحمد');
    expect(html).toContain('می\u200cخواهم \u2067שלום\u2069');
  });
});
