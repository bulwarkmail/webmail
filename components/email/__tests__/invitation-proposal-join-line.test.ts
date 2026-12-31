import { expect, it } from 'vitest';
import { buildProposalPatch } from '../invitation-proposal';
import type { CalendarEvent } from '@/lib/jmap/types';

const event = (uri: string, description: string) => ({
  title: 'Visit', description, virtualLocations: { vl1: { '@type': 'VirtualLocation', uri } },
}) as unknown as Partial<CalendarEvent>;
const LINK = 'https://meet.example.com/abc';
const OTHER = 'https://meet.example.com/def';

it('takes the line for the meeting link along with a link a guest proposes', () => {
  const mine = event(LINK, `Agenda\n\nJoin: ${LINK}`);
  expect(buildProposalPatch(mine, event(OTHER, mine.description!))?.description).toBe(`Agenda\n\nJoin: ${OTHER}`);
  // A text without our line stays as it is.
  expect(buildProposalPatch(event(LINK, 'Agenda'), event(OTHER, 'Agenda'))).not.toHaveProperty('description');
});
