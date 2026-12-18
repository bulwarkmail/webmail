import type { NextRequest } from 'next/server';
import { schedulingRequest } from '@/lib/calendar/scheduling-request';
import { operatePoll } from '@/lib/calendar/meeting-polls';

export function POST(request: NextRequest) {
  return schedulingRequest(request, 'meetingPollsEnabled', 'meeting-polls', operatePoll);
}
