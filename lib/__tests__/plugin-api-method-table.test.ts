import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';
import { ALL_PERMISSIONS } from '../plugin-types';

const rateKinds = new Map<string, string[]>();

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/lib/plugin-sandbox/host-api-input', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../plugin-sandbox/host-api-input')>();
  const withinRate = (kind: string, pluginId: string) => {
    rateKinds.set(pluginId, [...(rateKinds.get(pluginId) ?? []), kind]);
    return pluginId.startsWith('setup');
  };
  return {
    ...actual,
    withinRate,
    assertWithinRate: (method: string, kind: string, pluginId: string, max: number, what: string) => {
      if (!withinRate(kind, pluginId)) throw new Error(`${method}: at most ${max} ${what}`);
    },
  };
});

import { dispatchApiCall, PERM_PER_METHOD } from '../plugin-sandbox/host-api';
import { registerComposer } from '../plugin-sandbox/composer-registry';
import { setPluginChecker } from '../plugin-sandbox/checkers';
import { onOpenTask } from '../plugin-sandbox/open-task';
import { onOpenEmail } from '../plugin-sandbox/open-email';
import { onPageNavigation } from '../plugin-sandbox/page-navigation';
import { registerCheckTarget } from '../plugin-sandbox/checkers';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useIdentityStore } from '@/stores/identity-store';

/**
 * Every plugin API method, as the host enforces it: the permission it needs,
 * whether only the privileged tier may call it, and the rate limit it counts
 * against (the kind passed to withinRate, or null). Checked by calling each
 * method through dispatchApiCall, so a refactor of the method tables or the
 * handlers that changes any of it fails here.
 */
