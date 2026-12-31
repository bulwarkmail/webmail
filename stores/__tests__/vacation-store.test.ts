import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FilterRule, VacationAudience, VacationForward } from '@/lib/jmap/sieve-types';
import { generateScript } from '@/lib/sieve/generator';
import { parseScript } from '@/lib/sieve/parser';
import { updateAccountFilters, OpaqueFiltersError } from '@/lib/filters/account-filters';
import { insertRuleAtTop } from '@/lib/filters/quick-rules';
import { STALWART_VACATION_SCRIPT, mockStalwartAccount, STALWART_MANAGED_IDLE, stalwartVacationScript, mockSieveAccount } from '@/lib/filters/__tests__/sieve-mock';
import { readVacationFilters, syncVacationWithFilters, useFilterStore } from '../filter-store';
import { VacationFiltersError, useVacationStore } from '../vacation-store';
import { SERVER_RULES_BEGIN } from '@/lib/sieve/server-rules';
import { clearAllHooks, vacationHooks } from '@/lib/plugin-hooks';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

const rule = (id: string, extra: Partial<FilterRule> = {}): FilterRule => ({
  id,
  name: `Rule ${id}`,
  enabled: true,
  matchType: 'all',
  conditions: [{ field: 'from', comparator: 'contains', value: `${id}@example.net` }],
  actions: [{ type: 'mark_read' }],
  stopProcessing: false,
  ...extra,
});

const initialVacation = useVacationStore.getState();
const initialFilters = useFilterStore.getState();
afterEach(() => {
  useVacationStore.setState(initialVacation, true);
  useFilterStore.setState(initialFilters, true);
});

// Other mail apps leave more than one script behind.
describe.each([
  ['up to Stalwart 1.1', false, 'vacation'],
  ['on Stalwart 1.2', true, 'managed'],
] as const)('an old script next to the filters, %s', (_line, managedScript, name) => {
  const EXTENSIONS = ['fileinto', 'imap4flags', 'include', 'envelope'];
  const byHand = (id: string) => `require ["imap4flags"];\n\nif header :contains "Subject" "${id}" {\n    addflag "$${id}";\n}\n`;
  const old = { name: 't', content: byHand('old'), isActive: false };
  const unused = { name: 'filters', content: generateScript([rule('unused')], undefined, { extensions: EXTENSIONS }), isActive: false };
  const account = (content = byHand('own'), others = [old, unused]) =>
    mockStalwartAccount('b', [...others, { name: 'own', content, isActive: true }], EXTENSIONS, { managedScript });
  const save = (server: ReturnType<typeof account>, isEnabled: boolean) =>
    useVacationStore.getState().updateVacationResponse(server.client, { isEnabled }, 'b');

  it('leaves the script that was active in charge while the reply is on and after it', async () => {
    const server = account();
    for (const isEnabled of [true, true, false]) {
      await save(server, isEnabled);
      expect(server.active()).toBe('own');
      expect(server.content('own')).toContain('addflag "$own";');
    }
    expect(server.content('t')).toBe(old.content);
    expect(server.content('filters')).toBe(unused.content);
  });

  it('switches no script on when another client turned the reply on, and nobody knows which one was', async () => {
    const server = account(undefined, [old]);
    await server.client.setVacationResponse({ isEnabled: true });
    await save(server, true);
    expect(server.active()).toBe(name);
    await save(server, false);
    expect(server.active()).toBeNull();
    expect(server.writes()).toBe(0);
  });

  it('switches the script with Bulwark\'s own name back on when nobody knows which one was', async () => {
    const server = mockStalwartAccount('b', [old, { ...unused, isActive: true }], EXTENSIONS, { managedScript });
    await server.client.setVacationResponse({ isEnabled: true });
    expect(server.active()).toBe(name);
    for (const isEnabled of [true, false]) {
      await save(server, isEnabled);
      expect(server.active()).toBe('filters');
    }
    expect(server.content('t')).toBe(old.content);
  });

  it('finds the one Bulwark had running after another client changed the reply', async () => {
    const running = managedScript
      ? { vacationForward: { enabled: true, to: 'x@example.org', keepCopy: true } }
      : { includeVacation: true };
    const server = account(generateScript([rule('a')], undefined, { extensions: EXTENSIONS, ...running }));
    await server.client.setVacationResponse({ isEnabled: true });
    expect(server.active()).toBe(name);
    await save(server, true);
    expect(server.active()).toBe('own');
  });
});

describe('who the auto-reply is for', () => {
  const EXTENSIONS = ['fileinto', 'imap4flags', 'include', 'envelope'];
  const INCLUDE = 'include :personal :optional "vacation";';
  const external: VacationAudience = { only: 'external', domains: ['example.com'] };
  const NARROWED = 'if not envelope :domain :is "from" ["example.com"] {';

  const filters = (rules: FilterRule[], options: Parameters<typeof generateScript>[2] = {}) =>
    generateScript(rules, undefined, { extensions: EXTENSIONS, ...options });
  const stalwart = (initial: Parameters<typeof mockStalwartAccount>[1], extensions = EXTENSIONS) =>
    mockStalwartAccount('b', initial, extensions);
  const vacationScript = (isActive: boolean) => ({ name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive });

  describe('syncVacationWithFilters with a narrowed auto-reply', () => {
    it('runs it from the filters script even without rules: on its own it would answer everyone', async () => {
      const server = stalwart([vacationScript(true)]);
      await syncVacationWithFilters(server.client, true, 'b', undefined, external);
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(`${NARROWED}\n    ${INCLUDE}\n}`);
    });

    it('takes over again when Stalwart switched its own script back on', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([], { includeVacation: true, vacationAudience: external }), isActive: false },
        vacationScript(true),
      ]);
      await syncVacationWithFilters(server.client, true, 'b');
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(NARROWED);
    });

    it('narrows the include again when the auto-reply comes back on while the filters stay active', async () => {
      // A server that keeps the filters active beside the auto-reply (the
      // legacy-proxy's master script) includes the vacation script for every
      // sender unless the filters include it themselves.
      const server = stalwart([
        { name: 'filters', content: filters([rule('a')], { vacationAudience: external }), isActive: true },
        vacationScript(false),
      ]);
      await syncVacationWithFilters(server.client, true, 'b');
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(`${NARROWED}\n    ${INCLUDE}\n}`);
    });

    it('answers everyone again once the choice is cleared', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([rule('a')], { includeVacation: true, vacationAudience: external }), isActive: true },
        vacationScript(false),
      ]);
      await syncVacationWithFilters(server.client, true, 'b', undefined, null);
      const written = server.content('filters');
      expect(written).not.toContain('envelope :domain');
      expect(written).toContain(`# Vacation auto-reply\n${INCLUDE}`);
      expect(parseScript(written).vacationAudience).toBeUndefined();
    });

    it('keeps the choice while the auto-reply is off', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([rule('a')], { includeVacation: true, vacationAudience: external }), isActive: true },
        vacationScript(false),
      ]);
      await syncVacationWithFilters(server.client, false, 'b');
      const written = server.content('filters');
      expect(written).not.toContain('include');
      expect(parseScript(written).vacationAudience).toEqual(external);
    });

    it('refuses a choice it could not read back, rather than answer everyone', async () => {
      const server = stalwart([{ name: 'filters', content: filters([rule('a')]), isActive: true }]);
      await expect(syncVacationWithFilters(server.client, true, 'b', undefined, { only: 'internal', domains: [] }))
        .rejects.toThrow(/Unusable/);
      expect(server.writes()).toBe(0);
    });
  });

  describe('readVacationFilters and the other writes', () => {
    it('reports the choice and that it can be made', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([rule('a')], { includeVacation: true, vacationAudience: external }), isActive: true },
      ]);
      expect(await readVacationFilters(server.client, 'b')).toMatchObject({ audience: external, audienceAvailable: true });
      const handEdited = stalwart([{ name: 'filters', content: '/* @metadata:begin\n{\n@metadata:end */\n', isActive: true }]);
      expect((await readVacationFilters(handEdited.client, 'b')).audienceAvailable).toBe(false);
      const noInclude = stalwart([{ name: 'filters', content: filters([rule('a')]), isActive: true }], ['fileinto']);
      expect((await readVacationFilters(noInclude.client, 'b')).audienceAvailable).toBe(false);
      // The sender is judged by the envelope, which the reply goes to.
      const noEnvelope = stalwart([{ name: 'filters', content: filters([rule('a')]), isActive: true }], ['fileinto', 'include']);
      expect((await readVacationFilters(noEnvelope.client, 'b')).audienceAvailable).toBe(false);
    });

    it('says when Stalwart answers everyone although the auto-reply is for some senders only', async () => {
      const read = async (filtersActive: boolean, vacationActive: boolean) => (await readVacationFilters(stalwart([
        { name: 'filters', content: filters([rule('a')], { includeVacation: true, vacationAudience: external }), isActive: filtersActive },
        vacationScript(vacationActive),
      ]).client, 'b')).notRunning;
      expect(await read(false, true)).toBe(true);
      expect(await read(true, false)).toBe(false);
      // The auto-reply is off: whom it would answer does not matter.
      expect(await read(false, false)).toBe(false);
    });

    it('keeps the choice through a rule made from a message and a save on the filter settings page', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([rule('a')], { includeVacation: true, vacationAudience: external }), isActive: true },
        vacationScript(false),
      ]);
      await updateAccountFilters(server.client, 'b', (rules) => insertRuleAtTop(rules, rule('quick')));
      expect(server.content('filters')).toContain(NARROWED);

      await useFilterStore.getState().fetchFilters(server.client, 'b');
      useFilterStore.getState().addRule(rule('settings'));
      await useFilterStore.getState().saveFilters(server.client);
      const written = server.content('filters');
      expect(written).toContain('# Rule: Rule settings');
      expect(written).toContain(NARROWED);
      expect(written.split(INCLUDE).length).toBe(2);
    });
  });

  describe('vacation store with a narrowed auto-reply', () => {
    it('loads the choice and saves a new one', async () => {
      const server = stalwart([{ name: 'filters', content: filters([rule('a')]), isActive: true }]);
      await useVacationStore.getState().fetchVacationResponse(server.client);
      expect(useVacationStore.getState()).toMatchObject({ audience: null, audienceAvailable: true });

      await useVacationStore.getState().updateVacationResponse(server.client, { isEnabled: true, audience: external });
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(NARROWED);
      expect(server.client.setVacationResponse.mock.calls[0][0]).not.toHaveProperty('audience');
      expect(useVacationStore.getState().audience).toEqual(external);
    });

    it('leaves the test as it is whatever the period of the auto-reply: a "vacation" script only answers', async () => {
      const server = stalwart([{ name: 'filters', content: filters([rule('a')]), isActive: true }], [...EXTENSIONS, 'date', 'relational']);
      const narrowed = `# Vacation auto-reply\n${NARROWED}\n    ${INCLUDE}\n}\n`;
      await useVacationStore.getState().fetchVacationResponse(server.client);
      await useVacationStore.getState().updateVacationResponse(server.client, {
        isEnabled: true, fromDate: '2026-12-24T08:00:00Z', toDate: '2027-01-06T17:30:00Z', audience: external,
      });
      expect(server.content('filters')).toContain(narrowed);
      expect(server.content('filters')).not.toContain('currentdate');
      expect(parseScript(server.content('filters')).vacationAudience).toEqual(external);

      await useVacationStore.getState().updateVacationResponse(server.client, { isEnabled: true, fromDate: '2026-12-23T08:00:00Z' });
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(narrowed);
      expect(server.content('filters')).not.toContain('currentdate');
      expect(parseScript(server.content('filters')).vacationAudience).toEqual(external);
    });

    it('says when the auto-reply was saved but the choice of who gets it was not', async () => {
      const server = stalwart([{ name: 'filters', content: filters([rule('a')]), isActive: true }]);
      await useVacationStore.getState().fetchVacationResponse(server.client);
      server.client.updateSieveScript.mockRejectedValueOnce(new Error('server said no'));
      await expect(
        useVacationStore.getState().updateVacationResponse(server.client, { isEnabled: true, audience: external }),
      ).rejects.toBeInstanceOf(VacationFiltersError);
      expect(useVacationStore.getState().audience).toBeNull();
    });

    it('says when a stored choice could not be cleared', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([rule('a')], { includeVacation: true, vacationAudience: external }), isActive: true },
        vacationScript(false),
      ]);
      await useVacationStore.getState().fetchVacationResponse(server.client);
      server.client.updateSieveScript.mockRejectedValueOnce(new Error('server said no'));
      // Only the stored choice tells that the server may now answer everyone.
      await expect(
        useVacationStore.getState().updateVacationResponse(server.client, { isEnabled: true, audience: null }),
      ).rejects.toBeInstanceOf(VacationFiltersError);
      expect(useVacationStore.getState().audience).toEqual(external);
    });
  });
});

