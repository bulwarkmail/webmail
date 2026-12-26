import { render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { ComposerMailTips } from '../composer-mailtips';
import { usePolicyStore } from '@/stores/policy-store';
import { useAuthStore } from '@/stores/auth-store';
import { DEFAULT_ORGANISATION_POLICY } from '@/lib/admin/organisation-policy';
import { DEFAULT_POLICY } from '@/lib/admin/types';

describe('composer mail tips alignment', () => {
  it('lines up the External notice with the From, To and Subject fields', async () => {
    usePolicyStore.setState({
      policy: {
        ...DEFAULT_POLICY,
        organisation: {
          ...DEFAULT_ORGANISATION_POLICY,
          externalMail: { ...DEFAULT_ORGANISATION_POLICY.externalMail, recipientWarning: true },
        },
      },
    });
    useAuthStore.setState({ identities: [{ email: 'me@example.com' }] } as never);

    render(
      <ComposerMailTips
        senderEmail="me@example.com"
        to={[{ email: 'dave@org-two.test' }]}
        cc={[]}
        bcc={[]}
        missingLabel={false}
        onFixAddress={vi.fn()}
      />,
    );

    const notice = await waitFor(() => screen.getByTestId('composer-mailtips'));
    expect(notice).toHaveTextContent('external_mail.sender_label');
    expect(notice).toHaveTextContent('org-two.test');
    // The field labels start at 4.5rem (3rem label + 1rem padding + 0.5rem gap),
    // 5.5rem from md up. Logical padding-start keeps it aligned in RTL too (#2459).
    expect(notice.className).toContain('ps-[4.5rem]');
    expect(notice.className).toContain('md:ps-[5.5rem]');
    expect(notice.className).toContain('pe-4');
    expect(notice.className).not.toContain('pl-');
  });
});
