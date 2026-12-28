import type { ReactNode } from 'react';

/**
 * components/email/mail-ask for a reader whose toolbar is mocked away: `confirm` answers
 * what the toolbar would ask. For `vi.mock('@/components/email/mail-ask', ...)`.
 */
export const mailAskAnswering = (confirm: (options: Record<string, unknown>) => Promise<boolean>) => ({
  MailAskProvider: ({ children }: { children: ReactNode }) => children,
  readerPlace: (email: { id: string }) => `reader:${email.id}`,
  confirmAt: (ask: typeof confirm, at: string) => (options: Record<string, unknown>) => ask({ ...options, at }),
  useMailAskOwner: () => ({ ask: { confirm, place: (_at: string, row: ReactNode) => row, askingAt: null }, fallback: null }),
});