describe('forwarding with the auto-reply', () => {
  const EXTENSIONS = ['fileinto', 'mailbox', 'mailboxid', 'imap4flags', 'include', 'envelope', 'copy', 'date', 'relational', 'spamtestplus', 'comparator-i;ascii-numeric'];
  const FORWARD_MARKER = '# Vacation forwarding';
  const INCLUDE = 'include :personal :optional "vacation";';

  const forward = (extra: Partial<VacationForward> = {}): VacationForward => ({
    enabled: true,
    to: 'kollege@example.com',
    keepCopy: false,
    activeFrom: '2026-10-05T06:00:00.000Z',
    activeUntil: '2026-10-16T16:00:00.000Z',
    ...extra,
  });

  const filters = (rules: FilterRule[], options: Parameters<typeof generateScript>[2] = {}) =>
    generateScript(rules, undefined, { extensions: EXTENSIONS, ...options });

  const stalwart = (
    initial: Parameters<typeof mockStalwartAccount>[1],
    options: { extensions?: string[]; maxNumberRedirects?: number } = {},
  ) => mockStalwartAccount('b', initial, options.extensions ?? EXTENSIONS, options);

  describe('syncVacationWithFilters with forwarding', () => {
    it('runs forwarding next to the auto-reply even when there is no filter rule', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([]), isActive: false },
        { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: true },
      ]);
      await syncVacationWithFilters(server.client, true, 'b', forward());
      expect(server.active()).toBe('filters');
      const written = server.content('filters');
      expect(written).toContain(INCLUDE);
      expect(written).toContain(FORWARD_MARKER);
      expect(parseScript(written).vacationForward).toEqual(forward());
    });

    it('creates the filters script for forwarding when there is none', async () => {
      const server = stalwart([{ name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: true }]);
      await syncVacationWithFilters(server.client, true, 'b', forward());
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(INCLUDE);
      expect(server.content('filters')).toContain(FORWARD_MARKER);
    });

    it('brings the stored forwarding back without any rule when the auto-reply took over again', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([], { includeVacation: true, vacationForward: forward() }), isActive: false },
        { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: true },
      ]);
      await syncVacationWithFilters(server.client, true, 'b');
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(FORWARD_MARKER);
    });

    it('moves the forwarding to new vacation dates', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([rule('a')], { includeVacation: true, vacationForward: forward() }), isActive: true },
        { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: false },
      ]);
      const later = forward({ activeFrom: '2026-11-02T07:00:00.000Z', activeUntil: '2026-11-13T17:00:00.000Z' });
      await syncVacationWithFilters(server.client, true, 'b', later);
      const written = server.content('filters');
      expect(parseScript(written).vacationForward).toEqual(later);
      expect(written).toContain('"date" "2026-11-02"');
      expect(written).not.toContain('"date" "2026-10-05"');
    });

    it('keeps forwarding when the auto-reply is turned off', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([rule('a')], { includeVacation: true, vacationForward: forward() }), isActive: true },
        { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: false },
      ]);
      await syncVacationWithFilters(server.client, false, 'b', forward());
      const written = server.content('filters');
      expect(written).not.toContain(INCLUDE);
      expect(written).toContain(FORWARD_MARKER);
      expect(parseScript(written).vacationForward).toEqual(forward());
      expect(server.active()).toBe('filters');
    });

    it('forwards without any auto-reply, creating the filters script for it', async () => {
      const server = stalwart([]);
      await syncVacationWithFilters(server.client, false, 'b', forward());
      expect(server.active()).toBe('filters');
      const written = server.content('filters');
      expect(written).not.toContain(INCLUDE);
      expect(written).toContain(FORWARD_MARKER);
    });

    it('switches the filters back on for forwarding when the auto-reply was the only active script', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([], { vacationForward: forward() }), isActive: false },
        { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: false },
      ]);
      await syncVacationWithFilters(server.client, false, 'b');
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(FORWARD_MARKER);
    });

    it('leaves switched-off forwarding where nothing else needs the filters script', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([], { vacationForward: forward({ enabled: false }) }), isActive: false },
      ]);
      await syncVacationWithFilters(server.client, false, 'b');
      expect(server.writes()).toBe(0);
      expect(server.active()).toBeNull();
    });

    it('removes forwarding that was cleared', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([rule('a')], { includeVacation: true, vacationForward: forward() }), isActive: true },
        { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: false },
      ]);
      await syncVacationWithFilters(server.client, true, 'b', null);
      const written = server.content('filters');
      expect(written).toContain(INCLUDE);
      expect(written).not.toContain(FORWARD_MARKER);
      expect(parseScript(written).vacationForward).toBeUndefined();
    });

    it('leaves the auto-reply on its own without rules or forwarding, as before', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([]), isActive: false },
        { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: true },
      ]);
      await syncVacationWithFilters(server.client, true, 'b');
      await syncVacationWithFilters(server.client, true, 'b', null);
      expect(server.writes()).toBe(0);
      expect(server.active()).toBe('vacation');
    });

    it('refuses forwarding on a hand-edited script, and writes nothing', async () => {
      const handEdited = '/* @metadata:begin\n{not json\n@metadata:end */\nkeep;\n';
      const server = stalwart([
        { name: 'filters', content: handEdited, isActive: false },
        { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: true },
      ]);
      await expect(syncVacationWithFilters(server.client, true, 'b', forward())).rejects.toBeInstanceOf(OpaqueFiltersError);
      expect(server.writes()).toBe(0);
    });

    it('refuses forwarding where the server cannot include the auto-reply', async () => {
      const server = stalwart([{ name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: true }], { extensions: ['fileinto'] });
      await expect(syncVacationWithFilters(server.client, true, 'b', forward())).rejects.toThrow(/"include"/);
      expect(server.writes()).toBe(0);
    });

    it('moves the stored forwarding to the vacation dates without it being sent again', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([rule('a')], { includeVacation: true, vacationForward: forward() }), isActive: true },
        { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: false },
      ]);
      await syncVacationWithFilters(server.client, true, 'b', undefined, undefined, {
        from: '2026-11-02T07:00:00.000Z', until: null,
      });
      // Without an end date it forwards until switched off.
      expect(parseScript(server.content('filters')).vacationForward).toEqual({
        enabled: true, to: 'kollege@example.com', keepCopy: false, activeFrom: '2026-11-02T07:00:00.000Z',
      });
    });

    it('takes the same moment, written another way, as no change', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([rule('a')], { includeVacation: true, vacationForward: forward() }), isActive: true },
        { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: false },
      ]);
      // The server hands the vacation's dates back without milliseconds.
      await syncVacationWithFilters(server.client, true, 'b', undefined, undefined, {
        from: '2026-10-05T06:00:00Z', until: '2026-10-16T18:00:00+02:00',
      });
      expect(server.writes()).toBe(0);
    });

    it('refuses forwarding it could not read back, and writes nothing', async () => {
      const server = stalwart([{ name: 'filters', content: filters([rule('a')]), isActive: true }]);
      // The generator would leave it out, and the save would look done.
      await expect(syncVacationWithFilters(server.client, false, 'b', forward(), undefined, {
        from: null, until: '+010000-01-01T00:59:00.000Z',
      })).rejects.toThrow(/Unusable/);
      await expect(syncVacationWithFilters(server.client, false, 'b', forward({ to: 'kollege' }))).rejects.toThrow(/Unusable/);
      expect(server.writes()).toBe(0);
    });
  });

  describe('readVacationFilters', () => {
    it('reports the forwarding, that it can be set up, and the forwards in the rules', async () => {
      const forwarding = rule('f', { actions: [{ type: 'forward', value: 'chef@example.com' }] });
      const server = stalwart([
        { name: 'filters', content: filters([forwarding, rule('off', { ...forwarding, enabled: false })], { includeVacation: true, vacationForward: forward() }), isActive: true },
        { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: false },
      ]);
      expect(await readVacationFilters(server.client, 'b')).toEqual({
        includesVacation: true,
        stalwartVacation: { blobId: expect.any(String), isActive: false },
        forward: forward(),
        forwardAvailable: true,
        audience: null,
        audienceAvailable: true,
        notRunning: false,
        audienceIdle: false,
        otherForwards: 1, filtersOff: false,
      });
    });

    it('reports the most forwards one message can collect in the rules, not all of them', async () => {
      const forwarding = (id: string, stopProcessing: boolean) =>
        rule(id, { actions: [{ type: 'forward', value: 'chef@example.com' }], stopProcessing });
      const read = async (rules: FilterRule[]) =>
        (await readVacationFilters(stalwart([{ name: 'filters', content: filters(rules), isActive: true }]).client, 'b')).otherForwards;
      // A message the first rule matches stops there.
      expect(await read([forwarding('a', true), forwarding('b', false)])).toBe(1);
      expect(await read([forwarding('a', false), forwarding('b', false)])).toBe(2);
    });

    it('offers no forwarding without include, on a hand-edited script, or without redirects', async () => {
      const plain = (options = {}, content = filters([])) =>
        stalwart([{ name: 'filters', content, isActive: true }], options);
      expect((await readVacationFilters(plain({ extensions: ['fileinto'] }).client, 'b')).forwardAvailable).toBe(false);
      expect((await readVacationFilters(plain({}, '/* @metadata:begin\n{\n@metadata:end */\n').client, 'b')).forwardAvailable).toBe(false);
      expect((await readVacationFilters(plain({ maxNumberRedirects: 0 }).client, 'b')).forwardAvailable).toBe(false);
      expect((await readVacationFilters(plain().client, 'b')).forwardAvailable).toBe(true);
    });

    it('offers no forwarding where the server lacks what the block uses', async () => {
      // Its period, its spam check, and the copy kept here.
      for (const missing of ['date', 'relational', 'spamtestplus', 'copy']) {
        const server = stalwart([{ name: 'filters', content: filters([]), isActive: true }], {
          extensions: EXTENSIONS.filter((e) => e !== missing),
        });
        expect((await readVacationFilters(server.client, 'b')).forwardAvailable, missing).toBe(false);
      }
    });

    it('still offers forwarding that is on, so that it can be switched off', async () => {
      const server = stalwart(
        [{ name: 'filters', content: filters([], { vacationForward: forward() }), isActive: true }],
        { maxNumberRedirects: 0 },
      );
      expect((await readVacationFilters(server.client, 'b')).forwardAvailable).toBe(true);
    });

    it('says when forwarding that is on does not run, and when it does', async () => {
      const read = async (filtersActive: boolean, vacationActive: boolean, f = forward()) => (await readVacationFilters(stalwart([
        { name: 'filters', content: filters([rule('a')], { includeVacation: true, vacationForward: f }), isActive: filtersActive },
        { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: vacationActive },
      ]).client, 'b')).notRunning;
      // Stalwart's own script took over: it answers, nothing forwards.
      expect(await read(false, true)).toBe(true);
      // No script runs at all.
      expect(await read(false, false)).toBe(true);
      expect(await read(true, false)).toBe(false);
      // Switched off, there is nothing that should run.
      expect(await read(false, true, forward({ enabled: false }))).toBe(false);
    });
  });

  describe('every other write keeps the forwarding', () => {
    const withForwarding = () => stalwart([
      { name: 'filters', content: filters([rule('a')], { includeVacation: true, vacationForward: forward() }), isActive: true },
      { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: false },
    ]);

    it('a rule made from a message', async () => {
      const server = withForwarding();
      await updateAccountFilters(server.client, 'b', (rules) => insertRuleAtTop(rules, rule('new')));
      const written = server.content('filters');
      expect(written).toContain('# Rule: Rule new');
      expect(written.split(FORWARD_MARKER).length).toBe(2);
      expect(parseScript(written).vacationForward).toEqual(forward());
    });

    it('a save on the filter settings page', async () => {
      const server = withForwarding();
      await useFilterStore.getState().fetchFilters(server.client, 'b');
      expect(useFilterStore.getState().vacationForward).toEqual(forward());
      useFilterStore.getState().addRule(rule('new'));
      await useFilterStore.getState().saveFilters(server.client);
      const written = server.content('filters');
      expect(written).toContain('# Rule: Rule new');
      expect(written.split(FORWARD_MARKER).length).toBe(2);
      expect(parseScript(written).vacationForward).toEqual(forward());
    });
  });

  describe('vacation store', () => {
    it('loads the forwarding along with the auto-reply', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([rule('a')], { includeVacation: true, vacationForward: forward() }), isActive: true },
        { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: false },
      ]);
      await useVacationStore.getState().fetchVacationResponse(server.client);
      expect(useVacationStore.getState()).toMatchObject({
        isEnabled: true,
        forward: forward(),
        forwardAvailable: true,
        otherForwards: 0,
      });
    });

    it('forwards in the vacation period it saves, with the auto-reply and after it', async () => {
      const server = stalwart([{ name: 'filters', content: filters([rule('a')]), isActive: true }]);
      await useVacationStore.getState().fetchVacationResponse(server.client);
      await useVacationStore.getState().updateVacationResponse(server.client, {
        isEnabled: true,
        fromDate: '2026-10-05T06:00:00.000Z',
        toDate: '2026-10-16T16:00:00.000Z',
        forward: { enabled: true, to: 'kollege@example.com', keepCopy: false },
      });
      // The auto-reply runs from the filters script, which forwards in its period.
      expect(server.active()).toBe('filters');
      const written = server.content('filters');
      expect(written).toContain(INCLUDE);
      expect(parseScript(written).vacationForward).toEqual(forward());
      // VacationResponse itself never sees the forwarding.
      expect(server.client.setVacationResponse.mock.calls[0][0]).not.toHaveProperty('forward');
      expect(useVacationStore.getState().forward).toEqual(forward());

      // Turning the auto-reply off leaves the forwarding running on its own.
      await useVacationStore.getState().updateVacationResponse(server.client, { isEnabled: false });
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).not.toContain(INCLUDE);
      expect(server.content('filters')).toContain(FORWARD_MARKER);
    });

    it('turns the auto-reply off and forwarding on in one save, even when the auto-reply ran alone', async () => {
      const server = stalwart([{ name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: true }]);
      await useVacationStore.getState().fetchVacationResponse(server.client);
      expect(useVacationStore.getState().isEnabled).toBe(true);
      await useVacationStore.getState().updateVacationResponse(server.client, {
        isEnabled: false,
        fromDate: null,
        toDate: null,
        forward: { enabled: true, to: 'kollege@example.com', keepCopy: false },
      });
      // No auto-reply any more; the filters script forwards on its own.
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).not.toContain(INCLUDE);
      expect(server.content('filters')).toContain('redirect "kollege@example.com";');
    });

    it('says when the auto-reply was saved but its forwarding was not', async () => {
      const server = stalwart([{ name: 'filters', content: filters([rule('a')]), isActive: true }]);
      await useVacationStore.getState().fetchVacationResponse(server.client);
      server.client.updateSieveScript.mockRejectedValueOnce(new Error('server said no'));
      await expect(useVacationStore.getState().updateVacationResponse(server.client, {
        isEnabled: true,
        forward: { enabled: true, to: 'kollege@example.com', keepCopy: false },
      })).rejects.toBeInstanceOf(VacationFiltersError);
      expect(server.client.setVacationResponse).toHaveBeenCalledTimes(1);
      expect(useVacationStore.getState()).toMatchObject({ isEnabled: true, forward: null, isSaving: false, error: null });
    });

    it('says when forwarding that is on could not be switched off', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([rule('a')], { vacationForward: forward() }), isActive: true },
      ]);
      await useVacationStore.getState().fetchVacationResponse(server.client);
      server.client.updateSieveScript.mockRejectedValueOnce(new Error('server said no'));
      // Only the stored forwarding tells that mail is still forwarded.
      await expect(useVacationStore.getState().updateVacationResponse(server.client, {
        isEnabled: false,
        forward: { enabled: false, to: 'kollege@example.com', keepCopy: false },
      })).rejects.toBeInstanceOf(VacationFiltersError);
      expect(server.content('filters')).toContain(FORWARD_MARKER);
      expect(useVacationStore.getState().forward).toEqual(forward());
    });

    it('says when a save cut short leaves the forwarding idle, and the next save sets it right', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([rule('a')], { includeVacation: true, vacationForward: forward() }), isActive: true },
        { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: false },
      ]);
      await useVacationStore.getState().fetchVacationResponse(server.client);
      expect(useVacationStore.getState()).toMatchObject({ isEnabled: true, notRunning: false });

      // Only the text changes. Stalwart's own script takes over with the
      // response, and putting the filters back fails.
      server.client.updateSieveScript.mockRejectedValueOnce(new Error('connection lost'));
      await expect(useVacationStore.getState().updateVacationResponse(server.client, {
        isEnabled: true, subject: 'Weg',
      })).rejects.toBeInstanceOf(VacationFiltersError);
      expect(server.active()).toBe('vacation');
      expect(useVacationStore.getState()).toMatchObject({ forward: forward(), notRunning: true });

      await useVacationStore.getState().updateVacationResponse(server.client, { isEnabled: true });
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(FORWARD_MARKER);
      expect(useVacationStore.getState().notRunning).toBe(false);
    });

    it('leaves forwarding it was not asked to change as the server has it, in the vacation period', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([rule('a')], { includeVacation: true, vacationForward: forward({ enabled: false }) }), isActive: true },
        { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: false },
      ]);
      await useVacationStore.getState().fetchVacationResponse(server.client);
      // Another tab switched it on since this one loaded.
      await syncVacationWithFilters(server.client, true, 'b', forward());
      await useVacationStore.getState().updateVacationResponse(server.client, {
        isEnabled: true, fromDate: '2026-11-02T07:00:00.000Z', toDate: '2026-11-13T17:00:00.000Z',
      });
      const stored = parseScript(server.content('filters')).vacationForward;
      expect(stored).toEqual(forward({ activeFrom: '2026-11-02T07:00:00.000Z', activeUntil: '2026-11-13T17:00:00.000Z' }));
      expect(useVacationStore.getState().forward).toEqual(stored);
    });

    it('drops what a load finds once a later load or an account switch outdated it', async () => {
      const server = stalwart([
        { name: 'filters', content: filters([rule('a')], { includeVacation: true, vacationForward: forward() }), isActive: true },
        { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: false },
      ]);
      const other = { fromDate: null, toDate: null, subject: 'Other account', textBody: 'x', htmlBody: null, isEnabled: false };
      let answer: (value: typeof other) => void = () => {};
      server.client.getVacationResponse.mockImplementationOnce(() => new Promise<typeof other>((resolve) => { answer = resolve; }));
      const slow = useVacationStore.getState().fetchVacationResponse(server.client);
      await useVacationStore.getState().fetchVacationResponse(server.client);
      answer(other);
      await slow;
      expect(useVacationStore.getState()).toMatchObject({ subject: '', forward: forward(), isLoading: false });

      server.client.getVacationResponse.mockImplementationOnce(() => new Promise<typeof other>((resolve) => { answer = resolve; }));
      const beforeSwitch = useVacationStore.getState().fetchVacationResponse(server.client);
      useVacationStore.getState().clearState();
      answer(other);
      await beforeSwitch;
      expect(useVacationStore.getState()).toMatchObject({ subject: '', forward: null, isLoading: false });
    });
  });
});

