/**
 * What each JMAPClient method sends and what it makes of the answer, against
 * a scripted server in each of its modes (SERVER_MODES: success, method
 * errors with and without a description, refusals of writes only, refused
 * objects, a missing answer, HTTP 500, a failed connection, a partial
 * answer). The snapshots record the requests (`using` and the method calls
 * with their call ids) and the outcome (the value, or the error thrown), so a
 * change to either shows up here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient, clientHostOf } from '../client';
import type { CalendarEvent } from '../types';
import { useSettingsStore } from '@/stores/settings-store';
import { installFakeServer, PRIMARY, SERVER, SERVER_MODES, SHARED, stable, type FakeServer } from './fake-jmap-server';

type Invoke = (client: JMAPClient) => unknown;

const event = {
  id: 'ev1', uid: 'uid-ev1', title: 'Planning review for the whole quarter with every team, long title here', start: '2026-01-02T10:00:00', duration: 'PT1H', timeZone: 'Europe/Berlin',
  calendarIds: { q1: true }, organizerCalendarAddress: 'mailto:me@example.test', sequence: 1,
  participants: {
    me: { '@type': 'Participant', email: 'me@example.test', calendarAddress: 'mailto:me@example.test', name: 'Me', roles: { owner: true, attendee: true }, participationStatus: 'accepted' },
    ann: { '@type': 'Participant', email: 'ann@example.test', calendarAddress: 'mailto:ann@example.test', name: 'Ann Example With A Fairly Long Display Name', roles: { attendee: true }, participationStatus: 'needs-action', expectReply: true },
    bob: { '@type': 'Participant', sendTo: { imip: 'mailto:bob@example.test' }, roles: { attendee: true } },
  },
} as unknown as CalendarEvent;

const CASES: Record<string, Invoke> = {
  // Mailboxes and changes
  getQuota: (c) => c.getQuota(),
  getMailboxes: (c) => c.getMailboxes(),
  getMailboxesShared: (c) => c.getMailboxes(SHARED),
  getAllMailboxesWithState: (c) => c.getAllMailboxesWithState(),
  getMailboxesByIds: (c) => c.getMailboxesByIds(['mb-inbox'], SHARED),
  getEmailChanges: (c) => c.getEmailChanges('Email-state-1', undefined, 50),
  getMailboxChanges: (c) => c.getMailboxChanges('Mailbox-state-1', SHARED),
  createMailbox: (c) => c.createMailbox('New', 'mb-inbox', undefined, { role: 'archive' }),
  updateMailbox: (c) => c.updateMailbox('mb-1', { name: 'Renamed', parentId: null }),
  updateMailboxes: (c) => c.updateMailboxes({ 'mb-1': { sortOrder: 2 }, 'mb-2': { name: 'Two' } }),
  deleteMailbox: (c) => c.deleteMailbox('mb-1', undefined, { removeEmails: true }),
  // Email lists and reading
  getEmails: (c) => c.getEmails('mb-inbox', undefined, 25, 0, undefined, true, undefined, [{ property: 'receivedAt', isAscending: false }] as never),
  getEmailsShared: (c) => c.getEmails('mb-inbox', SHARED, 25, 0, '$flagged'),
  getDraftThreads: (c) => c.getDraftThreads(),
  getEmailsInMailbox: (c) => c.getEmailsInMailbox('mb-inbox'),
  getTagCounts: (c) => c.getTagCounts(['red', 'blue'], undefined, ['mb-trash']),
  discoverKeywords: (c) => c.discoverKeywords({ limit: 100 }),
  getKeywords: (c) => c.getKeywords({ limit: 100 }),
  getCategoryUnreadCounts: (c) => c.getCategoryUnreadCounts('mb-inbox', [{ id: 'all', filter: null }, { id: 'promo', filter: { hasKeyword: '$promo' } }]),
  getEmail: (c) => c.getEmail('e1'),
  getEmailShared: (c) => c.getEmail('e1', SHARED),
  parseEmailBlob: (c) => c.parseEmailBlob('blob-x'),
  getSomeEmails: (c) => c.getSomeEmails(['e1'], SHARED),
  getEmailAttachments: (c) => c.getEmailAttachments(['e1']),
  getThread: (c) => c.getThread('t1'),
  getThreads: (c) => c.getThreads(['t1', 't2']),
  getThreadEmails: (c) => c.getThreadEmails('t1', undefined, { newest: 5 }),
  getEmailFields: (c) => c.getEmailFields(['e1'], ['subject']),
  queryEmailFields: (c) => c.queryEmailFields({ inMailbox: 'mb-inbox' }, ['subject'], undefined, 10),
  searchEmails: (c) => c.searchEmails('invoice', 'mb-inbox', undefined, 20),
  advancedSearchEmails: (c) => c.advancedSearchEmails({ from: 'ann' }, undefined, 20),
  searchSentRecipients: (c) => c.searchSentRecipients('ann', 'mb-sent'),
  // Email writes
  markAsRead: (c) => c.markAsRead('e1', false),
  batchMarkAsRead: (c) => c.batchMarkAsRead(['e1', 'e2']),
  toggleStar: (c) => c.toggleStar('e1', true),
  updateEmailKeywords: (c) => c.updateEmailKeywords('e1', { $seen: true, $flagged: false }),
  setKeyword: (c) => c.setKeyword('e1', '$label:red'),
  removeKeyword: (c) => c.removeKeyword('e1', '$label:red'),
  batchUpdateKeywords: (c) => c.batchUpdateKeywords(['e1', 'e2'], { 'keywords/$label:red': true }),
  migrateKeyword: (c) => c.migrateKeyword('$old', '$new'),
  deleteEmail: (c) => c.deleteEmail('e1'),
  moveToTrash: (c) => c.moveToTrash('e1', 'mb-trash', undefined, true),
  batchDeleteEmails: (c) => c.batchDeleteEmails(['e1', 'e2']),
  batchMoveEmails: (c) => c.batchMoveEmails(['e1'], 'mb-2', undefined, true),
  batchArchiveEmails: (c) => c.batchArchiveEmails([{ id: 'e1', receivedAt: '2025-03-04T00:00:00Z' }], 'mb-archive', 'month', []),
  moveEmail: (c) => c.moveEmail('e1', 'mb-2'),
  addEmailToMailbox: (c) => c.addEmailToMailbox('e1', 'mb-2'),
  removeEmailsFromMailbox: (c) => c.removeEmailsFromMailbox(['e1'], 'mb-2'),
  restoreEmails: (c) => c.restoreEmails([{ id: 'e1', mailboxIds: { 'mb-inbox': true }, seen: false }]),
  emptyMailbox: (c) => c.emptyMailbox('mb-trash'),
  moveMailboxContents: (c) => c.moveMailboxContents('mb-1', 'mb-2', undefined, true),
  markMailboxAsRead: (c) => c.markMailboxAsRead('mb-inbox'),
  markAllAsRead: (c) => c.markAllAsRead(['mb-trash']),
  markAsSpam: (c) => c.markAsSpam('e1', undefined, true, ['$label:red']),
  undoSpam: (c) => c.undoSpam('e1', 'mb-inbox', undefined, ['$junk']),
  // Identities and vacation
  getIdentities: (c) => c.getIdentities(),
  createIdentity: (c) => c.createIdentity('Me', 'me@example.test', null, null, 'sig', null),
  updateIdentity: (c) => c.updateIdentity('id-1', { name: 'New name' }),
  deleteIdentity: (c) => c.deleteIdentity('id-1'),
  getVacationResponse: (c) => c.getVacationResponse(),
  setVacationResponse: (c) => c.setVacationResponse({ isEnabled: true, subject: 'Away' }),
  // Drafts and sending
  createDraft: (c) => c.createDraft(['ann@example.test'], 'Hi', 'Body', [], [], 'q1', 'me@example.test'),
  sendEmail: (c) => c.sendEmail(['Ann <ann@example.test>'], 'Hi', 'Body', [], ['bob@example.test'], 'q1', 'me@example.test', undefined, 'Me', '<p>Body</p>'),
  resolveSendAccountId: (c) => c.resolveSendAccountId('me@example.test'),
  importEmail: (c) => c.importEmail('blob-1', { 'mb-inbox': true }, { $seen: true }),
  sendReadReceipt: (c) => c.sendReadReceipt({ to: 'ann@example.test', fromEmail: 'me@example.test', identityId: 'q1', originalMessageId: 'm1@example.test', originalSubject: 'Hello' }),
  sendImipReply: (c) => c.sendImipReply({ organizerEmail: 'ann@example.test', attendeeEmail: 'me@example.test', uid: 'uid-1', summary: 'Planning', dtStart: '20260102T100000Z', dtEnd: '20260102T110000Z', status: 'ACCEPTED', identityId: 'q1' }),
  sendImipInvitation: (c) => c.sendImipInvitation(event),
  sendImipCancellation: (c) => c.sendImipCancellation(event),
  submitEmail: (c) => c.submitEmail('e1', 'q1'),
  copyEmailAcrossAccounts: (c) => c.copyEmailAcrossAccounts('e1', PRIMARY, SHARED, 'mb-x'),
  importRawEmail: (c) => c.importRawEmail(new Blob(['raw']), { 'mb-inbox': true }, undefined, undefined, '2026-01-01T00:00:00Z'),
  importUploadedEmails: (c) => c.importUploadedEmails([{ blobId: 'b1', mailboxIds: { 'mb-inbox': true }, keywords: {} }]),
  sendRawEmail: (c) => c.sendRawEmail(new Blob(['raw'], { type: 'message/rfc822' }), 'q1', 'mb-sent', 'mb-drafts', undefined, ['ann@example.test']),
  submitRawEmail: (c) => c.submitRawEmail(new Blob(['raw'], { type: 'message/rfc822' }), 'q1', undefined, ['ann@example.test']),
  getScheduledEmails: (c) => c.getScheduledEmails(10),
  cancelEmailSubmission: (c) => c.cancelEmailSubmission('q1'),
  rescheduleEmailSubmission: (c) => c.rescheduleEmailSubmission('q1', 'e1', 'q1', '2026-06-02T12:00:00Z'),
  destroyEmailSubmissions: (c) => c.destroyEmailSubmissions(['s1', 's2']),
  pruneEmailSubmissions: (c) => c.pruneEmailSubmissions({ force: true }),
  restoreEmailToDraft: (c) => c.restoreEmailToDraft('e1', 'mb-drafts', 'mb-sent'),
  // Blobs
  getBlobsAsBase64: (c) => c.getBlobsAsBase64(['b1', 'b2']),
  copyBlobs: (c) => c.copyBlobs(SHARED, ['b1'], PRIMARY),
  fetchBlob: async (c) => { const blob = await c.fetchBlob('b1', 'a.txt', 'text/plain'); return { size: blob.size, type: blob.type }; },
  fetchBlobArrayBuffer: async (c) => (await c.fetchBlobArrayBuffer('b1', 'a.txt', 'text/plain')).byteLength,
  // Sieve
  getSieveScripts: (c) => c.getSieveScripts(),
  getSieveScriptContent: (c) => c.getSieveScriptContent('blob-1'),
  createSieveScript: (c) => c.createSieveScript('filters', 'keep;', true),
  updateSieveScript: (c) => c.updateSieveScript('s1', 'keep;', false),
  deleteSieveScript: (c) => c.deleteSieveScript('s1'),
  activateSieveScript: (c) => c.activateSieveScript('s1'),
  deactivateSieveScript: (c) => c.deactivateSieveScript(),
  validateSieveScript: (c) => c.validateSieveScript('keep;'),
  // Contacts
  getAddressBooks: (c) => c.getAddressBooks(),
  getAddressBooksThrowing: (c) => c.getAddressBooks({ throwOnError: true }),
  getAllAddressBooks: (c) => c.getAllAddressBooks(),
  createAddressBook: (c) => c.createAddressBook('Friends'),
  updateAddressBook: (c) => c.updateAddressBook('q1', { name: 'Renamed' }),
  setDefaultAddressBook: (c) => c.setDefaultAddressBook('q2'),
  deleteAddressBook: (c) => c.deleteAddressBook('q2', SHARED, { removeContents: true }),
  setAddressBookShare: (c) => c.setAddressBookShare('q1', 'p-ann', { mayRead: true } as never),
  getContacts: (c) => c.getContacts('q1'),
  getAllContacts: (c) => c.getAllContacts(),
  getContact: (c) => c.getContact('c1', SHARED),
  createContact: (c) => c.createContact({ name: { full: 'Bob' } } as never),
  updateContact: (c) => c.updateContact('c1', { name: { full: 'Bobby' } } as never),
  deleteContact: (c) => c.deleteContact('c1'),
  searchContacts: (c) => c.searchContacts('ann'),
  // Principals, sharing, metadata, notifications
  listPrincipals: (c) => c.listPrincipals(),
  getPrincipals: (c) => c.getPrincipals(),
  getPrincipalTypes: (c) => c.getPrincipalTypes(['p1']),
  getAccountOwners: (c) => c.getAccountOwners([SHARED]),
  findPrincipalByEmail: (c) => c.findPrincipalByEmail('ann@example.test'),
  getPrincipalAvailability: (c) => c.getPrincipalAvailability('p1', new Date('2026-01-02T00:00:00Z'), new Date('2026-01-03T00:00:00Z')),
  getPrincipalsAvailability: (c) => c.getPrincipalsAvailability(['p1', 'p2'], new Date('2026-01-02T00:00:00Z'), new Date('2026-01-03T00:00:00Z')),
  mayGetAvailability: (c) => c.mayGetAvailability(),
  getCalendarEventNotifications: (c) => c.getCalendarEventNotifications(),
  destroyCalendarEventNotifications: (c) => c.destroyCalendarEventNotifications(['n1']),
  getParticipantIdentities: (c) => c.getParticipantIdentities(),
  setDefaultParticipantIdentity: (c) => c.setDefaultParticipantIdentity('pi1'),
  getShareNotifications: (c) => c.getShareNotifications(),
  destroyShareNotifications: (c) => c.destroyShareNotifications(['n1']),
  getBulwarkMetadata: (c) => c.getBulwarkMetadata(),
  setBulwarkMetadata: (c) => c.setBulwarkMetadata(undefined, 'settings', { a: 1 }),
  patchBulwarkMetadata: (c) => c.patchBulwarkMetadata(undefined, 'settings', [{ path: ['a'], value: 2 }]),
  updateBulwarkMetadata: (c) => c.updateBulwarkMetadata(undefined, [{ key: 'settings', value: { b: 1 } }]),
  setCalendarShare: (c) => c.setCalendarShare('q1', 'p-ann', { mayReadItems: true } as never),
  getMailboxShareWith: (c) => c.getMailboxShareWith('mb-1'),
  setMailboxShare: (c) => c.setMailboxShare('mb-1', 'p-ann', { mayReadItems: true } as never),
  setMailboxShareWith: (c) => c.setMailboxShareWith('mb-1', { 'p-ann': { mayReadItems: true } as never }),
  queryTeamNotes: (c) => c.queryTeamNotes(SHARED, { inMailbox: 'mb-notes' }, { limit: 10, properties: ['id', 'subject'] }),
  getTeamNotes: (c) => c.getTeamNotes(SHARED, ['n1'], ['id', 'subject'], { text: true }),
  createTeamNote: (c) => c.createTeamNote(SHARED, { subject: 'Note', mailboxIds: { 'mb-notes': true } }),
  destroyTeamNote: (c) => c.destroyTeamNote(SHARED, 'n1'),
  createTeamNotesFolder: (c) => c.createTeamNotesFolder(SHARED, 'Notes', null),
  getShareTargets: (c) => c.getShareTargets({ calendars: true, contacts: true, files: true }),
  applyShareChanges: (c) => c.applyShareChanges([{ kind: 'calendar', accountId: PRIMARY, id: 'q1', principalId: 'p-ann', rights: { mayReadItems: true } } as never]),
  // Calendars and events
  getCalendars: (c) => c.getCalendars(),
  getAllCalendarsWithFailures: (c) => c.getAllCalendarsWithFailures(),
  createCalendar: (c) => c.createCalendar({ name: 'Work', color: '#f00' }),
  updateCalendar: (c) => c.updateCalendar('q1', { name: 'Renamed', isDefault: true } as never),
  setDefaultCalendar: (c) => c.setDefaultCalendar('q2'),
  deleteCalendar: (c) => c.deleteCalendar('q2'),
  getCalendarEvents: (c) => c.getCalendarEvents(['q1']),
  getCalendarEvent: (c) => c.getCalendarEvent('ev1'),
  createCalendarEvent: (c) => c.createCalendarEvent({ title: 'New', start: '2026-01-05T10:00:00', duration: 'PT1H', calendarIds: { q1: true } }, true),
  batchCreateCalendarEvents: (c) => c.batchCreateCalendarEvents([{ title: 'One', start: '2026-01-05T10:00:00', calendarIds: { q1: true } }]),
  updateCalendarEvent: (c) => c.updateCalendarEvent('ev1', { title: 'Moved' }, false),
  deleteCalendarEvent: (c) => c.deleteCalendarEvent('ev1', true),
  batchDeleteCalendarEvents: (c) => c.batchDeleteCalendarEvents(['ev1', 'ev2']),
  queryCalendarEvents: (c) => c.queryCalendarEvents({ after: '2026-01-01T00:00:00', before: '2026-02-01T00:00:00' }, undefined, 50),
  queryAllCalendarEvents: (c) => c.queryAllCalendarEvents({ after: '2026-01-01T00:00:00', before: '2026-02-01T00:00:00' }),
  parseCalendarEvents: (c) => c.parseCalendarEvents(PRIMARY, 'blob-ics'),
  getCalendarTasks: (c) => c.getCalendarTasks(['q1']),
  getCalendarTask: (c) => c.getCalendarTask('task1'),
  createCalendarTask: (c) => c.createCalendarTask({ title: 'Todo', due: '2026-01-05', calendarIds: { q1: true } }),
  updateCalendarTask: (c) => c.updateCalendarTask('task1', { title: 'Done', progress: 'completed' }),
  deleteCalendarTask: (c) => c.deleteCalendarTask('task1'),
  // Files
  probeFileNodeSupport: (c) => c.probeFileNodeSupport(),
  getFileNodes: (c) => c.getFileNodes(['f1']),
  listFileNodes: (c) => c.listFileNodes(null),
  listAllFileNodes: (c) => c.listAllFileNodes(),
  listAllFileNodesAcrossAccounts: (c) => c.listAllFileNodesAcrossAccounts(),
  createFileDirectory: (c) => c.createFileDirectory('Docs', null),
  createFileNode: (c) => c.createFileNode('a.txt', 'blob-1', 'text/plain', 5, null),
  updateFileNode: (c) => c.updateFileNode('f1', { name: 'b.txt' }),
  replaceFileNodeBlob: (c) => c.replaceFileNodeBlob('f1', 'blob-2'),
  updateFileNodes: (c) => c.updateFileNodes({ f1: { name: 'x' }, f2: { parentId: 'd1' } }),
  destroyFileNodes: (c) => c.destroyFileNodes(['f1', 'f2']),
  copyFileNode: (c) => c.copyFileNode('f1', 'copy.txt', null),
  setFileNodeShare: (c) => c.setFileNodeShare('f1', 'p-ann', { mayRead: true } as never),
  // Push subscriptions
  listPushSubscriptions: (c) => c.listPushSubscriptions(),
  createPushSubscription: (c) => c.createPushSubscription({ deviceClientId: 'dev', url: 'https://push.example.test/x', types: ['Email'] }),
  verifyPushSubscription: (c) => c.verifyPushSubscription('ps1', 'code'),
  updatePushSubscription: (c) => c.updatePushSubscription('ps1', { types: ['Email', 'Mailbox'] }),
  destroyPushSubscription: (c) => c.destroyPushSubscription('ps1'),
  // Archived items (Stalwart)
  queryArchivedItemIds: (c) => c.queryArchivedItemIds(undefined, { limit: 10 }),
  listArchivedEmails: (c) => c.listArchivedEmails(undefined, { days: 7 }),
  hasArchivedEmail: (c) => c.hasArchivedEmail(),
  restoreArchivedItems: (c) => c.restoreArchivedItems(['ar1']),
};

/** Synchronous getters, read off a connected client. */
const GETTERS: Record<string, Invoke> = {
  capabilities: (c) => [c.hasCapability('urn:ietf:params:jmap:sieve'), c.getAccountCapability('urn:ietf:params:jmap:calendars', SHARED), c.hasAccountCapability('urn:ietf:params:jmap:blob', SHARED)],
  accountIds: (c) => [c.getAccountId(), c.getContactsAccountId(), c.getCalendarsAccountId(), c.getSieveAccountId(), c.getFilesAccountId(), c.submissionAccountFor(SHARED)],
  limits: (c) => [c.getMaxSizeUpload(), c.getMaxSizeAttachmentsPerEmail(), c.getMaxCallsInRequest(), c.getMaxObjectsInGet(), c.getMaxObjectsInSet(), c.getMaxConcurrentRequests(), c.getMaxDelayedSend(), c.hasDelayedSend(), c.getMaxParticipantsPerEvent(), c.getMaxFileNodeDepth(), c.getFileNameRules()],
  supports: (c) => [c.supportsEmailSubmission(), c.supportsQuota(), c.supportsVacationResponse(), c.supportsContacts(), c.supportsCalendars(), c.supportsSieve(), c.supportsPrincipals(), c.supportsFiles(), c.supportsAvailability(), c.supportsShareNotifications(), c.supportsMailboxSharing(), c.supportsBulwarkMetadata(), c.supportsContactBlobMedia(), c.supportsCalendarBlobLinks(), c.supportsSubmissionExtension('DSN'), c.hasCapability('urn:ietf:params:jmap:emailpush'), c.advertisesArchivedItems(), c.advertisesBulwarkMetadata(), c.advertisesPrivateBulwarkMetadata(), c.sharesSeenWithKeywords(), c.keepsServerTextOrder(), c.accountSupports(SHARED, 'urn:ietf:params:jmap:contacts')],
  accounts: (c) => [c.getAccountInfo(SHARED), c.getSharedAccounts(), c.getSieveAccounts(), c.getSieveCapabilities(), c.getEmailQuerySortOptions(), c.getSessionUsername(), c.getUsername()],
  urls: (c) => [c.getBlobDownloadUrl('b1', 'a b.txt', 'text/plain'), c.getBlobDownloadUrl('b1', undefined, undefined, SHARED), c.getEventSourceUrl()],
};

