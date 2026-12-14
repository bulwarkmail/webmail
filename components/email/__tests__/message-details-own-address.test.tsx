// The recipients line says "me" for the user's own address, also with a
// sub-address tag. It hard-coded "+" although the delimiter is a setting
// (Settings > Sub-addressing), and compared the name before the "+" only,
// so me+anything@another-domain read as "me" too.
import { afterEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Email } from '@/lib/jmap/types';

const { MessageRecipientsLine, isOwnAddress } = await import('../message-details');
const { useSettingsStore } = await import('@/stores/settings-store');

const originalDelimiter = useSettingsStore.getState().subAddressDelimiter;
afterEach(() => useSettingsStore.setState({ subAddressDelimiter: originalDelimiter }));

describe('isOwnAddress', () => {
  it('matches the address and its tagged forms with the configured delimiter', () => {
    expect(isOwnAddress('Me@Example.org', 'me@example.org', '+')).toBe(true);
    expect(isOwnAddress('me+news@example.org', 'me@example.org', '+')).toBe(true);
    expect(isOwnAddress('me-news@example.org', 'me@example.org', '-')).toBe(true);
    expect(isOwnAddress('me+news@example.org', 'me@example.org', '-')).toBe(false);
  });

  it('does not take the same name at another domain for the user', () => {
    expect(isOwnAddress('me+news@other.example', 'me@example.org', '+')).toBe(false);
    expect(isOwnAddress('me@other.example', 'me@example.org', '+')).toBe(false);
  });

  it('matches a login without a domain by its name', () => {
    expect(isOwnAddress('me+news@example.org', 'me', '+')).toBe(true);
    expect(isOwnAddress('someone@example.org', 'me', '+')).toBe(false);
  });
});

describe('recipients line', () => {
  it('labels a tagged address with the configured delimiter as me', () => {
    useSettingsStore.setState({ subAddressDelimiter: '-' });
    const email = {
      id: 'e1', from: [{ email: 'sender@t.example' }],
      to: [{ name: 'Tagged', email: 'me-shop@example.org' }], cc: [],
    } as unknown as Email;
    render(<MessageRecipientsLine email={email} currentUserEmail="me@example.org" expanded={false} onToggle={() => {}} />);
    expect(screen.getByText('recipient_me')).toBeInTheDocument();
    expect(screen.queryByText('Tagged')).toBeNull();
  });
});