describe('the auto-reply in a managed script', () => {
  const EXTENSIONS = ['fileinto', 'mailbox', 'mailboxid', 'imap4flags', 'include', 'envelope', 'copy', 'date', 'relational', 'spamtestplus'];

  const filters = (rules: FilterRule[]) => generateScript(rules, undefined, { extensions: EXTENSIONS });
  const include = (name: string) => `include :personal :optional "${name}";`;
  const ruleIds = (content: string) => parseScript(content).rules.map((r) => r.id);

  // Up to 1.1 Stalwart runs the auto-reply from its "vacation" script. From
  // 1.2 it runs it from "managed", which takes no client write and which
  // VacationResponse/set activates over the filters only while nothing
  // includes it. An include of "vacation" goes when the auto-reply is turned
  // off; one of "managed" stays, which answers nobody while it is off.
  describe.each([
    { server: 'Stalwart up to 1.1', name: 'vacation', managedScript: false, keptWhenOff: false },
    { server: 'Stalwart 1.2', name: 'managed', managedScript: true, keptWhenOff: true },
  ])('$server: the auto-reply next to the filters', ({ name, managedScript, keptWhenOff }) => {
    const account = (initial: Parameters<typeof mockStalwartAccount>[1]) =>
      mockStalwartAccount('b', initial, EXTENSIONS, { managedScript });
    const vacation = () => useVacationStore.getState();
    const filterStore = () => useFilterStore.getState();
    const cardShowsOn = async (server: ReturnType<typeof account>) => {
      await vacation().fetchVacationResponse(server.client, 'b');
      return vacation().isEnabled;
    };
    const neverWritten = (server: ReturnType<typeof account>) => {
      const own = server.scripts.find((s) => s.name === name);
      expect(own).toBeDefined();
      expect(server.client.updateSieveScript.mock.calls.some(([id]) => id === own?.id)).toBe(false);
      expect(server.client.createSieveScript.mock.calls.some(([scriptName]) => scriptName === name)).toBe(false);
    };

    it('keeps the filters running through auto-reply on, a filter save, auto-reply off and on again', async () => {
      const server = account([{ name: 'filters', content: filters([rule('a')]), isActive: true }]);

      // On: the server's script took over, the filters come back with an include of it.
      await vacation().updateVacationResponse(server.client, { isEnabled: true }, 'b');
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(include(name));
      expect(ruleIds(server.content('filters'))).toEqual(['a']);
      expect(await cardShowsOn(server)).toBe(true);

      // The filters page lists no server script, and its save keeps the include.
      await filterStore().fetchFilters(server.client, 'b');
      expect(filterStore().activeScriptId).toBe(server.scripts.find((s) => s.name === 'filters')?.id);
      expect(filterStore().rules.map((r) => r.id)).toEqual(['a']);
      filterStore().addRule(rule('b'));
      await filterStore().saveFilters(server.client);
      expect(filterStore().error).toBeNull();
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(include(name));
      expect(ruleIds(server.content('filters'))).toEqual(['a', 'b']);
      expect(await cardShowsOn(server)).toBe(true);

      // Off: the filters stay on.
      await vacation().updateVacationResponse(server.client, { isEnabled: false }, 'b');
      expect(server.active()).toBe('filters');
      expect(server.content('filters').includes('include')).toBe(keptWhenOff);
      expect(ruleIds(server.content('filters'))).toEqual(['a', 'b']);
      expect(await cardShowsOn(server)).toBe(false);

      // On again: with the include still there, nothing but the auto-reply changes.
      const writes = server.writes();
      await vacation().updateVacationResponse(server.client, { isEnabled: true }, 'b');
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(include(name));
      expect(ruleIds(server.content('filters'))).toEqual(['a', 'b']);
      expect(server.writes() - writes).toBe(keptWhenOff ? 0 : 1);
      expect(await cardShowsOn(server)).toBe(true);
      neverWritten(server);
    });

    it('puts the first rule next to an auto-reply that runs alone, and keeps it after the auto-reply', async () => {
      const server = account([]);

      // No filter needs the filters script: the auto-reply runs on its own.
      await vacation().updateVacationResponse(server.client, { isEnabled: true }, 'b');
      expect(server.active()).toBe(name);
      expect(await cardShowsOn(server)).toBe(true);

      await filterStore().fetchFilters(server.client, 'b');
      expect(filterStore().activeScriptId).toBeNull();
      expect(filterStore().rules).toEqual([]);
      filterStore().addRule(rule('a'));
      await filterStore().saveFilters(server.client);
      expect(filterStore().error).toBeNull();
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(include(name));
      expect(await cardShowsOn(server)).toBe(true);

      await vacation().updateVacationResponse(server.client, { isEnabled: false }, 'b');
      expect(server.active()).toBe('filters');
      expect(server.content('filters').includes('include')).toBe(keptWhenOff);
      expect(ruleIds(server.content('filters'))).toEqual(['a']);
      expect(await cardShowsOn(server)).toBe(false);
      neverWritten(server);
    });
  });

  // "managed" also runs the mail rules and sender lists a user sets in Stalwart
  // itself. While it has any, the server keeps it active without the auto-reply
  // and activates it over filters that do not include it.
  describe('Stalwart 1.2 with rules of its own in "managed"', () => {
    const vacation = () => useVacationStore.getState();
    const filterStore = () => useFilterStore.getState();

    it('lets the filters take over from "managed" and keeps including it, auto-reply on or off', async () => {
      const server = mockStalwartAccount('b', [
        { name: 'filters', content: filters([rule('a')]), isActive: false },
        { name: 'managed', content: '# Rules set in Stalwart\n', isActive: true },
      ], EXTENSIONS, { managedScript: true, managedRules: true, vacation: { textBody: '' } });
      const cardShowsOn = async () => {
        await vacation().fetchVacationResponse(server.client, 'b');
        return vacation().isEnabled;
      };
      expect(await cardShowsOn()).toBe(false);

      // Saved while off: the filters come back, and "managed" runs from them.
      await vacation().updateVacationResponse(server.client, { isEnabled: false }, 'b');
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(include('managed'));
      expect(ruleIds(server.content('filters'))).toEqual(['a']);

      // On and off again change the auto-reply only.
      const writes = server.writes();
      await vacation().updateVacationResponse(server.client, { isEnabled: true }, 'b');
      expect(await cardShowsOn()).toBe(true);
      await vacation().updateVacationResponse(server.client, { isEnabled: false }, 'b');
      expect(await cardShowsOn()).toBe(false);
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(include('managed'));
      expect(server.writes()).toBe(writes);

      // A save of the rules keeps it as well.
      await filterStore().fetchFilters(server.client, 'b');
      filterStore().addRule(rule('b'));
      await filterStore().saveFilters(server.client);
      expect(filterStore().error).toBeNull();
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(include('managed'));
      expect(ruleIds(server.content('filters'))).toEqual(['a', 'b']);
      const managed = server.scripts.find((s) => s.name === 'managed');
      expect(server.client.updateSieveScript.mock.calls.some(([id]) => id === managed?.id)).toBe(false);
    });
  });

  // The chosen senders are told apart around the include of "managed", and that
  // script also runs the rules and sender lists a user keeps in Stalwart itself.
  // So the include is narrowed only while the auto-reply answers: switched off,
  // and before and after its period, "managed" answers nobody and runs for
  // every sender.
  describe('Stalwart 1.2: who the auto-reply is for, and forwarding', () => {
    const vacation = () => useVacationStore.getState();
    const filterStore = () => useFilterStore.getState();
    const external = { only: 'external' as const, domains: ['example.com'] };
    const AUDIENCE = 'if not envelope :domain :is "from" ["example.com"] {';
    const NARROWED = `# Vacation auto-reply\n${AUDIENCE}\n    ${include('managed')}\n}\n`;
    const FOR_EVERYONE = `# Vacation auto-reply\n${include('managed')}\n`;
    const FORWARD = { enabled: true, to: 'kollege@example.com', keepCopy: true };
    const FROM = '2026-12-24T08:00:00Z';
    const UNTIL = '2027-01-06T17:30:00Z';
    /** The auto-reply block: its marker comment up to the next blank line. */
    const replyBlock = (script: string) => {
      const start = script.indexOf('# Vacation auto-reply');
      return script.slice(start, script.indexOf('\n\n', start));
    };
    type Server = ReturnType<typeof mockStalwartAccount>;
    const account = (initial: Parameters<typeof mockStalwartAccount>[1], managedRules = false) =>
      mockStalwartAccount('b', initial, EXTENSIONS, { managedScript: true, managedRules, vacation: { textBody: '' } });
    const card = async (server: Server) => {
      await vacation().fetchVacationResponse(server.client, 'b');
      const { isEnabled, notRunning, audience, forward } = vacation();
      return { isEnabled, notRunning, audience, forwarding: !!forward?.enabled };
    };
    const saveRule = async (server: Server, id: string) => {
      await filterStore().fetchFilters(server.client, 'b');
      filterStore().addRule(rule(id));
      await filterStore().saveFilters(server.client);
      expect(filterStore().error).toBeNull();
    };
    /** Filters next to an auto-reply for senders from outside that was on and is off again. */
    const offAgain = async () => {
      useVacationStore.setState(initialVacation, true);
      const server = account([{ name: 'filters', content: filters([rule('a')]), isActive: true }]);
      await vacation().updateVacationResponse(server.client, { isEnabled: true, audience: external }, 'b');
      expect(server.content('filters')).toContain(NARROWED);
      await vacation().updateVacationResponse(server.client, { isEnabled: false }, 'b');
      expect(server.content('filters')).toContain(FOR_EVERYONE);
      return server;
    };

    it('narrows the include of "managed" only while the auto-reply is on, through every save of the rules', async () => {
      const server = account([{ name: 'filters', content: filters([rule('a')]), isActive: true }]);

      // On, for senders from outside only, with forwarding.
      await vacation().updateVacationResponse(server.client, { isEnabled: true, audience: external, forward: FORWARD }, 'b');
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(NARROWED);
      expect(server.content('filters')).toContain('redirect :copy "kollege@example.com";');
      expect(await card(server)).toEqual({ isEnabled: true, notRunning: false, audience: external, forwarding: true });
      await saveRule(server, 'b');
      expect(server.content('filters')).toContain(NARROWED);

      // Off: "managed" answers nobody and runs for every sender again. The
      // choice waits, forwarding goes on.
      await vacation().updateVacationResponse(server.client, { isEnabled: false }, 'b');
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(FOR_EVERYONE);
      expect(server.content('filters')).not.toContain(AUDIENCE);
      expect(server.content('filters')).toContain('redirect :copy "kollege@example.com";');
      expect(await card(server)).toEqual({ isEnabled: false, notRunning: false, audience: external, forwarding: true });

      // It stays that way: a save of the rules, a rule made from a message,
      // and a save of the card, which has nothing more to write.
      await saveRule(server, 'c');
      await updateAccountFilters(server.client, 'b', (rules) => insertRuleAtTop(rules, rule('quick')));
      const writes = server.writes();
      await vacation().updateVacationResponse(server.client, { isEnabled: false, subject: 'Urlaub' }, 'b');
      expect(server.writes()).toBe(writes);
      expect(server.content('filters')).toContain(FOR_EVERYONE);
      expect(server.content('filters')).not.toContain(AUDIENCE);
      expect(ruleIds(server.content('filters'))).toEqual(['quick', 'a', 'b', 'c']);

      // On again: narrowed again, to the choice that waited.
      await vacation().updateVacationResponse(server.client, { isEnabled: true }, 'b');
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(NARROWED);
      expect(await card(server)).toEqual({ isEnabled: true, notRunning: false, audience: external, forwarding: true });
      const managed = server.scripts.find((s) => s.name === 'managed');
      expect(server.client.updateSieveScript.mock.calls.some(([id]) => id === managed?.id)).toBe(false);
    });

    it('keeps the test to the period of the auto-reply, so that "managed" runs for every sender before and after it', async () => {
      const server = account([{ name: 'filters', content: filters([rule('a')]), isActive: true }]);
      const scheduled = { ...external, activeFrom: FROM, activeUntil: UNTIL };

      await vacation().updateVacationResponse(server.client, { isEnabled: true, fromDate: FROM, toDate: UNTIL, audience: external }, 'b');
      expect(server.active()).toBe('filters');
      const block = replyBlock(server.content('filters'));
      // The include runs for the chosen senders, or outside the period.
      expect(block.split('\n')[1]).toMatch(
        /^if anyof\(not envelope :domain :is "from" \["example\.com"\], not allof\(anyof\(currentdate .*"ge" "time" "08:00:00"\)\), anyof\(currentdate .*"le" "time" "17:30:00"\)\)\)\) \{$/,
      );
      expect(block).toContain('"date" "2026-12-24"');
      expect(block).toContain('"date" "2027-01-06"');
      expect(block.split('\n').slice(2)).toEqual([`    ${include('managed')}`, '}']);
      expect(parseScript(server.content('filters')).vacationAudience).toEqual(scheduled);
      expect(await card(server)).toEqual({ isEnabled: true, notRunning: false, audience: scheduled, forwarding: false });

      // A save of the rules keeps it, and a save of the card has nothing to write.
      await saveRule(server, 'b');
      expect(replyBlock(server.content('filters'))).toBe(block);
      const writes = server.writes();
      await vacation().updateVacationResponse(server.client, { isEnabled: true, fromDate: FROM, toDate: UNTIL, subject: 'Urlaub' }, 'b');
      expect(server.writes()).toBe(writes);
      expect(replyBlock(server.content('filters'))).toBe(block);
    });

    it('moves the test to a new period, and turns it on again, without answering anyone else in between', async () => {
      const server = account([{ name: 'filters', content: filters([rule('a')]), isActive: true }]);
      await vacation().updateVacationResponse(server.client, { isEnabled: true, fromDate: FROM, toDate: UNTIL, audience: external }, 'b');
      const filtersAtSet: string[] = [];
      const setVacation = server.client.setVacationResponse.getMockImplementation();
      server.client.setVacationResponse.mockImplementation(async (updates: Record<string, unknown>) => {
        filtersAtSet.push(server.content('filters'));
        await setVacation?.(updates);
      });

      // Next year's dates. When the server takes them, the test holds whatever the period.
      const next = { fromDate: '2027-12-23T08:00:00Z', toDate: '2028-01-07T17:30:00Z' };
      await vacation().updateVacationResponse(server.client, { isEnabled: true, ...next }, 'b');
      expect(filtersAtSet).toHaveLength(1);
      expect(filtersAtSet[0]).toContain(NARROWED);
      expect(parseScript(server.content('filters')).vacationAudience).toEqual({ ...external, activeFrom: next.fromDate, activeUntil: next.toDate });
      expect(replyBlock(server.content('filters'))).toContain('"date" "2027-12-23"');
      expect(replyBlock(server.content('filters'))).not.toContain('"date" "2026-12-24"');

      // Off: for every sender. On again: the test is there before the server answers.
      await vacation().updateVacationResponse(server.client, { isEnabled: false }, 'b');
      expect(server.content('filters')).toContain(FOR_EVERYONE);
      await vacation().updateVacationResponse(server.client, { isEnabled: true }, 'b');
      expect(filtersAtSet).toHaveLength(3);
      expect(filtersAtSet[2]).toContain(NARROWED);
      expect(replyBlock(server.content('filters'))).toContain('"date" "2027-12-23"');
      expect(await card(server)).toMatchObject({ isEnabled: true, notRunning: false });
    });

    it('says when another client moved the period of the auto-reply, and follows it with the next save of the card', async () => {
      const server = account([{ name: 'filters', content: filters([rule('a')]), isActive: true }]);
      await vacation().updateVacationResponse(server.client, { isEnabled: true, fromDate: FROM, toDate: UNTIL, audience: external }, 'b');
      const earlier = '2026-12-01T08:00:00Z';
      await server.client.setVacationResponse({ fromDate: earlier });
      expect(await card(server)).toMatchObject({ isEnabled: true, notRunning: true });

      // The card saves what it shows.
      const shown = vacation();
      await shown.updateVacationResponse(server.client, { isEnabled: true, fromDate: shown.fromDate, toDate: shown.toDate }, 'b');
      expect(parseScript(server.content('filters')).vacationAudience).toEqual({ ...external, activeFrom: earlier, activeUntil: UNTIL });
      expect(await card(server)).toMatchObject({ isEnabled: true, notRunning: false });
    });

    it('keeps what is changed while the auto-reply is off, with the include for every sender', async () => {
      const server = await offAgain();
      const internal = { only: 'internal' as const, domains: ['example.com'] };

      // Another choice and forwarding: stored, and nothing is narrowed.
      await vacation().updateVacationResponse(server.client, { isEnabled: false, audience: internal, forward: FORWARD }, 'b');
      expect(server.content('filters')).toContain(FOR_EVERYONE);
      expect(server.content('filters')).not.toContain('envelope :domain');
      expect(server.content('filters')).toContain('redirect :copy "kollege@example.com";');
      expect(await card(server)).toEqual({ isEnabled: false, notRunning: false, audience: internal, forwarding: true });

      // On: narrowed to that choice.
      await vacation().updateVacationResponse(server.client, { isEnabled: true }, 'b');
      expect(server.content('filters')).toContain(
        `# Vacation auto-reply\nif envelope :domain :is "from" ["example.com"] {\n    ${include('managed')}\n}\n`,
      );
      expect(await card(server)).toEqual({ isEnabled: true, notRunning: false, audience: internal, forwarding: true });

      // For everyone again and forwarding off, while off: the include stays, without a test.
      await vacation().updateVacationResponse(server.client, {
        isEnabled: false,
        audience: null,
        forward: { ...FORWARD, enabled: false },
      }, 'b');
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(FOR_EVERYONE);
      expect(server.content('filters')).not.toContain('envelope :domain');
      expect(server.content('filters')).not.toContain('redirect');
      expect(ruleIds(server.content('filters'))).toEqual(['a']);
      expect(await card(server)).toEqual({ isEnabled: false, notRunning: false, audience: null, forwarding: false });

      // On again changes the auto-reply only.
      const before = server.writes();
      await vacation().updateVacationResponse(server.client, { isEnabled: true }, 'b');
      expect(server.writes()).toBe(before);
      expect(await card(server)).toEqual({ isEnabled: true, notRunning: false, audience: null, forwarding: false });
    });

    it('says when the auto-reply was turned on elsewhere and answers everyone, and narrows it with the next save', async () => {
      // Another client: the server flips its switch, the include is as it was.
      const byCard = await offAgain();
      await byCard.client.setVacationResponse({ isEnabled: true });
      expect(byCard.content('filters')).toContain(FOR_EVERYONE);
      expect(await card(byCard)).toEqual({ isEnabled: true, notRunning: true, audience: external, forwarding: false });
      await vacation().updateVacationResponse(byCard.client, { isEnabled: true }, 'b');
      expect(byCard.content('filters')).toContain(NARROWED);
      expect(await card(byCard)).toEqual({ isEnabled: true, notRunning: false, audience: external, forwarding: false });

      // A save of the rules does the same: the server tells that it is on.
      const byRules = await offAgain();
      await byRules.client.setVacationResponse({ isEnabled: true });
      await saveRule(byRules, 'b');
      expect(byRules.content('filters')).toContain(NARROWED);
      expect(await card(byRules)).toEqual({ isEnabled: true, notRunning: false, audience: external, forwarding: false });

      // And a rule made from a message.
      const byMessage = await offAgain();
      await byMessage.client.setVacationResponse({ isEnabled: true });
      await updateAccountFilters(byMessage.client, 'b', (rules) => insertRuleAtTop(rules, rule('quick')));
      expect(byMessage.content('filters')).toContain(NARROWED);
    });

    it('asks the server again before a filters page loaded while the auto-reply was off writes the include for every sender', async () => {
      const server = await offAgain();
      await filterStore().fetchFilters(server.client, 'b');
      expect(filterStore().vacationAudienceIdle).toBe(true);

      // Turned on by a client that leaves the filters script alone: this page still holds what it loaded.
      await server.client.setVacationResponse({ isEnabled: true });
      expect(server.content('filters')).toContain(FOR_EVERYONE);
      filterStore().addRule(rule('b'));
      await filterStore().saveFilters(server.client);
      expect(filterStore().error).toBeNull();
      expect(server.content('filters')).toContain(NARROWED);
      expect(server.content('filters')).not.toContain(FOR_EVERYONE);
      expect(ruleIds(server.content('filters'))).toEqual(['a', 'b']);
    });

    it('narrows the include before it turns the auto-reply on again, so that nobody else is answered in between', async () => {
      const server = await offAgain();
      const filtersAtSet: string[] = [];
      const setVacation = server.client.setVacationResponse.getMockImplementation();
      server.client.setVacationResponse.mockImplementation(async (updates: Record<string, unknown>) => {
        filtersAtSet.push(server.content('filters'));
        await setVacation?.(updates);
      });

      await vacation().updateVacationResponse(server.client, { isEnabled: true }, 'b');
      expect(filtersAtSet).toHaveLength(1);
      expect(filtersAtSet[0]).toContain(NARROWED);
      expect(await card(server)).toEqual({ isEnabled: true, notRunning: false, audience: external, forwarding: false });

      // Turned off, the server stops answering first.
      await vacation().updateVacationResponse(server.client, { isEnabled: false }, 'b');
      expect(filtersAtSet[1]).toContain(NARROWED);
      expect(server.content('filters')).toContain(FOR_EVERYONE);
    });

    it('says when turning the auto-reply on could not narrow the include again', async () => {
      const server = await offAgain();
      await card(server);
      // Neither ahead of the auto-reply nor after it.
      server.client.updateSieveScript
        .mockRejectedValueOnce(new Error('server said no'))
        .mockRejectedValueOnce(new Error('server said no'));
      await expect(vacation().updateVacationResponse(server.client, { isEnabled: true }, 'b'))
        .rejects.toBeInstanceOf(VacationFiltersError);
      expect(vacation()).toMatchObject({ isEnabled: true, notRunning: true, audience: external });

      // Saved again, as the card offers.
      await vacation().updateVacationResponse(server.client, { isEnabled: true }, 'b');
      expect(server.content('filters')).toContain(NARROWED);
      expect(vacation().notRunning).toBe(false);
    });

    it('puts the include back as it was when the server refuses the save it was narrowed for', async () => {
      // Turned on: narrowed ahead of the save, which the server then refuses.
      const off = await offAgain();
      off.client.setVacationResponse.mockRejectedValueOnce(new Error('refused'));
      await expect(vacation().updateVacationResponse(off.client, { isEnabled: true }, 'b')).rejects.toThrow('refused');
      expect(off.active()).toBe('filters');
      expect(off.content('filters')).toContain(FOR_EVERYONE);
      expect(off.content('filters')).not.toContain(AUDIENCE);
      expect(await card(off)).toEqual({ isEnabled: false, notRunning: false, audience: external, forwarding: false });

      // Other dates: the test goes back to the period the server still has.
      const on = account([{ name: 'filters', content: filters([rule('a')]), isActive: true }]);
      await vacation().updateVacationResponse(on.client, { isEnabled: true, fromDate: FROM, toDate: UNTIL, audience: external }, 'b');
      const block = replyBlock(on.content('filters'));
      on.client.setVacationResponse.mockRejectedValueOnce(new Error('refused'));
      await expect(vacation().updateVacationResponse(on.client, { isEnabled: true, fromDate: '2027-12-23T08:00:00Z' }, 'b'))
        .rejects.toThrow('refused');
      expect(replyBlock(on.content('filters'))).toBe(block);
      expect(parseScript(on.content('filters')).vacationAudience).toEqual({ ...external, activeFrom: FROM, activeUntil: UNTIL });
      expect(await card(on)).toMatchObject({ isEnabled: true, notRunning: false });
    });

    it('leaves the include narrowed after a save that failed while the server cannot be asked, until the next save', async () => {
      const server = await offAgain();
      server.client.setVacationResponse.mockRejectedValueOnce(new Error('offline'));
      server.client.getVacationResponse.mockRejectedValueOnce(new Error('offline'));
      await expect(vacation().updateVacationResponse(server.client, { isEnabled: true }, 'b')).rejects.toThrow('offline');
      expect(server.content('filters')).toContain(NARROWED);

      await vacation().updateVacationResponse(server.client, { isEnabled: false }, 'b');
      expect(server.content('filters')).toContain(FOR_EVERYONE);
      expect(server.content('filters')).not.toContain(AUDIENCE);
    });

    it('goes by the server, not by the caller, before the include runs for every sender', async () => {
      const server = account([{ name: 'filters', content: filters([rule('a')]), isActive: true }]);
      await vacation().updateVacationResponse(server.client, { isEnabled: true, audience: external }, 'b');
      expect(server.content('filters')).toContain(NARROWED);

      // A store that was never loaded takes the auto-reply for off, and a save
      // that leaves the switch out syncs the filters with that.
      useVacationStore.setState(initialVacation, true);
      await vacation().updateVacationResponse(server.client, { forward: FORWARD }, 'b');
      expect(server.content('filters')).toContain(NARROWED);
      expect(server.content('filters')).toContain('redirect :copy "kollege@example.com";');
      const writes = server.writes();
      await syncVacationWithFilters(server.client, false, 'b');
      expect(server.writes()).toBe(writes);

      // Off, but the server cannot be asked: narrowed until it can.
      await server.client.setVacationResponse({ isEnabled: false });
      server.client.getVacationResponse.mockRejectedValueOnce(new Error('offline'));
      await syncVacationWithFilters(server.client, false, 'b');
      expect(server.content('filters')).toContain(NARROWED);
      await syncVacationWithFilters(server.client, false, 'b');
      expect(server.content('filters')).toContain(FOR_EVERYONE);
      expect(server.content('filters')).toContain('redirect :copy "kollege@example.com";');
    });

    it('lets the filters take over from "managed" with rules of its own for every sender, unless the auto-reply is on', async () => {
      // A choice from an earlier auto-reply, and no include: Stalwart made
      // "managed" the active script for rules set there.
      const stored = generateScript([rule('a')], undefined, { extensions: EXTENSIONS, vacationAudience: external });
      const taken = () => account([
        { name: 'filters', content: stored, isActive: false },
        { name: 'managed', content: '# Rules set in Stalwart\n', isActive: true },
      ], true);

      // Off: that the choice does not run is as it should be.
      const byRules = taken();
      expect(await card(byRules)).toEqual({ isEnabled: false, notRunning: false, audience: external, forwarding: false });
      await saveRule(byRules, 'b');
      expect(byRules.active()).toBe('filters');
      expect(byRules.content('filters')).toContain(FOR_EVERYONE);
      expect(byRules.content('filters')).not.toContain(AUDIENCE);

      const byCard = taken();
      await vacation().updateVacationResponse(byCard.client, { isEnabled: false }, 'b');
      expect(byCard.active()).toBe('filters');
      expect(byCard.content('filters')).toContain(FOR_EVERYONE);
      expect(byCard.content('filters')).not.toContain(AUDIENCE);

      // On (another client), "managed" answers everyone: the card says so, and
      // the filters come back with the include narrowed.
      const on = taken();
      await on.client.setVacationResponse({ isEnabled: true });
      expect(await card(on)).toEqual({ isEnabled: true, notRunning: true, audience: external, forwarding: false });
      await saveRule(on, 'b');
      expect(on.active()).toBe('filters');
      expect(on.content('filters')).toContain(NARROWED);
      expect(await card(on)).toEqual({ isEnabled: true, notRunning: false, audience: external, forwarding: false });
    });

    it('lets an include that was left narrowed while off run for every sender with the next save', async () => {
      const left = () => account([
        {
          name: 'filters',
          content: generateScript([rule('a')], undefined, {
            extensions: EXTENSIONS, includeVacation: true, vacationScriptName: 'managed', vacationAudience: external,
          }),
          isActive: true,
        },
        { name: 'managed', content: STALWART_MANAGED_IDLE, isActive: false },
      ]);

      // Of the card.
      const byCard = left();
      expect(byCard.content('filters')).toContain(NARROWED);
      expect(await card(byCard)).toEqual({ isEnabled: false, notRunning: false, audience: external, forwarding: false });
      await vacation().updateVacationResponse(byCard.client, { isEnabled: false }, 'b');
      expect(byCard.active()).toBe('filters');
      expect(byCard.content('filters')).toContain(FOR_EVERYONE);
      expect(byCard.content('filters')).not.toContain(AUDIENCE);

      // Of the rules: the server tells that the auto-reply is off.
      const byRules = left();
      await saveRule(byRules, 'b');
      expect(byRules.active()).toBe('filters');
      expect(byRules.content('filters')).toContain(FOR_EVERYONE);
      expect(byRules.content('filters')).not.toContain(AUDIENCE);
      expect(ruleIds(byRules.content('filters'))).toEqual(['a', 'b']);
    });

    it('narrows an include that does not run when a save of the rules brings it back', async () => {
      const server = await offAgain();
      // Another client switched every script off. Nothing tells whom "managed"
      // answers once the filters include it again.
      await server.client.deactivateSieveScript('b');
      await saveRule(server, 'b');
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(NARROWED);

      // The auto-reply is off, and the card's next save says so.
      await vacation().updateVacationResponse(server.client, { isEnabled: false }, 'b');
      expect(server.content('filters')).toContain(FOR_EVERYONE);
    });
  });

  // From 1.2 Stalwart neither writes nor reads its "vacation" script any more.
  // One left over from before the update still answers while it runs, and it
  // holds the reply that was set back then.
  describe('Stalwart 1.2 with a "vacation" script from before the update', () => {
    const FROM = '2026-11-20T07:00:00Z';
    const UNTIL = '2026-11-28T17:00:00Z';
    const OLD_SCRIPT = stalwartVacationScript({
      fromDate: FROM,
      toDate: UNTIL,
      subject: 'Abwesend',
      mimeBody: 'Content-Type: text/plain; charset="utf-8"\r\nContent-Transfer-Encoding: 7bit\r\n\r\nIch bin bis 28.11. nicht im Haus.\r\n',
    });
    const oldReply = (isEnabled: boolean) => ({
      isEnabled, subject: 'Abwesend', textBody: 'Ich bin bis 28.11. nicht im Haus.', fromDate: FROM, toDate: UNTIL,
    });
    // Stalwart 1.2 starts "managed" without any reply.
    const account = (initial: Parameters<typeof mockStalwartAccount>[1]) =>
      mockStalwartAccount('b', initial, EXTENSIONS, { managedScript: true, vacation: { textBody: '' } });
    const vacation = () => useVacationStore.getState();
    const filterStore = () => useFilterStore.getState();
    const load = async (server: ReturnType<typeof account>) => {
      await vacation().fetchVacationResponse(server.client, 'b');
      const { isEnabled, subject, textBody, fromDate, toDate } = vacation();
      return { isEnabled, subject, textBody, fromDate, toDate };
    };
    // What the card sends: every field as it shows them.
    const saveCard = (server: ReturnType<typeof account>, isEnabled: boolean) => {
      const card = vacation();
      return card.updateVacationResponse(server.client, {
        isEnabled,
        fromDate: card.fromDate,
        toDate: card.toDate,
        subject: card.subject,
        textBody: card.textBody,
        htmlBody: card.htmlBody,
      }, 'b');
    };
    const untouched = (server: ReturnType<typeof account>) => {
      expect(server.content('vacation')).toBe(OLD_SCRIPT);
      const old = server.scripts.find((s) => s.name === 'vacation');
      expect(server.client.updateSieveScript.mock.calls.some(([id]) => id === old?.id)).toBe(false);
    };

    it('shows a reply the filters still include as on, keeps it through a filter save, and moves it to "managed" on save', async () => {
      const server = account([
        { name: 'filters', content: generateScript([rule('a')], undefined, { extensions: EXTENSIONS, includeVacation: true }), isActive: true },
        { name: 'vacation', content: OLD_SCRIPT, isActive: false },
      ]);
      expect(await load(server)).toEqual(oldReply(true));

      // A save of the rules leaves the old reply running.
      await filterStore().fetchFilters(server.client, 'b');
      filterStore().addRule(rule('b'));
      await filterStore().saveFilters(server.client);
      expect(filterStore().error).toBeNull();
      expect(server.content('filters')).toContain(include('vacation'));
      expect(await load(server)).toEqual(oldReply(true));

      // Saved from the card, the same reply runs from "managed" instead.
      await saveCard(server, true);
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(include('managed'));
      expect(server.content('filters')).not.toContain(include('vacation'));
      expect(ruleIds(server.content('filters'))).toEqual(['a', 'b']);
      expect(await load(server)).toEqual(oldReply(true));

      // Off: nothing answers any more, and the reply stays for next time.
      await saveCard(server, false);
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(include('managed'));
      expect(await load(server)).toEqual(oldReply(false));
      untouched(server);
    });

    it('stops a reply the filters still include when it is turned off first', async () => {
      const server = account([
        { name: 'filters', content: generateScript([rule('a')], undefined, { extensions: EXTENSIONS, includeVacation: true }), isActive: true },
        { name: 'vacation', content: OLD_SCRIPT, isActive: false },
      ]);
      expect(await load(server)).toEqual(oldReply(true));

      await saveCard(server, false);
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).not.toContain('include');
      expect(ruleIds(server.content('filters'))).toEqual(['a']);
      expect(await load(server)).toEqual(oldReply(false));
      untouched(server);
    });

    it('turns the legacy reply off and leaves both idle scripts alone', async () => {
      const server = account([
        { name: 'vacation', content: OLD_SCRIPT, isActive: true },
        { name: 'managed', content: STALWART_MANAGED_IDLE, isActive: false },
        { name: 'work', content: 'keep;', isActive: false },
        { name: 'home', content: 'keep;', isActive: false },
      ]);
      expect(await load(server)).toEqual(oldReply(true));
      await saveCard(server, false);
      expect(server.active()).toBeNull();
      expect(await load(server)).toEqual(oldReply(false));
      expect(server.writes()).toBe(0);
    });

    it('turns the legacy reply off when the sole idle script has unsupported metadata', async () => {
      const opaque = '/* @metadata:begin\n{"version":99}\n@metadata:end */\nkeep;';
      const server = account([
        { name: 'vacation', content: OLD_SCRIPT, isActive: true },
        { name: 'managed', content: STALWART_MANAGED_IDLE, isActive: false },
        { name: 'work', content: opaque, isActive: false },
      ]);
      expect(await load(server)).toEqual(oldReply(true));
      await saveCard(server, false);
      expect(server.active()).toBeNull();
      expect(server.content('work')).toBe(opaque);
      expect(await load(server)).toEqual(oldReply(false));
      expect(server.writes()).toBe(0);
    });

    it.each([false, true])('reports failure when turning off the legacy reply is refused (follow-up read fails: %s)', async (readFails) => {
      const server = account([
        { name: 'vacation', content: OLD_SCRIPT, isActive: true },
        { name: 'managed', content: STALWART_MANAGED_IDLE, isActive: false },
        { name: 'work', content: 'keep;', isActive: false },
        { name: 'home', content: 'keep;', isActive: false },
      ]);
      expect(await load(server)).toEqual(oldReply(true));
      server.client.deactivateSieveScript.mockRejectedValueOnce(new Error('deactivation refused'));
      if (readFails) {
        const list = server.client.getSieveScripts.getMockImplementation()!;
        let calls = 0;
        server.client.getSieveScripts.mockImplementation((...args) => {
          calls++;
          // Call 1: readActiveFiltersId; Call 2: syncVacationWithFilters; Call 3: follow-up readVacationFilters.
          if (calls === 3) return Promise.reject(new Error('follow-up read failed'));
          return list(...args);
        });
      }
      const err = await saveCard(server, false).then(() => null, (e) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(VacationFiltersError);
      expect((err as Error).message).toBe('deactivation refused');
      expect(vacation().isEnabled).toBe(true);
      expect(vacation().isSaving).toBe(false);
      expect(server.active()).toBe('vacation');
    });

    it('shows a reply that runs alone as on, and switches it off for good', async () => {
      const server = account([{ name: 'vacation', content: OLD_SCRIPT, isActive: true }]);
      expect(await load(server)).toEqual(oldReply(true));

      await saveCard(server, false);
      expect(server.active()).toBeNull();
      expect(await load(server)).toEqual(oldReply(false));

      await saveCard(server, true);
      expect(server.active()).toBe('managed');
      expect(await load(server)).toEqual(oldReply(true));
      untouched(server);
    });

    it('keeps the reply of an old script that no longer runs for the next time it is turned on', async () => {
      const server = account([
        { name: 'filters', content: filters([rule('a')]), isActive: true },
        { name: 'vacation', content: OLD_SCRIPT, isActive: false },
      ]);
      expect(await load(server)).toEqual(oldReply(false));

      await saveCard(server, true);
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(include('managed'));
      expect(await load(server)).toEqual(oldReply(true));
      untouched(server);
    });

    // A plugin turns the reply on with nothing but the switch.
    it('sends the old reply along with a save that only turns it on', async () => {
      const server = account([
        { name: 'filters', content: filters([rule('a')]), isActive: true },
        { name: 'vacation', content: OLD_SCRIPT, isActive: false },
      ]);
      expect(await load(server)).toEqual(oldReply(false));

      await vacation().updateVacationResponse(server.client, { isEnabled: true }, 'b');
      expect(await server.client.getVacationResponse()).toMatchObject(oldReply(true));
      expect(server.active()).toBe('filters');
      expect(server.content('filters')).toContain(include('managed'));
      expect(await load(server)).toEqual(oldReply(true));
      untouched(server);
    });

    // The sidebar's "turn off" sends the switch alone as well.
    it('sends the old reply along with a save that only turns it off, once', async () => {
      const server = account([{ name: 'vacation', content: OLD_SCRIPT, isActive: true }]);
      expect(await load(server)).toEqual(oldReply(true));

      await vacation().updateVacationResponse(server.client, { isEnabled: false }, 'b');
      expect(server.active()).toBeNull();
      expect(await server.client.getVacationResponse()).toMatchObject(oldReply(false));
      expect(await load(server)).toEqual(oldReply(false));

      // The reply is the server's own now, so the switch goes alone.
      await vacation().updateVacationResponse(server.client, { isEnabled: true }, 'b');
      expect(server.client.setVacationResponse).toHaveBeenLastCalledWith({ isEnabled: true }, 'b');
      expect(server.active()).toBe('managed');
      expect(await load(server)).toEqual(oldReply(true));
      untouched(server);
    });

    it('keeps the old reply out of a save for another account', async () => {
      const server = account([{ name: 'vacation', content: OLD_SCRIPT, isActive: false }]);
      expect(await load(server)).toEqual(oldReply(false));

      // The card holds the reply of account "b"; this save names no account.
      await vacation().updateVacationResponse(server.client, { isEnabled: false });
      expect(server.client.setVacationResponse).toHaveBeenLastCalledWith({ isEnabled: false }, undefined);
    });

    it('shows the reply in use once "managed" answers, even an empty one', async () => {
      const server = account([{ name: 'vacation', content: OLD_SCRIPT, isActive: false }]);
      expect(await load(server)).toEqual(oldReply(false));

      // Every field cleared in the card, and turned on.
      await vacation().updateVacationResponse(server.client, {
        isEnabled: true, fromDate: null, toDate: null, subject: '', textBody: '', htmlBody: null,
      }, 'b');
      expect(server.active()).toBe('managed');
      expect(await load(server)).toEqual({ isEnabled: true, subject: '', textBody: '', fromDate: null, toDate: null });
      untouched(server);
    });
  });

  describe('the script the filters include', () => {
    it('is read back by its name, whoever the reply is for', () => {
      // A domain that reads like the statement itself.
      const script = generateScript([rule('a')], undefined, {
        extensions: EXTENSIONS,
        includeVacation: true,
        vacationScriptName: 'managed',
        vacationAudience: { only: 'internal', domains: ['include.example.com'] },
      });
      expect(script).toContain('["include.example.com"]');
      expect(parseScript(script).vacationScriptName).toBe('managed');
    });
  });

  describe('Stalwart up to 1.1', () => {
    it('takes the reply from VacationResponse, not from its vacation script', async () => {
      const server = mockStalwartAccount('b', [
        { name: 'vacation', content: stalwartVacationScript({ mimeBody: 'Content-Type: text/plain\r\n\r\nI am away.\r\n' }), isActive: true },
      ], EXTENSIONS, { vacation: { textBody: '' } });
      await useVacationStore.getState().fetchVacationResponse(server.client, 'b');
      expect(useVacationStore.getState().isEnabled).toBe(true);
      expect(useVacationStore.getState().textBody).toBe('');
    });
  });
});