const METHODS: Record<string, [permission: string | null, privilegedOnly: boolean, rate: string | null]> = {
  'accountData.get': ['email:read', false, 'account-data-read'],
  'accountData.set': ['email:write', false, 'account-data'],
  'addressbook.create': ['contacts:write', false, 'contact-write'],
  'addressbook.list': ['contacts:read', false, null],
  'admin.deleteConfig': ['admin:config', false, null],
  'admin.getAllConfig': ['admin:config', false, null],
  'admin.getConfig': ['admin:config', false, null],
  'admin.hasSession': ['admin:config', false, 'admin-session'],
  'admin.openConfigPage': ['admin:config', false, 'admin-page'],
  'admin.setConfig': ['admin:config', false, null],
  'app.describeSettings': ['settings:read', false, null],
  'app.getInfo': [null, false, null],
  'app.getSettings': ['settings:read', false, null],
  'app.searchSettings': [null, false, null],
  'app.setSettings': ['settings:change', false, 'settings-write'],
  'app.undoSettings': ['settings:change', false, null],
  'calendar.createEvent': ['calendar:write', false, 'calendar-write'],
  'calendar.deleteEvent': ['calendar:write', false, 'calendar-write'],
  'calendar.getEvent': ['calendar:read', false, null],
  'calendar.getEvents': ['calendar:read', false, null],
  'calendar.listCalendars': ['calendar:read', false, null],
  'calendar.respond': ['calendar:respond', false, 'invitation-answer'],
  'calendar.undoDelete': ['calendar:write', false, 'calendar-write'],
  'calendar.updateEvent': ['calendar:write', false, 'calendar-write'],
  'compose.open': ['compose:open', false, 'compose'],
  'compose.reply': ['compose:open', false, 'compose'],
  'composer.addFileLinks': ['compose:write', false, 'composer-edit'],
  'composer.attach': ['email:blob-write', false, 'composer-edit'],
  'composer.getBody': ['compose:read', false, null],
  'composer.getCheckText': [null, false, 'composer-check'],
  'composer.getSelection': ['compose:read', false, null],
  'composer.getSnapshot': ['compose:read', false, null],
  'composer.readAttachment': ['email:blob-read', false, null],
  'composer.recheck': [null, false, 'composer-check'],
  'composer.registerChecker': [null, false, 'composer-check'],
  'composer.replaceBody': ['compose:write', false, 'composer-edit'],
  'composer.replaceSelection': ['compose:write', false, 'composer-edit'],
  'composer.setAnnotations': [null, false, 'composer-check'],
  'composer.setSubject': ['compose:write', false, 'composer-edit'],
  'composer.unregisterChecker': [null, false, null],
  'composer.updateChecker': [null, false, 'composer-check'],
  'contact.create': ['contacts:write', false, 'contact-write'],
  'contact.delete': ['contacts:write', false, 'contact-write'],
  'contact.get': ['contacts:read', false, null],
  'contact.list': ['contacts:read', false, null],
  'contact.search': ['contacts:read', false, null],
  'contact.update': ['contacts:write', false, 'contact-write'],
  'crypto.createPublicKey': ['crypto:full', true, null],
  'crypto.createWebAuthn': ['crypto:full', true, null],
  'crypto.getEncryptionAtRest': ['crypto:full', true, null],
  'crypto.getPublicKeyFromWKD': ['crypto:full', true, null],
  'crypto.getPublicKeys': ['crypto:full', true, null],
  'crypto.getWebAuthn': ['crypto:full', true, null],
  'crypto.removePublicKey': ['crypto:full', true, null],
  'crypto.setEncryptionAtRest': ['crypto:full', true, null],
  'drafts.create': ['email:write', false, 'drafts'],
  'email.archive': ['email:write', false, 'email.move'],
  'email.batch': ['email:write', false, 'email.move'],
  'email.forward': ['email:forward', false, 'email.forward'],
  'email.get': ['email:read', false, null],
  'email.getAttachment': ['email:blob-read', false, null],
  'email.getAttachmentImage': ['email:blob-read', false, 'email.getAttachmentImage'],
  'email.getAttachmentText': ['email:blob-read', false, 'email.getAttachmentText'],
  'email.getListView': ['email:read', false, 'email.getListView'],
  'email.getHeaders': ['email:read', false, null],
  'email.getRaw': ['email:blob-read', false, null],
  'email.getThread': ['email:read', false, 'email.getThread'],
  'email.getThreadCount': ['email:read', false, 'email.getThreadCount'],
  'email.list': ['email:read', false, null],
  'email.move': ['email:write', false, 'email.move'],
  'email.query': ['email:read', false, 'email.query'],
  'email.removeKeyword': ['email:write', false, 'keyword-write'],
  'email.search': ['email:read', false, null],
  'email.setKeyword': ['email:write', false, 'keyword-write'],
  'email.undoBatch': ['email:write', false, null],
  'email.updateKeywords': ['email:write', false, 'keyword-write'],
  'files.attach': ['files:read', false, 'files.attach'],
  'files.create': ['files:write', false, 'files-write'],
  'files.createFolder': ['files:write', false, 'files-write'],
  'files.find': ['files:read', false, null],
  'files.getImage': ['files:read', false, 'files.getImage'],
  'files.getText': ['files:read', false, 'files.getText'],
  'files.list': ['files:read', false, null],
  'files.move': ['files:write', false, 'files-write'],
  'files.rename': ['files:write', false, 'files-write'],
  'files.saveAttachments': ['files:write', false, 'files-write'],
  'filters.create': ['filters:write', false, 'filter-create'],
  'filters.list': ['filters:read', false, null],
  'filters.undo': ['filters:write', false, null],
  'http.closeEventStream': ['http:fetch', false, null],
  'http.fetch': ['http:fetch', false, null],
  'http.openEventStream': ['http:fetch', false, null],
  'http.post': ['http:post', false, null],
  'identities.refresh': ['identity:read', false, 'identities-refresh'],
  'identities.update': ['identity:write', false, 'identity-write'],
  'jmap.fetchBlob': ['email:blob-read', true, null],
  'jmap.getKeywords': ['email:read', false, null],
  'jmap.importRaw': ['email:raw-send', true, null],
  'jmap.removeKeyword': ['email:write', false, 'keyword-write'],
  'jmap.sendRaw': ['email:raw-send', true, null],
  'jmap.setKeyword': ['email:write', false, 'keyword-write'],
  'jmap.setKeywords': ['email:write', false, 'keyword-write'],
  'jmap.submitRaw': ['email:raw-send', true, null],
  'jmap.uploadBlob': ['email:blob-write', false, 'upload'],
  'keystore.agree': ['keystore', true, null],
  'keystore.decrypt': ['keystore', true, null],
  'keystore.list': ['keystore', true, null],
  'keystore.sign': ['keystore', true, null],
  'keywords.add': ['settings:write', false, 'tag-settings'],
  'keywords.discover': ['email:read', false, null],
  'keywords.getCounts': ['email:read', false, null],
  'keywords.list': ['settings:read', false, null],
  'keywords.refreshCounts': ['email:read', false, null],
  'keywords.remove': ['settings:write', false, 'tag-settings'],
  'keywords.reorder': ['settings:write', false, 'tag-settings'],
  'keywords.update': ['settings:write', false, 'tag-settings'],
  'mailboxes.list': ['email:read', false, null],
  'notifications.show': ['ui:notifications', false, 'notifications'],
  'oauth.createState': ['http:fetch', false, null],
  'oauth.getRedirectUri': ['http:fetch', false, null],
  'plugin.getConfig': [null, false, null],
  'plugin.watchConfig': [null, false, null],
  'proxy.accounts': ['http:proxy', false, null],
  'proxy.cancel': ['http:proxy', false, null],
  'proxy.connect': ['http:proxy', false, null],
  'proxy.disconnect': ['http:proxy', false, null],
  'proxy.fetch': ['http:proxy', false, null],
  'search.clear': ['email:read', false, null],
  'search.run': ['email:read', false, null],
  'search.showMessages': ['email:read', false, null],
  'sieve.getActiveScript': ['filters:read', false, null],
  'sieve.isSupported': ['filters:read', false, null],
  'sieve.regenerate': ['filters:write', false, 'sieve'],
  'sieve.validateScript': ['filters:write', false, 'sieve'],
  'storage.get': [null, false, null],
  'storage.keys': [null, false, null],
  'storage.remove': [null, false, null],
  'storage.set': [null, false, null],
  'tabs.categorize': ['email:write', false, 'keyword-write'],
  'tabs.clear': ['ui:message-list-tabs', false, null],
  'tabs.getState': ['ui:message-list-tabs', false, null],
  'tabs.refreshCounts': ['ui:message-list-tabs', false, 'tabs-counts'],
  'tabs.set': ['ui:message-list-tabs', false, 'tabs-set'],
  'tasks.acknowledgeAlert': ['tasks:write', false, 'task-write'],
  'tasks.create': ['tasks:write', false, 'task-write'],
  'tasks.delete': ['tasks:write', false, 'task-write'],
  'tasks.get': ['tasks:read', false, null],
  'tasks.list': ['tasks:read', false, null],
  'tasks.setComplete': ['tasks:write', false, 'task-write'],
  'tasks.undoDelete': ['tasks:write', false, 'task-write'],
  'tasks.update': ['tasks:write', false, 'task-write'],
  'templates.create': ['templates:write', false, 'template-write'],
  'templates.delete': ['templates:write', false, 'template-write'],
  'templates.get': ['templates:read', false, null],
  'templates.list': ['templates:read', false, null],
  'templates.update': ['templates:write', false, 'template-write'],
  'translate.detect': ['translate', false, null],
  'translate.languages': ['translate', false, null],
  'translate.text': ['translate', false, 'translate'],
  'toast.dismiss': [null, false, null],
  'toast.error': [null, false, null],
  'toast.info': [null, false, null],
  'toast.progress': [null, false, null],
  'toast.success': [null, false, null],
  'toast.warning': [null, false, null],
  'ui.alert': [null, false, null],
  'ui.closeNotice': ['ui:notices', false, null],
  'ui.closePage': ['ui:app-page', false, null],
  'ui.confirm': [null, false, null],
  'ui.downloadFile': ['ui:download-file', false, null],
  'ui.openCalendar': [null, false, 'open-calendar'],
  'ui.openDialog': [null, false, null],
  'ui.openEmail': ['email:read', false, 'open-email-in-place'],
  'ui.openEvent': ['calendar:read', false, 'open-event'],
  'ui.copyText': [null, false, 'copy-text'],
  'ui.openExternalUrl': [null, false, null],
  'ui.openFile': [null, false, 'ui.openFile'],
  'ui.openPage': ['ui:app-page', false, null],
  'ui.openTask': [null, false, 'open-task'],
  'ui.print': [null, false, 'ui.print'],
  'ui.prompt': [null, false, null],
  'ui.refreshRowBadges': [null, false, null],
  'ui.registerPrintTheme': [null, false, null],
  'ui.rerenderEmail': [null, false, null],
  'ui.rerenderFetchedEmails': [null, false, null],
  'ui.setActions': [null, false, null],
  'ui.setActionState': [null, false, null],
  'ui.setDayLabels': ['ui:calendar-action', false, null],
  'ui.setKeywordBadges': ['ui:message-list', false, null],
  'ui.setListFilters': ['ui:message-list', false, null],
  'ui.setPageBadge': ['ui:app-page', false, null],
  'ui.setPages': ['ui:app-page', false, null],
  'ui.setOfferedSlots': [null, false, null],
  'ui.setPanel': [null, false, null],
  'ui.setReaderNotices': ['ui:email-banner', false, null],
  'ui.setSectionTitle': ['ui:sidebar-widget', false, null],
  'ui.setSidebarSection': ['ui:sidebar-widget', false, null],
  'ui.setSidePanel': ['ui:sidebar-widget', false, null],
  'ui.showNotice': ['ui:notices', false, null],
  'ui.unregisterPrintTheme': [null, false, null],
  'upfiles.get': ['email:blob-read', false, null],
  'upfiles.progress': ['email:blob-write', false, null],
  'upfiles.save': ['email:blob-write', true, null],
  'user.findPeople': ['directory:read', false, 'directory'],
  'user.getAccounts': ['account:read', false, null],
  'user.getIdentities': ['identity:read', false, null],
  'user.getMailAccounts': ['account:read', false, null],
  'user.getSelf': ['account:read', false, null],
  'user.getTimeZone': [null, false, null],
  'user.logout': ['auth:emit', false, null],
  'user.returnToOwnAccount': ['auth:impersonation-return', false, null],
  'vacation.get': ['vacation:read', false, null],
  'vacation.set': ['vacation:write', false, 'vacation-write'],
};