let server: FakeServer;
let client: JMAPClient;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-01T12:00:00Z') });
  // The client sends the user's time zone with calendar calls. Pinned, so the
  // requests read the same on a machine in any zone.
  useSettingsStore.setState({ timeZone: 'Europe/Berlin' });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

async function connect(successCase?: string) {
  server = installFakeServer({
    futureRelease: successCase === 'rescheduleEmailSubmission',
    fileId: successCase === 'copyFileNode' ? 'f1' : undefined,
    inboxMetadata: ['setBulwarkMetadata', 'patchBulwarkMetadata', 'updateBulwarkMetadata'].includes(successCase ?? ''),
  });
  client = new JMAPClient(SERVER, 'me@example.test', 'secret');
  await client.connect();
  server.requests.length = 0;
}

afterEach(() => {
  client.disconnect();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function outcome(invoke: Invoke): Promise<unknown> {
  try {
    return { value: await invoke(client) };
  } catch (error) {
    const e = error as Error & { jmapType?: string; jmapFailedIds?: string[] };
    return { error: { name: e.name, message: e.message, jmapType: e.jmapType, jmapFailedIds: e.jmapFailedIds } };
  }
}

it('rejects a Blob/copy answer missing the requested blob', async () => {
  await connect();
  vi.spyOn(clientHostOf(client).transport, 'request').mockResolvedValueOnce({
    methodResponses: [['Blob/copy', { copied: { other: 'copy-other' } }, 'bc0']],
  });
  await expect(client.copyBlobs(SHARED, ['b1'], PRIMARY)).rejects.toThrow('Blob/copy did not copy the blob');
});

describe.each(SERVER_MODES)('JMAPClient requests, server mode %s', (mode) => {
  it.each(Object.keys(CASES))('%s', async (name) => {
    await connect(mode === 'ok' ? name : undefined);
    server.mode = mode;
    if (mode === 'throw') {
      // A read that fails on the connection is sent once more after a second; no need to wait for it.
      const realSetTimeout = globalThis.setTimeout;
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => realSetTimeout(fn, ms === 1000 ? 0 : ms)) as typeof setTimeout);
    }
    const result = await outcome(CASES[name]);
    if (mode === 'ok') {
      expect(result).not.toHaveProperty('error');
      if (name === 'createSieveScript') expect(result).toMatchObject({ value: { name: 'filters', isActive: true } });
      if (name === 'rescheduleEmailSubmission') expect(result).toMatchObject({ value: { emailSubmissionId: 'new-replacement', sendAt: '2026-06-02T12:00:00.000Z' } });
      if (name === 'copyBlobs') expect(result).toEqual({ value: { b1: 'copy-b1' } });
    }
    expect(stable({ requests: server.requests, result })).toMatchSnapshot();
  });
});

describe('JMAPClient session getters', () => {
  it.each(Object.keys(GETTERS))('%s', async (name) => {
    await connect();
    expect(stable(await outcome(GETTERS[name]))).toMatchSnapshot();
    expect(server.requests).toEqual([]);
  });
});