describe('server rules next to the filters', () => {
  // The host keeps its own rules (a block list, a forward set up in its admin
  // panel) in a script of its own, which the filters script includes from the
  // server rules region. They must keep running whatever the webmail saves.
  const EXTENSIONS = ['fileinto', 'mailbox', 'include', 'envelope', 'copy', 'date', 'relational', 'spamtestplus'];
  const SERVER = 'include :personal :optional "host-rules";';
  const HOST_SCRIPT = 'require ["fileinto"];\nif address :is "from" "spam@example.net" { discard; stop; }\n';
  const INCLUDE = 'include :personal :optional "vacation";';

  const filters = (rules: FilterRule[], includeVacation = false) =>
    generateScript(rules, undefined, { extensions: EXTENSIONS, serverRules: SERVER, includeVacation });

  const stalwart = (initial: Parameters<typeof mockStalwartAccount>[1]) =>
    mockStalwartAccount('b', initial, EXTENSIONS);

  describe('server rules next to the auto-reply', () => {
    it('turns the filters back on when the auto-reply took over, though there is no rule', async () => {
      const server = stalwart([
        { name: 'host-rules', content: HOST_SCRIPT, isActive: false },
        { name: 'filters', content: filters([]), isActive: false },
        { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: true },
      ]);
      await syncVacationWithFilters(server.client, true, 'b');
      expect(server.active()).toBe('filters');
      const written = server.content('filters');
      expect(written).toContain(INCLUDE);
      expect(written.split(SERVER).length).toBe(2);
      expect(written.indexOf(SERVER_RULES_BEGIN)).toBeLessThan(written.indexOf(INCLUDE));
    });

    it('keeps the filters on when the auto-reply is turned off after running alone', async () => {
      const server = stalwart([
        { name: 'host-rules', content: HOST_SCRIPT, isActive: false },
        { name: 'filters', content: filters([], true), isActive: false },
        { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: false },
      ]);
      await syncVacationWithFilters(server.client, false, 'b');
      expect(server.active()).toBe('filters');
      const written = server.content('filters');
      expect(written).not.toContain(INCLUDE);
      expect(written).toContain(SERVER);
      expect(parseScript(written).includeVacation).toBeUndefined();
    });

    it('reports the auto-reply as on while it runs from filters that carry server rules', async () => {
      const server = stalwart([
        { name: 'host-rules', content: HOST_SCRIPT, isActive: false },
        { name: 'filters', content: filters([], true), isActive: true },
        { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: false },
      ]);
      expect((await readVacationFilters(server.client, 'b')).includesVacation).toBe(true);
    });
  });

  describe('every other write keeps the server rules', () => {
    it('a rule made from a message', async () => {
      const server = stalwart([
        { name: 'host-rules', content: HOST_SCRIPT, isActive: false },
        { name: 'filters', content: filters([rule('a')]), isActive: true },
      ]);
      await updateAccountFilters(server.client, 'b', (rules) => [...rules, rule('b')]);
      const written = server.content('filters');
      expect(written.split(SERVER).length).toBe(2);
      expect(parseScript(written).rules.map(r => r.id)).toEqual(['a', 'b']);
      expect(server.content('host-rules')).toBe(HOST_SCRIPT);
    });

    it('a save on the filter settings page', async () => {
      const server = stalwart([
        { name: 'host-rules', content: HOST_SCRIPT, isActive: false },
        { name: 'filters', content: filters([rule('a')]), isActive: true },
      ]);
      const store = useFilterStore.getState();
      await store.fetchFilters(server.client, 'b');
      expect(useFilterStore.getState().rules.map(r => r.id)).toEqual(['a']);
      useFilterStore.getState().addRule(rule('c'));
      await useFilterStore.getState().saveFilters(server.client);
      const written = server.content('filters');
      expect(written.split(SERVER).length).toBe(2);
      expect(server.active()).toBe('filters');
    });
  });

  describe('the filters script', () => {
    it('is the one named filters when none is active, not the host script made first', async () => {
      const server = stalwart([
        { name: 'host-rules', content: HOST_SCRIPT, isActive: false },
        { name: 'filters', content: filters([rule('a')]), isActive: false },
      ]);
      await updateAccountFilters(server.client, 'b', (rules) => [...rules, rule('b')]);
      expect(server.content('host-rules')).toBe(HOST_SCRIPT);
      expect(parseScript(server.content('filters')).rules.map(r => r.id)).toEqual(['a', 'b']);
    });
  });
});

