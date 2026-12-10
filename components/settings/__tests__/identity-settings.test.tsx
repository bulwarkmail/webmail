import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import en from '@/locales/en/common.json';
import { EmailAddressesSection } from '../identity-settings';

// The Account page's "Addresses and signatures": the addresses with their
// signatures in place (addresses-section.test.tsx), no dialog behind a
// button, and sub-addressing explained in the same section.

vi.mock('../addresses-section', () => ({
  AddressesSection: ({ children }: { children?: React.ReactNode }) => (
    <div data-settings-section="addresses" data-testid="addresses">{children}</div>
  ),
}));

describe('Addresses and signatures section', () => {
  it('explains sub-addressing in the section, with no button that opens a dialog', () => {
    render(<EmailAddressesSection />);
    const section = screen.getByTestId('addresses');
    const row = within(section).getByText('sub_addressing.label').closest('[data-search-label]') as HTMLElement;
    expect(within(row).getByText('sub_addressing.description')).toBeTruthy();
    // Only the glossary info button that explains the term.
    expect(within(row).queryAllByRole('button').map((b) => b.getAttribute('data-glossary-term'))).toEqual(['sub_addressing']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // settings-02: one place for an address and its signature, named so.
  it('is called addresses and signatures, without "identity"', () => {
    expect(en.uxs2_ident.addresses.title).toBe('Addresses and signatures');
    expect(JSON.stringify(en.uxs2_ident.addresses)).not.toMatch(/identit/i);
    expect(en.uxs2_ident.addresses).not.toHaveProperty('manage');
  });
});
