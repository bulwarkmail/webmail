import type { NextRequest } from 'next/server';
import { schedulingRequest } from '@/lib/calendar/scheduling-request';
import { operateBooking } from '@/lib/calendar/booking-pages';

export function POST(request: NextRequest) {
  return schedulingRequest(request, process.env.BOOKING_PAGES_ENABLED === 'true', 'booking-pages', operateBooking);
}