function plugin(id: string, permissions: string[]): InstalledPlugin {
  return {
    id, name: 'Pin', version: '1.0.0', author: 'test', description: '', type: 'hook',
    permissions: permissions as InstalledPlugin['permissions'],
    grantedPermissions: permissions as InstalledPlugin['permissions'],
    entrypoint: 'index.js', enabled: true, status: 'running', settings: {},
  };
}

async function outcome(p: Promise<unknown>): Promise<string> {
  const timeout = new Promise<string>((resolve) => setTimeout(() => resolve('(pending)'), 150));
  return Promise.race([p.then(() => '(ok)', (err: Error) => String(err?.message ?? err)), timeout]);
}

const PDF = new TextEncoder().encode('%PDF-1.4\n%%EOF\n');
const CHECKER = { id: 'k1', label: 'Check', mode: 'on-demand', kinds: ['spelling'] };

/** Arguments that get each rate-limited method past its input checks. */
const ARGS: Record<string, unknown[]> = {
  'user.findPeople': [{ text: 'abc' }],
  'translate.text': [{ text: 'Hallo', to: 'en' }],
  'translate.detect': [{ text: 'Hallo' }],
  'accountData.set': [undefined, 1],
  'compose.open': [{}],
  'compose.reply': ['e1', {}],
  'drafts.create': [{}],
  'email.forward': ['e1', { to: ['a@example.com'] }],
  'notifications.show': [{ title: 'Hi' }],
  'ui.print': [{ html: '<p>x</p>' }],
  'ui.openFile': [{ content: PDF, filename: 'a.pdf', contentType: 'application/pdf' }],
  'email.move': [['e1'], 'm-inbox'],
  'email.archive': [['e1']],
  'ui.openCalendar': [{ view: 'month' }],
  'ui.openEmail': [{ id: 'e1' }],
  'ui.openEvent': ['ev1'],
  'ui.copyText': ['hello'],
  'ui.openTask': ['t1'],
  'tasks.delete': ['t1'],
  'composer.getBody': ['c1'],
  'composer.getSnapshot': ['c1'],
  'composer.getSelection': ['c1'],
  'composer.readAttachment': ['c1', 'b1'],
  'composer.replaceSelection': ['c1', { text: 'x' }],
  'composer.replaceBody': ['c1', { text: 'x' }],
  'composer.setSubject': ['c1', 'x'],
  'composer.addFileLinks': ['c1', [{ name: 'a.txt', url: 'https://cloud.example/a' }]],
  'composer.attach': ['c1', { blobId: 'b1', name: 'a.txt', type: 'text/plain', size: 1 }],
  'composer.registerChecker': [CHECKER],
  'composer.updateChecker': ['k1', { label: 'Other' }],
  'composer.recheck': ['k1'],
  'composer.unregisterChecker': ['k1'],
  'composer.getCheckText': ['c1', 'k1'],
  'composer.setAnnotations': ['c1', 'k1', 'r1', []],
  'email.getAttachmentText': ['e1', 'b1'],
  'email.getAttachmentImage': ['e1', 'b1'],
  'email.getThread': ['e1'],
  'email.getThreadCount': ['e1'],
  'email.batch': [{ action: 'archive', emailIds: ['e1'] }],
  'files.getText': ['f1'],
  'files.getImage': ['f1'],
  'files.attach': [['f1'], { newDraft: {} }],
  'files.saveAttachments': ['e1', ['b1']],
  'files.create': [{ name: 'a.txt', content: 'x', type: 'text/plain' }],
  'files.createFolder': [{ name: 'x' }],
  'files.move': ['f1', null],
  'files.rename': ['f1', 'b.txt'],
};