describe('the auto-reply of a shared account', () => {
  const SIEVE = 'urn:ietf:params:jmap:sieve';

  /**
   * The session lists Sieve, and account "b" runs its auto-reply from the
   * filters script. `sieveInAccount` is whether b's own accountCapabilities
   * list Sieve too.
   */
  function accountB(sieveInAccount: boolean) {
    const account = mockSieveAccount('b', [
      { name: 'filters', content: generateScript([], undefined, { extensions: ['include'], includeVacation: true }), isActive: true },
      { name: 'vacation', content: STALWART_VACATION_SCRIPT, isActive: false },
    ]);
    const client = Object.assign(account.client, {
      supportsSieve: () => true,
      accountSupports: (_accountId: string, capability: string) => capability !== SIEVE || sieveInAccount,
      getVacationResponse: vi.fn(async () => ({
        id: 'singleton', isEnabled: false, fromDate: null, toDate: null, subject: '', textBody: 'away', htmlBody: null,
      })),
      setVacationResponse: vi.fn(async () => {}),
    });
    return { ...account, client };
  }

  describe('vacation on a shared account (#1263)', () => {
    it('leaves Sieve alone when the account does not list it', async () => {
      const server = accountB(false);
      await useVacationStore.getState().fetchVacationResponse(server.client, 'b');
      expect(useVacationStore.getState()).toMatchObject({ isEnabled: false, textBody: 'away', error: null });
      expect(server.client.getSieveScripts).not.toHaveBeenCalled();

      await useVacationStore.getState().updateVacationResponse(server.client, { isEnabled: true }, 'b');
      expect(server.client.setVacationResponse).toHaveBeenCalledWith({ isEnabled: true }, 'b');
      expect(server.client.getSieveScripts).not.toHaveBeenCalled();
      expect(server.writes()).toBe(0);
    });

    it('reads the filters script when the account lists Sieve', async () => {
      const server = accountB(true);
      await useVacationStore.getState().fetchVacationResponse(server.client, 'b');
      expect(server.client.getSieveScripts).toHaveBeenCalledWith('b');
      expect(useVacationStore.getState().isEnabled).toBe(true);
    });

    it('goes by the session for the own account', async () => {
      const server = accountB(false);
      await useVacationStore.getState().fetchVacationResponse(server.client);
      expect(server.client.getSieveScripts).toHaveBeenCalledWith('b');
      expect(useVacationStore.getState().isEnabled).toBe(true);
    });
  });
});

