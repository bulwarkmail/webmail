import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ORGANISATION_POLICY,
  isLabelExtraHeaderName,
  MIN_FEED_REFRESH_MINUTES,
  mergeOrganisation,
  normalizeDomainList,
  MAX_DOMAINS,
  parseDomainList,
  sanitizeOrganisationPartial,
  sanitizeOrganisationPolicy,
} from '@/lib/admin/organisation-policy';
import { resolvePolicy } from '@/lib/admin/policy-scopes';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { applyLitePolicy } from '@/lib/lite-config';
import { localeText } from '@/lib/org-announcement';
import { teamMailboxesOn } from '@/lib/team-mailboxes/policy';

describe('sanitizeOrganisationPolicy', () => {
  it('gives the defaults for nothing or nonsense', () => {
    expect(sanitizeOrganisationPolicy(undefined)).toEqual(DEFAULT_ORGANISATION_POLICY);
    expect(sanitizeOrganisationPolicy('x')).toEqual(DEFAULT_ORGANISATION_POLICY);
    expect(sanitizeOrganisationPolicy({ session: 'x', signature: [] })).toEqual(DEFAULT_ORGANISATION_POLICY);
  });

  it('keeps valid values, clamps numbers and drops wrong types and unknown keys', () => {
    const org = sanitizeOrganisationPolicy({
      externalMail: { senderLabel: true, recipientWarning: 'yes', domains: 'Example.org, @partner.io *.eu.example.org bad_domain' },
      signature: { html: '<p>{name}</p>', fields: ['phone', 'shoe size', 'title'] },
      session: { idleMinutes: 15.4, maxHours: -1, warnSeconds: 99999 },
      templates: { library: [{ id: 'a', name: 'A', body: 'x' }, { id: 'a', name: 'Dup' }, { name: 'No id' }] },
      madeUp: { x: 1 },
    });
    expect(org.externalMail).toEqual({ senderLabel: true, recipientWarning: false, domains: ['example.org', 'partner.io', 'eu.example.org'], trustContacts: true });
    expect(org.signature).toEqual({ html: '<p>{name}</p>', text: '', fields: ['title', 'phone'] });
    expect(org.session).toEqual({ idleMinutes: 15, maxHours: 0, warnSeconds: 600 });
    expect(org.templates.library).toEqual([{ id: 'a', name: 'A', subject: '', body: 'x', isHTML: false, category: '' }]);
    expect(org).not.toHaveProperty('madeUp');
  });

  it('normalises domain lists from text or arrays', () => {
    expect(normalizeDomainList(['A.org', 'a.org', 'x'])).toEqual(['a.org']);
    expect(normalizeDomainList(42)).toBeUndefined();
  });

  it('takes IDN domains in ASCII form and names what it left out', () => {
    expect(parseDomainList('Bücher.de, xn--bcher-kva.de, @partner.example, *.sub.example\nnot a domain, x')).toEqual({
      domains: ['xn--bcher-kva.de', 'partner.example', 'sub.example'],
      rejected: ['not', 'a', 'domain', 'x'],
      overLimit: [],
    });
    expect(parseDomainList(['bad_domain.example', 'ok.example'])).toEqual({ domains: ['ok.example'], rejected: ['bad_domain.example'], overLimit: [] });
    const many = Array.from({ length: MAX_DOMAINS + 1 }, (_, i) => `d${i}.example`);
    expect(parseDomainList([...many, 'd0.example'])).toEqual({ domains: many.slice(0, MAX_DOMAINS), rejected: [], overLimit: [many[MAX_DOMAINS]] });
  });
});

describe('applyLitePolicy', () => {
  it('keeps scopes and organisation settings, but no scope switches on what Lite lacks', () => {
    const policy = applyLitePolicy({
      organisation: { session: { idleMinutes: 10 } },
      scopes: [{ id: 'x', label: 'X', match: { domains: ['example.org'] }, policy: { features: { sidebarAppsEnabled: true, calendarEnabled: false } } }],
    });
    expect(policy.organisation?.session.idleMinutes).toBe(10);
    expect(policy.scopes?.[0].policy.features).toEqual({ calendarEnabled: false, ...{
      pluginsEnabled: false, pluginsUploadEnabled: false, sidebarAppsEnabled: false,
      accountArchiveEnabled: false, accountArchivePasswordsEnabled: false,
      remoteContentProxyEnabled: false,
    } });
  });
});