function fakeClient(): unknown {
  return new Proxy({}, {
    get(_t, name) {
      if (name === 'then') return undefined;
      const key = String(name);
      if (key === 'getAccountId') return () => 'acc';
      if (/^(supports|has|is)/.test(key)) return () => true;
      return async () => ({});
    },
  });
}

function signIn(): void {
  const client = fakeClient();
  useAuthStore.setState({ client: client as never, activeAccountId: 'login1', getAllConnectedClients: () => new Map([['login1', client]]) } as never);
  useIdentityStore.setState({ identities: [{ id: 'i1', email: 'me@example.com', name: 'Me' }] as never, preferredPrimaryId: 'i1' } as never);
  useEmailStore.setState({
    mailboxes: [
      { id: 'm-inbox', name: 'Inbox', role: 'inbox', isShared: false, myRights: { mayAddItems: true } },
      { id: 'm-archive', name: 'Archive', role: 'archive', isShared: false, myRights: { mayAddItems: true } },
    ] as never,
  } as never);
}

beforeAll(() => {
  vi.stubGlobal('open', vi.fn());
  signIn();
  const handle = new Proxy({}, { get: (_t, name) => (name === 'then' ? undefined : () => ({ html: '', text: '', revision: 'r1', attachments: [] })) });
  registerComposer(handle as never, 'c1');
  onOpenTask(() => true);
  onOpenEmail(async () => 'opened');
  onPageNavigation(() => {});
  registerCheckTarget('c1', { getCheckText: () => ({ text: 'x' }), setAnnotations: () => 0 });
});