describe('vacation plugin hooks', () => {
  const SERVER = {
    id: 'singleton',
    isEnabled: false,
    fromDate: null,
    toDate: null,
    subject: 'Away',
    textBody: 'Back soon',
    htmlBody: null,
  };

  function mockClient() {
    return {
      supportsSieve: () => false,
      getVacationResponse: vi.fn(async () => ({ ...SERVER })),
      setVacationResponse: vi.fn(async () => {}),
    };
  }

  afterEach(() => clearAllHooks());

  it('reports the loaded reply, and nothing when loading failed', async () => {
    const loaded = vi.fn();
    vacationHooks.onVacationLoaded.register('test', loaded);
    const client = mockClient();

    client.getVacationResponse.mockRejectedValueOnce(new Error('down'));
    await useVacationStore.getState().fetchVacationResponse(client as unknown as IJMAPClient);
    expect(loaded).not.toHaveBeenCalled();

    await useVacationStore.getState().fetchVacationResponse(client as unknown as IJMAPClient);
    expect(loaded).toHaveBeenCalledWith({
      isEnabled: false, subject: 'Away', htmlBody: '', textBody: 'Back soon', fromDate: null, toDate: null,
    });
  });

  it('asks before saving, then reports the saved reply', async () => {
    const client = mockClient();
    await useVacationStore.getState().fetchVacationResponse(client as unknown as IJMAPClient);
    const before = vi.fn(() => {
      expect(client.setVacationResponse).not.toHaveBeenCalled();
      return true;
    });
    const updated = vi.fn();
    vacationHooks.onBeforeVacationUpdate.register('test', before);
    vacationHooks.onVacationUpdate.register('test', updated);

    const saved = await useVacationStore.getState().updateVacationResponse(client as unknown as IJMAPClient, { isEnabled: true });

    const expected = { isEnabled: true, subject: 'Away', htmlBody: '', textBody: 'Back soon', fromDate: null, toDate: null };
    expect(saved).toBe(true);
    expect(before).toHaveBeenCalledWith(expected);
    expect(updated).toHaveBeenCalledWith(expected);
  });

  it('leaves the reply alone when a plugin says no', async () => {
    const client = mockClient();
    const updated = vi.fn();
    vacationHooks.onBeforeVacationUpdate.register('test', () => false);
    vacationHooks.onVacationUpdate.register('test', updated);

    const saved = await useVacationStore.getState().updateVacationResponse(client as unknown as IJMAPClient, { isEnabled: true });

    expect(saved).toBe(false);
    expect(client.setVacationResponse).not.toHaveBeenCalled();
    expect(useVacationStore.getState().isEnabled).toBe(false);
    expect(useVacationStore.getState().isSaving).toBe(false);
    expect(updated).not.toHaveBeenCalled();
  });

  it('does not report a save the server refused', async () => {
    const client = mockClient();
    client.setVacationResponse.mockRejectedValueOnce(new Error('refused'));
    const updated = vi.fn();
    vacationHooks.onVacationUpdate.register('test', updated);

    await expect(useVacationStore.getState().updateVacationResponse(client as unknown as IJMAPClient, { isEnabled: true })).rejects.toThrow();
    expect(updated).not.toHaveBeenCalled();
  });
});
