// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { MessageDetailsPanel } from '../message-details';

describe('the Reply-To row of the details', () => {
  const show = (replyTo: { name?: string; email: string | null }[]) => render(
    <MessageDetailsPanel
      email={{
        id: 'e1', from: [{ name: 'Anna', email: 'anna@corp.example' }], to: [{ email: 'me@example.org' }],
        replyTo, receivedAt: '2026-01-01T00:00:00Z', keywords: {}, size: 1,
      } as unknown as Email}
      timeFormat="24h" brandDomain={undefined} listHeaders={null} pluginEmailView={null} hasPluginSection={false}
    />,
  ).container.textContent ?? '';

  it('shows every address when any of them isn\'t the sender\'s, the name\'s owner or not', () => {
    const text = show([{ name: 'Anna', email: 'anna@corp.example' }, { name: 'Anna', email: 'collector@other.example' }]);
    expect(text).toContain('Anna <collector@other.example>');
    expect(text).toContain('Anna <anna@corp.example>');
  });

  it('leaves out an entry the server sent without an address', () => {
    expect(show([{ name: 'Undisclosed', email: null }])).not.toContain('reply_to_label');
    expect(show([{ name: 'Undisclosed', email: null }, { name: 'Anna', email: 'collector@other.example' }])).toContain('Anna <collector@other.example>');
  });

  it('is left out when a reply goes to the sender', () => {
    expect(show([{ name: 'Anna', email: 'Anna@Corp.example' }])).not.toContain('reply_to_label');
  });
});
