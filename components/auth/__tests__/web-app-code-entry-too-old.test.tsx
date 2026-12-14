import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', () => ({ useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}` }));

const { WebAppCodeEntry } = await import('../web-app-code-entry');

// The code typed into the installed app signs it in; a server too old for
// Bulwark says so there instead of "that didn't work".
describe('WebAppCodeEntry', () => {
  it.each([
    [{ kind: 'failed' as const, reason: 'server_too_old' as const }, 'login.error.server_too_old'],
    [{ kind: 'failed' as const }, 'login.web_app.failed'],
  ])('shows why the sign-in failed: %j', async (outcome, text) => {
    render(<WebAppCodeEntry onSubmit={async () => outcome} onCancel={() => {}} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '123456' } });
    fireEvent.submit(screen.getByTestId('web-app-code-entry'));
    expect(await screen.findByText(text)).toBeTruthy();
  });
});