// The enterprise-pack sections of policy.json: everything off by default,
// hand-written input sanitised, and the merge rules across scopes.

const label = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: id.toUpperCase(), ...extra });

describe('enterprise sections: defaults and sanitising', () => {
  it('keeps everything off when nothing is set', () => {
    const org = sanitizeOrganisationPolicy({});
    expect(org.phishingReport).toEqual({ address: '', format: 'forward' });
    expect(org.labels).toEqual({ list: [], defaultId: '', required: false, extraHeader: '' });
    expect(org.announcement.text).toEqual({});
    // The caps are numbers, and 0 is no cap. Spelled out, so a new key has to say its default.
    expect(org.devices).toEqual({
      noDownloads: false, noExport: false, noPrint: false, noInstallPrompt: false, noNotificationPrompt: false,
      pushWithoutContent: false, watermark: false, noOffline: false,
      offlineMaxDays: 0, noOfflineAttachments: false, offlineMaxAttachmentMb: 0, offlineMaxTotalMb: 0,
      wipeOnForcedSignOut: false,
    });
    expect(org.calendars).toEqual({ feeds: [], freeBusyGroup: '' });
    expect(org.retention).toEqual({ trashDays: 0, junkDays: 0 });
  });

  it('takes a valid phishing address and format, and refuses anything else', () => {
    expect(sanitizeOrganisationPolicy({ phishingReport: { address: ' SOC@Example.org ', format: 'arf' } }).phishingReport)
      .toEqual({ address: 'soc@example.org', format: 'arf' });
    expect(sanitizeOrganisationPolicy({ phishingReport: { address: 'not an address', format: 'pdf' } }).phishingReport)
      .toEqual(DEFAULT_ORGANISATION_POLICY.phishingReport);
  });

  it('cleans labels: no line breaks or quotes in header values, a fallback colour, unique ids', () => {
    const { labels } = sanitizeOrganisationPolicy({ labels: {
      list: [
        label('conf', { marking: 'CONFIDENTIAL"\r\nBcc: x@evil.test', color: 'red', sensitivity: 'Company-Confidential', subjectPrefix: '[Conf]\n' }),
        label('conf'),
        { id: 'bad id!', name: 'x' },
        { id: 'noname' },
      ],
      defaultId: 'conf',
      required: true,
      extraHeader: 'X-Classification',
    } });
    expect(labels.list).toHaveLength(1);
    expect(labels.list[0].marking).toBe('CONFIDENTIAL Bcc: x@evil.test');
    expect(labels.list[0].marking).not.toMatch(/[\r\n"]/);
    expect(labels.list[0].subjectPrefix).toBe('[Conf]');
    expect(labels.list[0].color).toBe('#6b7280');
    expect(labels).toMatchObject({ defaultId: 'conf', required: true, extraHeader: 'X-Classification' });
  });

  it('refuses an extra header that would replace a real one', () => {
    for (const name of ['Subject', 'bcc', 'SIO-Label', 'Content-Type', 'X Bad']) {
      expect(sanitizeOrganisationPolicy({ labels: { extraHeader: name } }).labels.extraHeader).toBe('');
    }
  });

  it('takes any RFC 5322 header name, msip_labels too, but not one the server refuses', () => {
    expect(sanitizeOrganisationPolicy({ labels: { extraHeader: 'msip_labels' } }).labels.extraHeader).toBe('msip_labels');
    expect(isLabelExtraHeaderName('msip_labels')).toBe(true);
    for (const name of ['Content-Classification', 'List-Id', 'Resent-From', 'ARC-Seal', 'Auto-Submitted', 'X:Bad', 'X Bad']) {
      expect(isLabelExtraHeaderName(name)).toBe(false);
      expect(sanitizeOrganisationPolicy({ labels: { extraHeader: name } }).labels.extraHeader).toBe('');
    }
  });

  it('refuses the header Bulwark keeps the label of a draft in', () => {
    expect(sanitizeOrganisationPolicy({ labels: { extraHeader: 'X-Bulwark-Label' } }).labels.extraHeader).toBe('');
    expect(isLabelExtraHeaderName('X-Bulwark-Label')).toBe(false);
    expect(isLabelExtraHeaderName('X-Classification')).toBe(true);
  });

  it('keeps announcement text per locale and normalises times', () => {
    const { announcement } = sanitizeOrganisationPolicy({ announcement: {
      id: 'maint-1', severity: 'warning', text: { en: 'Maintenance tonight', 'pt-BR': 'Manutenção', 'x y': 'no', de: '  ' },
      fallbackLocale: 'en', startsAt: '2026-11-01T20:00:00+01:00', endsAt: 'tomorrow', dismissible: false,
    } });
    expect(announcement.text).toEqual({ en: 'Maintenance tonight', 'pt-BR': 'Manutenção' });
    expect(announcement.startsAt).toBe('2026-11-01T19:00:00.000Z');
    expect(announcement.endsAt).toBe('');
    expect(announcement).toMatchObject({ id: 'maint-1', severity: 'warning', dismissible: false });
  });

  it('takes http and https feeds (webcal as https), and a refresh of at least an hour', () => {
    const { calendars } = sanitizeOrganisationPolicy({ calendars: {
      feeds: [
        { id: 'hol', name: 'Holidays', url: 'webcal://cal.example.org/holidays.ics', refreshMinutes: 5 },
        { id: 'intra', name: 'Intranet', url: 'http://intranet.local/team.ics', color: '#ABCDEF', refreshMinutes: 240 },
        { id: 'js', name: 'Bad', url: 'javascript:alert(1)' },
      ],
      freeBusyGroup: 'All-Staff@example.org',
    } });
    expect(calendars.feeds.map((f) => f.id)).toEqual(['hol', 'intra']);
    expect(calendars.feeds[0].url).toBe('https://cal.example.org/holidays.ics');
    expect(calendars.feeds[0].refreshMinutes).toBe(MIN_FEED_REFRESH_MINUTES);
    expect(calendars.feeds[1]).toMatchObject({ color: '#abcdef', refreshMinutes: 240 });
    expect(calendars.freeBusyGroup).toBe('all-staff@example.org');
  });

  it('keeps a feed whose address the server held back, and drops one without an address', () => {
    const { calendars } = sanitizeOrganisationPolicy({ calendars: { feeds: [
      { id: 'kept', name: 'Holidays', url: '', urlHeld: true },
      { id: 'none', name: 'No address' },
      { id: 'empty', name: 'Typed nothing yet', url: '' },
    ] } });
    expect(calendars.feeds.map((f) => [f.id, f.url, f.urlHeld])).toEqual([['kept', '', true]]);
  });

  it('keeps device switches only as booleans', () => {
    const { devices } = sanitizeOrganisationPolicy({ devices: { noDownloads: true, noPrint: 'yes', watermark: 1 } });
    expect(devices.noDownloads).toBe(true);
    expect(devices.noPrint).toBe(false);
    expect(devices.watermark).toBe(false);
  });

  it('keeps the notification prompt switch next to the install prompt one (#1902)', () => {
    expect(sanitizeOrganisationPolicy({ devices: { noNotificationPrompt: true } }).devices.noNotificationPrompt).toBe(true);
    expect(sanitizeOrganisationPolicy({ devices: { noNotificationPrompt: 'true' } }).devices.noNotificationPrompt).toBe(false);
    expect(sanitizeOrganisationPartial({ devices: { noNotificationPrompt: true } })).toEqual({ devices: { noNotificationPrompt: true } });
  });
});

describe('enterprise sections: merging scopes', () => {
  const base = sanitizeOrganisationPolicy({
    labels: { list: [label('pub'), label('int')], defaultId: 'int', required: true, extraHeader: 'X-Class' },
    announcement: { id: 'all', severity: 'info', text: { en: 'For everyone' }, endsAt: '2026-12-01T00:00:00Z' },
    vacationTemplates: { library: [{ id: 'a', name: 'Company' }] },
    calendars: { feeds: [{ id: 'hol', name: 'Holidays', url: 'https://cal.example.org/h.ics' }] },
  });

  it('replaces the label scheme as a whole and clears a default the new list lacks', () => {
    const merged = mergeOrganisation(base, sanitizeOrganisationPartial({ labels: { list: [label('vsnfd')] } }));
    expect(merged.labels.list.map((l) => l.id)).toEqual(['vsnfd']);
    expect(merged.labels.defaultId).toBe('');
    expect(merged.labels.extraHeader).toBe('');
    expect(merged.labels.required).toBe(false);
  });

  it('drops "required" when a scope leaves no label to pick', () => {
    const merged = mergeOrganisation(base, sanitizeOrganisationPartial({ labels: { required: true } }));
    expect(merged.labels.list).toEqual([]);
    expect(merged.labels.required).toBe(false);
  });

  it("doesn't mix a scope's announcement with Everyone's", () => {
    const merged = mergeOrganisation(base, sanitizeOrganisationPartial({ announcement: { id: 'dept', text: { en: 'Only us' } } }));
    expect(merged.announcement).toMatchObject({ id: 'dept', text: { en: 'Only us' }, endsAt: '' });
  });

  it('adds a scope\'s out-of-office templates and company calendars to Everyone\'s', () => {
    const merged = mergeOrganisation(base, sanitizeOrganisationPartial({
      vacationTemplates: { library: [{ id: 'b', name: 'Sales' }] },
      calendars: { feeds: [{ id: 'sales', name: 'Sales events', url: 'https://cal.example.org/s.ics' }] },
    }));
    expect(merged.vacationTemplates.library.map((t) => t.id)).toEqual(['a', 'b']);
    expect(merged.calendars.feeds.map((f) => f.id)).toEqual(['hol', 'sales']);
  });

  it('applies through resolvePolicy for a group scope', () => {
    const policy = {
      ...DEFAULT_POLICY,
      organisation: { calendars: { feeds: [{ id: 'hol', name: 'Holidays', url: 'https://cal.example.org/h.ics' }] } },
      scopes: [{ id: 'team', label: 'Team', match: { groups: ['team@example.org'] }, policy: {
        organisation: { calendars: { feeds: [{ id: 'team', name: 'Team', url: 'https://cal.example.org/t.ics' }] }, devices: { noDownloads: true, noNotificationPrompt: true } },
      } }],
    };
    const member = resolvePolicy(policy as never, { email: 'a@example.org', groups: ['team@example.org'] }).policy.organisation!;
    const other = resolvePolicy(policy as never, { email: 'c@example.org', groups: [] }).policy.organisation!;
    expect(member.calendars.feeds.map((f) => f.id)).toEqual(['hol', 'team']);
    expect(member.devices.noDownloads).toBe(true);
    expect(member.devices.noNotificationPrompt).toBe(true);
    expect(other.calendars.feeds.map((f) => f.id)).toEqual(['hol']);
    expect(other.devices.noDownloads).toBe(false);
    expect(other.devices.noNotificationPrompt).toBe(false);
  });
});

// organisation.proofreading.notice: the admin's wording of the proofreading
// notice per locale; a locale without text keeps the built-in one (#1836).

describe('organisation.proofreading', () => {
  it('defaults to no admin text', () => {
    expect(DEFAULT_ORGANISATION_POLICY.proofreading).toEqual({ notice: {} });
    expect(sanitizeOrganisationPolicy({}).proofreading).toEqual({ notice: {} });
  });

  it('keeps valid locales with text and drops the rest', () => {
    const policy = sanitizeOrganisationPolicy({ proofreading: { notice: {
      de: '  Bleibt hier.  ', en: '   ', 'pt-BR': 'Fica aqui.', 'not a locale': 'x', fr: 42,
    }, extra: true } });
    expect(policy.proofreading).toEqual({ notice: { de: 'Bleibt hier.', 'pt-BR': 'Fica aqui.' } });
    expect(sanitizeOrganisationPartial({ proofreading: { notice: 'text' } })).toEqual({});
  });

  it('caps a text at 4000 characters', () => {
    const policy = sanitizeOrganisationPolicy({ proofreading: { notice: { en: 'a'.repeat(5000) } } });
    expect(policy.proofreading.notice.en).toHaveLength(4000);
  });

  it('a scope text replaces Everyone\'s texts as a whole', () => {
    const everyone = sanitizeOrganisationPolicy({ proofreading: { notice: { en: 'Everyone', de: 'Alle' } } });
    const merged = mergeOrganisation(everyone, sanitizeOrganisationPartial({ proofreading: { notice: { en: 'Family' } } }));
    expect(merged.proofreading.notice).toEqual({ en: 'Family' });
  });
});

describe('localeText', () => {
  const notice = { de: 'Deutsch', 'pt-BR': 'Português', en: '  ' };
  it('finds the locale, its language, or another variant of the language', () => {
    expect(localeText(notice, 'de')).toBe('Deutsch');
    expect(localeText(notice, 'de-AT')).toBe('Deutsch');
    expect(localeText(notice, 'pt')).toBe('Português');
  });
  it('has nothing for a language without text, so the built-in notice shows', () => {
    expect(localeText(notice, 'en')).toBeUndefined();
    expect(localeText(notice, 'fr')).toBeUndefined();
    expect(localeText(undefined, 'de')).toBeUndefined();
  });
});

// organisation.teamMailboxes.enabled: off by default, one switch, scoped per
// domain or group like every other organisation section.

describe('organisation.teamMailboxes', () => {
  it('is off by default and for anything that is not a boolean', () => {
    expect(DEFAULT_ORGANISATION_POLICY.teamMailboxes).toEqual({ enabled: false });
    expect(sanitizeOrganisationPolicy({ teamMailboxes: { enabled: 'yes' } }).teamMailboxes.enabled).toBe(false);
    expect(sanitizeOrganisationPolicy({ teamMailboxes: { enabled: true, extra: 1 } }).teamMailboxes).toEqual({ enabled: true });
    expect(sanitizeOrganisationPartial({ teamMailboxes: {} })).toEqual({});
  });

  it('merges per leaf, so a scope can turn it off again', () => {
    const on = sanitizeOrganisationPolicy({ teamMailboxes: { enabled: true } });
    expect(mergeOrganisation(on, { teamMailboxes: { enabled: false } }).teamMailboxes.enabled).toBe(false);
    expect(mergeOrganisation(on, {}).teamMailboxes.enabled).toBe(true);
  });
});

describe('teamMailboxesOn', () => {
  const scoped = {
    ...DEFAULT_POLICY,
    scopes: [{ id: 'team', label: 'Team', match: { groups: ['tm-team@example.org'] }, policy: { organisation: { teamMailboxes: { enabled: true } } } }],
  };

  it('is on only in the group whose scope turns it on', () => {
    expect(teamMailboxesOn(scoped as never, 'alice@example.org', 'tm-team@example.org')).toBe(true);
    // Alice is in both groups; the other group has no scope of its own.
    expect(teamMailboxesOn(scoped as never, 'alice@example.org', 'tm-team2@example.org')).toBe(false);
  });

  it('follows a domain scope and the global switch', () => {
    const byDomain = {
      ...DEFAULT_POLICY,
      scopes: [{ id: 'dom', label: 'Example', match: { domains: ['example.org'] }, policy: { organisation: { teamMailboxes: { enabled: true } } } }],
    };
    expect(teamMailboxesOn(byDomain as never, 'Alice@Example.org', 'TM-Team2@example.org')).toBe(true);
    expect(teamMailboxesOn(byDomain as never, 'carol@other.test', 'tm-team2@example.org')).toBe(false);
    const global = { ...DEFAULT_POLICY, organisation: { teamMailboxes: { enabled: true } } };
    expect(teamMailboxesOn(global as never, 'carol@other.test', 'any@example.org')).toBe(true);
  });

  it('is off without a policy or a group address', () => {
    expect(teamMailboxesOn(null, 'alice@example.org', 'tm-team@example.org')).toBe(false);
    expect(teamMailboxesOn(scoped as never, 'alice@example.org', '')).toBe(false);
  });
});
