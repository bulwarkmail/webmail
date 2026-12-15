import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RemoteContentNotice } from '../reader-banners';
import { ReadReceiptBanner } from '../read-receipt-banner';
import { renderInvitationError, renderInvitationLoading } from '../invitation-banner-parts';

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
