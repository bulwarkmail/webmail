"use client";

import { createContext } from 'react';
import type { StructuredCard } from '@/lib/structured-mail/types';

/**
 * The cards shown for one message. useBookingCalendar reads it to leave out
 * events whose uid another card of the same mail also has. Empty without a
 * provider.
 */
export const MailCardsContext = createContext<readonly StructuredCard[]>([]);
