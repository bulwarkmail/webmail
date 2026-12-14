import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ResourceFinder } from '../resource-finder';
import { sanitizeResources, DEFAULT_ORGANISATION_POLICY } from '@/lib/admin/organisation-policy';
import { usePolicyStore } from '@/stores/policy-store';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { buildParticipantMap } from '@/lib/calendar-participants';

const lookup = vi.hoisted(() => vi.fn(() => ({
  kind: 'ok', statuses: { 'large@work.test': { status: 'free' }, 'small@work.test': { status: 'busy' } },
})));
vi.mock('../participant-availability', () => ({ useAttendeeAvailability: lookup }));
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
const rooms = [
  { id: 'one', name: 'Large', email: 'Large@work.test', capacity: 12, kind: 'location', equipment: 'Projector' },
  { id: 'two', name: 'Small', email: 'small@work.test', capacity: 4, kind: 'location' },
];
const props = { attendees: [], start: new Date('2026-03-29T01:30Z'), end: new Date('2026-03-29T02:30Z'), onAdd: vi.fn() };
afterEach(() => {
  cleanup();
  usePolicyStore.setState({ policy: DEFAULT_POLICY });
  vi.clearAllMocks();
});

it('does no availability work until opened, filters by equipment and capacity, and invites a resource', async () => {
  const list = sanitizeResources([...rooms, { ...rooms[0], id: 'other' }, { id: 'bad', email: 'invalid' }])!;
  expect(list).toHaveLength(2);
  usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, organisation: { ...DEFAULT_ORGANISATION_POLICY, resources: { list } } } });
  render(<ResourceFinder {...props} />);
  expect(lookup).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('resources.title'));
  expect(await screen.findByRole('button', { name: /Small/ })).toBeDisabled();
  expect(lookup).toHaveBeenCalledWith(list, props.start, props.end);
  fireEvent.click(screen.getByRole('checkbox'));
  expect(screen.queryByText('Small')).toBeNull();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'projector' } });
  expect(screen.queryByText('Small')).toBeNull();
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '15' } });
  expect(screen.getByRole('status')).toBeVisible();
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '10' } });
  fireEvent.click(screen.getByRole('button', { name: /Large/ }));
  const invitation = { name: 'Large', kind: 'location' as const, email: 'large@work.test' };
  expect(props.onAdd).toHaveBeenCalledWith(invitation);
  const fields = buildParticipantMap({ name: 'Jo', email: 'jo@work.test' }, [invitation]);
  expect(Object.values(fields)).toContainEqual(expect.objectContaining({
    kind: 'location', email: invitation.email, participationStatus: 'needs-action', scheduleAgent: 'server',
  }));
});

it('is absent by default', () => {
  const { container } = render(<ResourceFinder {...props} />);
  expect(container).toBeEmptyDOMElement();
  expect(lookup).not.toHaveBeenCalled();
});

it('finds available rooms beyond a busy first page', async () => {
  const list = sanitizeResources([
    ...Array.from({ length: 8 }, (_, index) => ({
      ...rooms[1], id: 'busy-' + index, email: 'busy' + index + '@work.test',
    })),
    rooms[0],
  ])!;
  usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, organisation: { ...DEFAULT_ORGANISATION_POLICY, resources: { list } } } });
  render(<ResourceFinder {...props} />);
  fireEvent.click(screen.getByText('resources.title'));
  const box = await screen.findByRole('checkbox');
  expect(screen.queryByText('Large')).toBeNull();
  fireEvent.click(box);
  expect(screen.getByText('Large')).toBeVisible();
  expect(screen.queryByText('1–8 / 9')).toBeNull();
});
