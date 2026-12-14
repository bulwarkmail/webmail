import type { NextRequest } from 'next/server';
import { schedulingRequest } from '@/lib/calendar/scheduling-request';
import { operatePoll } from '@/lib/calendar/meeting-polls';

export function POST(request: NextRequest) {
  return schedulingRequest(request, process.env.MEETING_POLLS_ENABLED === 'true', 'meeting-polls', operatePoll);
}
