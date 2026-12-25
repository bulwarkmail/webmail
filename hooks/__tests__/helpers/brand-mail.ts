import { renderHook } from '@testing-library/react';
import type { Email } from '@/lib/jmap/types';
import { parseAuthenticationResults } from '@/lib/email-headers';
import { useBrandDomain } from '../../use-brand-domain';

/** The results of a message that passed every check. */
export const PASS = 'mx.example.org; dkim=pass header.d=airline.example; spf=pass smtp.mailfrom=bounce@airline.example; dmarc=pass header.from=airline.example';

/** A message as the list has it: its results, but not whether they were written on receipt. */
export const row = (blobId: string, extra: Partial<Email> = {}) => ({
  from: [{ email: 'bookings@airline.example' }], blobId, size: 1200,
  authenticationResults: parseAuthenticationResults([PASS]),
  ...extra,
}) as unknown as Email;
/** The same message as the reader gets it: the full fetch has decided the receipt flag. */
export const opened = (blobId: string, onReceipt: boolean, extra: Partial<Email> = {}) => row(blobId, { authenticationResultsOnReceipt: onReceipt, ...extra });
/** The domain whose logo the message shows. */
export const logo = (email: Email) => renderHook(() => useBrandDomain(email)).result.current;