/** A checker of the calling plugin, for the methods that need one. */
const CHECKER_METHODS = new Set(['composer.updateChecker', 'composer.recheck', 'composer.unregisterChecker', 'composer.getCheckText', 'composer.setAnnotations']);

let nextId = 0;

/** Calls `method` as a fresh plugin; resolves to the outcome and the rate-limit kinds it counted against. */
async function call(method: string, permissions: readonly string[], privileged: boolean, args: unknown[] = []): Promise<{ outcome: string; kinds: string[] }> {
  const id = `pin${nextId++}`;
  signIn();
  if (CHECKER_METHODS.has(method)) {
    setPluginChecker(id, 'Pin', { ...CHECKER, kinds: ['spelling'], debounceMs: 800, languages: [], warnBeforeSend: false } as never);
  }
  const result = await outcome(dispatchApiCall(plugin(id, [...permissions]), method, args, { privileged }));
  return { outcome: result, kinds: rateKinds.get(id) ?? [] };
}

describe('plugin API method table', () => {
  it('has exactly the pinned methods', () => {
    expect(Object.keys(PERM_PER_METHOD).sort()).toEqual(Object.keys(METHODS).sort());
  });

  it('guards each method with its pinned permission', async () => {
    const wrong: string[] = [];
    for (const [method, [permission]] of Object.entries(METHODS)) {
      if (PERM_PER_METHOD[method] !== permission) wrong.push(`${method}: table says ${PERM_PER_METHOD[method]}`);
      if (permission === null) continue;
      const { outcome: without } = await call(method, [], true);
      if (!without.includes(`lacks permission "${permission}"`)) wrong.push(`${method}: without ${permission}: ${without}`);
    }
    expect(wrong).toEqual([]);
  }, 120_000);

  it('keeps the privileged-only methods away from the untrusted tier', async () => {
    const wrong: string[] = [];
    for (const [method, [, privilegedOnly]] of Object.entries(METHODS)) {
      const { outcome: untrusted } = await call(method, ALL_PERMISSIONS, false);
      if (/requires the privileged plugin tier/.test(untrusted) !== privilegedOnly) wrong.push(`${method}: ${untrusted}`);
    }
    expect(wrong).toEqual([]);
  }, 120_000);

  it('counts each method against its pinned rate limit', async () => {
    const wrong: string[] = [];
    for (const [method, [, , rate]] of Object.entries(METHODS)) {
      const { kinds, outcome: result } = await call(method, ALL_PERMISSIONS, true, ARGS[method]);
      const expected = rate === null ? [] : [rate];
      if (JSON.stringify(kinds) !== JSON.stringify(expected)) wrong.push(`${method}: counted ${kinds.join(',') || 'nothing'} (${result})`);
    }
    expect(wrong).toEqual([]);
  }, 120_000);

  it('refuses a method that is not in the table', async () => {
    const { outcome: result } = await call('nothing.here', ALL_PERMISSIONS, true);
    expect(result).toBe('Unknown API method "nothing.here"');
  });
});
