import React from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RemoteContentNotice } from '../reader-banners';
import { ReadReceiptBanner } from '../read-receipt-banner';
import { renderInvitationError, renderInvitationLoading } from '../invitation-banner-parts';
import { CardShell } from '../structured-mail/card-parts';
import { InfoBar } from '@/lib/plugin-sandbox/ui-kit';
import { CalendarEvent } from '@/components/icons';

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
    expect(icon.getAttribute('class')).toMatch(/\bw-4\b.*\bmt-0\.5\b/);
    expect(container.querySelector('.rounded-full.shadow-sm')).toBeNull();
    expect(container.querySelector('.shadow-sm')).toBeNull();
  });

  it('says nothing in English that the translations do not', () => {
    const { container } = render(notice());
    expect(container.textContent).not.toMatch(/External Content|Read receipt|Requested by/);
  });
});

// A plugin's info bar is drawn as the reader's notices are.
describe("a plugin's info bar", () => {
  it('has a plain icon on its first line, no chip and no label above the line', () => {
    const { container } = render(<InfoBar tone="warning" icon="alert-triangle" eyebrow="S/MIME" title="Signature not verified" />);
    expect(container.querySelector('.shadow-sm, .w-10')).toBeNull();
    expect(container.innerHTML).not.toContain('0.6875rem');
    expect(container.querySelector('.w-4.h-4.flex-shrink-0')).not.toBeNull();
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
