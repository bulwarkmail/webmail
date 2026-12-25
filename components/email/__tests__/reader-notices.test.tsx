import React from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ReaderNotice, RemoteContentNotice, type ReaderNoticeTone } from '../reader-banners';
import { ReadReceiptBanner } from '../read-receipt-banner';
import { renderInvitationError, renderInvitationLoading } from '../invitation-banner-parts';
import { CardShell } from '../structured-mail/card-parts';
import { BarButton, InfoBar } from '@/lib/plugin-sandbox/ui-kit';
import { AlertTriangle, CalendarEvent } from '@/components/icons';

// The reader's notices are one family: the icon plain, in the notice's text
// colour, on its first line, then the text, then the actions. They had round
// tinted icon chips with a soft shadow, and English written into the code
// ("External Content", "Read receipt", "Requested by").

const t = ((key: string) => key) as never;
const notices: Array<[string, () => React.ReactElement]> = [
  ['the blocked-content notice', () => <RemoteContentNotice blockedByOrg={false} onLoad={() => {}} onTrustSender={() => {}} />],
  ['the read receipt', () => <ReadReceiptBanner requestedBy="boss@example.org" onSend={vi.fn().mockResolvedValue(undefined)} onIgnore={() => {}} />],
  ['the invitation being read', () => renderInvitationLoading(t)],
  ['the unreadable invitation', () => renderInvitationError(t, 'bad line 3')],
  ['a structured mail card', () => <CardShell name="Flight" icon={CalendarEvent} eyebrow="Flight" title="Berlin to Rome" kind="flight" senderDomain="example.com" />],
];

describe.each(notices)('%s', (_name, notice) => {
  it('is the shared notice row: a plain icon on the first line, no chip', () => {
    const { container } = render(notice());
    const row = container.querySelector('[data-reader-notice]') as HTMLElement;
    expect(row).not.toBeNull();
    const icon = row.firstElementChild as SVGElement;
    expect(icon.tagName.toLowerCase()).toBe('svg');
    // Level with the first line: 2 px down, or with the label of a button beside it.
    const besideButton = !!row.querySelector('button');
    expect(icon).toHaveClass('w-4', besideButton ? 'mt-2.5' : 'mt-0.5');
    expect(row.children[1].firstElementChild!.classList.contains('py-2')).toBe(besideButton);
    expect(container.querySelector('.rounded-full.shadow-sm')).toBeNull();
    expect(container.querySelector('.shadow-sm')).toBeNull();
  });

  it('says nothing in English that the translations do not', () => {
    const { container } = render(notice());
    expect(container.textContent).not.toMatch(/External Content|Read receipt|Requested by/);
  });
});

const TONE_TEXT = /\btext-(success|warning|destructive|info|primary)\b/;

// Yellow, green or blue text on the white reader can't be read (about 1.9:1
// for the sender check's warning): only the icon carries the tone.
describe('a notice in a tone', () => {
  it.each(['success', 'warning', 'destructive', 'foreground', 'muted'] as ReaderNoticeTone[])('%s keeps its text out of the tone colour', (tone) => {
    const { container, getByText } = render(<ReaderNotice icon={AlertTriangle} tone={tone}><span>Sender not verified</span></ReaderNotice>);
    const icon = container.querySelector('[data-reader-notice] > svg') as SVGElement;
    if (tone !== 'muted' && tone !== 'foreground') expect(icon.getAttribute('class')).toContain(`text-${tone}`);
    for (let el: HTMLElement | null = getByText('Sender not verified'); el && !el.hasAttribute('data-reader-notice'); el = el.parentElement) {
      expect(el.className, el.outerHTML).not.toMatch(TONE_TEXT);
    }
  });
});

// A plugin's info bar is drawn as the reader's notices are, with what the
// plugin passes laid out as it always was.
describe("a plugin's info bar", () => {
  it.each(['warning', 'success', 'info', 'danger'] as const)('has a plain icon in its %s tone and the text in the foreground colour', (tone) => {
    const { container, getByText } = render(<InfoBar tone={tone} icon="alert-triangle" eyebrow="S/MIME" title="Signature not verified" />);
    expect(container.querySelector('.shadow-sm, .w-10, .rounded-full')).toBeNull();
    expect(container.querySelector('.w-4.h-4.flex-shrink-0')).not.toBeNull();
    for (let el: HTMLElement | null = getByText('Signature not verified'); el && el !== container; el = el.parentElement) {
      expect(el.className, el.outerHTML).not.toMatch(TONE_TEXT);
    }
  });

  it('puts the label muted at the start of the line, and the children under it, in one column', () => {
    const { getByText, getByTestId } = render(
      <InfoBar icon="sparkles" eyebrow="Assistant" title="Summary"><div data-testid="result">Three points</div></InfoBar>,
    );
    const label = getByText('Assistant');
    const title = getByText('Summary');
    expect(title.firstElementChild).toBe(label);
    expect(label.className).toContain('text-muted-foreground');
    const column = getByTestId('result').parentElement!;
    expect(column.contains(title)).toBe(true);
    expect(column.lastElementChild).toBe(getByTestId('result'));
    expect(column.className).toContain('space-y-2');
    expect(column.className).not.toMatch(/\bflex-wrap\b|\bflex-row\b|\bjustify-between\b/);
  });

  it('compact, puts the children after the line on one row', () => {
    const { getByText, getByTestId } = render(
      <InfoBar compact icon="mail" title="Remote images hidden"><button data-testid="load">Load</button></InfoBar>,
    );
    const title = getByText('Remote images hidden');
    expect(title.nextElementSibling).toBe(getByTestId('load'));
    expect(title.parentElement!.className).toContain('flex-wrap');
  });

  it('draws a bar button with its icon before its text, inside the button', () => {
    const { getByRole } = render(<BarButton icon="check">Accept</BarButton>);
    const button = getByRole('button');
    expect(button.textContent).toBe('Accept');
    expect(button.firstElementChild?.tagName.toLowerCase()).toBe('svg');
  });
});

describe('the read receipt once sent', () => {
  // The Send button that had focus is replaced: focus fell back to the page.
  it('takes focus and is read out as a status', async () => {
    const { getByText, findByRole } = render(<ReadReceiptBanner requestedBy="boss@example.org" onSend={vi.fn().mockResolvedValue(undefined)} onIgnore={() => {}} />);
    const send = getByText('send').closest('button')!;
    send.focus();
    await act(async () => { fireEvent.click(send); });
    const status = await findByRole('status');
    expect(status).toHaveTextContent('sent');
    expect(document.activeElement).toBe(status);
  });

  // It took focus back on every redraw of the reader: typing in the quick
  // reply, a sync moved focus to "Read receipt sent." mid-word.
  it('leaves focus where the user put it when the reader draws it again', async () => {
    function Reader({ tick }: { tick: number }) {
      return (
        <div data-tick={tick}>
          <ReadReceiptBanner requestedBy="boss@example.org" onSend={async () => {}} onIgnore={() => {}} />
          <textarea aria-label="reply" />
        </div>
      );
    }
    const { getByText, getByLabelText, findByRole, rerender } = render(<Reader tick={0} />);
    await act(async () => { fireEvent.click(getByText('send').closest('button')!); });
    await findByRole('status');
    const reply = getByLabelText('reply');
    reply.focus();
    rerender(<Reader tick={1} />);
    rerender(<Reader tick={2} />);
    expect(document.activeElement).toBe(reply);
  });
});

describe('the notices name themselves for screen readers', () => {
  it('in the translations', () => {
    const { getByRole, unmount } = render(<RemoteContentNotice blockedByOrg={false} onLoad={() => {}} />);
    expect(getByRole('group').getAttribute('aria-label')).toBe('external_content_label');
    unmount();
    const receipt = render(<ReadReceiptBanner requestedBy="boss@example.org" onSend={vi.fn().mockResolvedValue(undefined)} onIgnore={() => {}} />);
    expect(receipt.getByRole('group').getAttribute('aria-label')).toBe('label');
    expect(receipt.container.textContent).toContain('requested_by');
  });
});
