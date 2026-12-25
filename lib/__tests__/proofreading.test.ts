import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Editor, Node, type JSONContent } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Paragraph from '@tiptap/extension-paragraph';
import { Table } from '@tiptap/extension-table';
import { TableRow } from '@tiptap/extension-table-row';
import { TableHeader } from '@tiptap/extension-table-header';
import { TableCell } from '@tiptap/extension-table-cell';
import { QuotedHtml } from '@/components/email/quoted-html';
import { SignatureBlock } from '@/components/email/signature-block';
import { MentionChip } from '@/components/email/mention-chip';
import { styledBlockAttributes } from '@/components/email/styled-block-attributes';
import { issueNavigationKey } from '@/components/email/proofreading/text-check-extension';
import { DEFAULT_POLICY, type SettingsPolicy } from '@/lib/admin/types';
import { resolvePolicy, type PolicySubject } from '@/lib/admin/policy-scopes';
import {
  checkersToForce, pluginProofreadingState, pluginRestrictionFor, proofreadingPolicyFor, proofreadingState,
  type ProofreadingState,
} from '@/lib/admin/proofreading-policy';
import { checkerAccess, proofreadingAccess, type PolicyView } from '@/lib/proofreading/gate';
import { MAX_ANNOTATIONS, readCheckResult, validateAnnotations } from '@/lib/proofreading/annotations';
import { CheckSession, type CheckRequest, RETRY_AFTER_FAILURE_MS } from '@/lib/proofreading/check-session';
import { ComposerProofreader, OPEN_GRACE_MS } from '@/lib/proofreading/composer-proofreader';
import { draftProtection, type Protection } from '@/lib/proofreading/protection';
import { OBJECT_CHAR, plainSegments, richSegments, segmentsAsText, type Segment } from '@/lib/proofreading/segments';
import { readOwnContent } from '@/lib/plugin-sandbox/composer-edit';
import type { CheckerSpec } from '@/lib/plugin-sandbox/checkers';
import type { RegisteredAction } from '@/lib/plugin-sandbox/actions';
import type { InstalledPlugin } from '@/lib/plugin-types';

// Proofreading in the composer: what the admin allows, what a checker plugin
// gets and may return, and how the draft is cut into segments for it.

describe('the admin policy for proofreading', () => {
  // The four admin states as the Organisation > Proofreading page writes
  // them, for everyone and for one group, resolved the way the client
  // resolves the policy for an account, and what a user then gets.

  const SALES: PolicySubject = { email: 'anna@example.org', groups: ['sales@example.org'] };
  const OTHER: PolicySubject = { email: 'bob@example.org', groups: [] };

  function everyone(state: ProofreadingState): SettingsPolicy {
    const { restriction, preset } = proofreadingPolicyFor(state);
    return {
      ...DEFAULT_POLICY,
      restrictions: restriction ? { proofreading: restriction } : {},
      defaults: { proofreading: preset },
    };
  }

  function scoped(state: ProofreadingState, base: SettingsPolicy = DEFAULT_POLICY): SettingsPolicy {
    const { restriction, preset } = proofreadingPolicyFor(state);
    return {
      ...base,
      scopes: [{
        id: 'sales', label: 'Sales', match: { groups: ['sales@example.org'] },
        policy: { restrictions: { proofreading: restriction ?? {} }, defaults: { proofreading: preset } },
      }],
    };
  }

  function viewFor(policy: SettingsPolicy, subject: PolicySubject): PolicyView {
    const resolved = resolvePolicy(policy, subject).policy;
    return { restrictions: resolved.restrictions, defaults: resolved.defaults as Record<string, unknown>, settled: true };
  }

  /** A user who never touched the setting starts at the policy default. */
  const freshUser = (view: PolicyView) => ({ proofreading: view.defaults.proofreading === true, proofreadingPlugins: {} });

  describe('the four states for everyone', () => {
    it('off and locked: nothing runs and the setting is hidden, whatever the user stored', () => {
      const view = viewFor(everyone('off-locked'), OTHER);
      expect(proofreadingAccess(view, { proofreading: true, proofreadingPlugins: {} })).toMatchObject({ on: false, lockedOff: true, hidden: true });
      expect(checkerAccess(view, { proofreading: true, proofreadingPlugins: { lt: true } }, 'lt').on).toBe(false);
    });

    it('off by default: off until the user turns it on', () => {
      const view = viewFor(everyone('off'), OTHER);
      expect(proofreadingAccess(view, freshUser(view))).toMatchObject({ on: false, forced: false, lockedOff: false });
      expect(checkerAccess(view, { proofreading: true, proofreadingPlugins: {} }, 'lt').on).toBe(true);
    });

    it('on by default: on until the user turns it off', () => {
      const view = viewFor(everyone('on'), OTHER);
      expect(proofreadingAccess(view, freshUser(view))).toMatchObject({ on: true, forced: false });
      expect(checkerAccess(view, { proofreading: false, proofreadingPlugins: {} }, 'lt').on).toBe(false);
    });

    it('on and locked: on for every checker, also over a stored "off"', () => {
      const view = viewFor(everyone('on-locked'), OTHER);
      expect(proofreadingAccess(view, { proofreading: false, proofreadingPlugins: {} })).toMatchObject({ on: true, forced: true });
      expect(checkerAccess(view, { proofreading: false, proofreadingPlugins: { lt: false } }, 'lt')).toMatchObject({ on: true, forced: true });
    });
  });

  describe('the four states for one group', () => {
    it('apply to its members and leave everyone else alone', () => {
      for (const state of ['off-locked', 'on', 'on-locked'] as const) {
        const policy = scoped(state);
        const member = viewFor(policy, SALES);
        const other = viewFor(policy, OTHER);
        expect(proofreadingState(member.restrictions.proofreading, member.defaults.proofreading)).toBe(state);
        expect(proofreadingState(other.restrictions.proofreading, other.defaults.proofreading)).toBe('off');
      }
    });

    it('a group can lift a lock everyone has', () => {
      const policy = scoped('on', everyone('off-locked'));
      const member = viewFor(policy, SALES);
      expect(proofreadingAccess(member, freshUser(member))).toMatchObject({ on: true, lockedOff: false });
      expect(proofreadingAccess(viewFor(policy, OTHER), { proofreading: true, proofreadingPlugins: {} })).toMatchObject({ lockedOff: true });
    });

    it('a group can require it while everyone else chooses', () => {
      const policy = scoped('on-locked', everyone('off'));
      expect(checkerAccess(viewFor(policy, SALES), { proofreading: false, proofreadingPlugins: {} }, 'lt').forced).toBe(true);
      expect(checkerAccess(viewFor(policy, OTHER), { proofreading: false, proofreadingPlugins: {} }, 'lt').on).toBe(false);
    });
  });

  describe('per plugin', () => {
    it('round-trips the plugin states', () => {
      for (const s of ['follow', 'off-locked', 'on-locked'] as const) expect(pluginProofreadingState(pluginRestrictionFor(s))).toBe(s);
    });
  });

  describe('checkersToForce', () => {
    const lt = { id: 'lt', enabled: true };
    const ai = { id: 'ai', enabled: true };

    it('asks for nothing unless proofreading is required', () => {
      expect(checkersToForce('on', {}, [lt, ai])).toEqual([]);
      expect(checkersToForce('off-locked', { lt: 'on-locked' }, [lt])).toEqual([]);
    });

    it('offers the checkers when required and none is forced, and stops once one is', () => {
      expect(checkersToForce('on-locked', {}, [lt, ai])).toEqual(['lt', 'ai']);
      expect(checkersToForce('on-locked', {}, [{ ...lt, forceEnabled: true }, ai])).toEqual([]);
    });

    it('asks for a plugin required on its own', () => {
      expect(checkersToForce('off', { lt: 'on-locked' }, [lt, ai])).toEqual(['lt']);
      expect(checkersToForce('off', { lt: 'on-locked' }, [{ ...lt, forceEnabled: true }])).toEqual([]);
    });
  });
});

describe('annotations a checker returns', () => {
  const TEXT = `Ich habe dem Brief 👋 ${OBJECT_CHAR} geschrieben.\nZweite Zeile`;
  const SEGS = new Map([['s1', TEXT]]);
  const ALL = ['spelling', 'grammar', 'style', 'other'] as const;
  const at = (word: string) => TEXT.indexOf(word);
  const ann = (over: Record<string, unknown> = {}) => ({
    segmentId: 's1', offset: at('dem'), length: 3, kind: 'grammar', message: 'Use den', replacements: ['den'], ...over,
  });

  describe('validateAnnotations', () => {
    it('keeps a good annotation and records the text it covers', () => {
      const { annotations, dropped } = validateAnnotations([ann({ ruleId: 'DE_CASE', ruleLabel: 'Case' })], SEGS, ALL);
      expect(dropped).toBe(0);
      expect(annotations).toEqual([expect.objectContaining({ text: 'dem', replacements: ['den'], ruleId: 'DE_CASE' })]);
    });

    it('drops annotations for unknown segments, unknown or unregistered kinds and empty messages', () => {
      const raw = [ann({ segmentId: 'nope' }), ann({ kind: 'nonsense' }), ann({ kind: 'style' }), ann({ message: '  ' })];
      const { annotations, dropped } = validateAnnotations(raw, SEGS, ['grammar', 'spelling']);
      expect(annotations).toHaveLength(0);
      expect(dropped).toBe(4);
    });

    it('drops ranges outside the segment and cuts one that runs past its end', () => {
      const { annotations } = validateAnnotations([
        ann({ offset: -1 }),
        ann({ offset: TEXT.length }),
        ann({ offset: 1.5 }),
        ann({ length: 0 }),
        ann({ offset: at('Zeile'), length: 99 }),
      ], SEGS, ALL);
      expect(annotations).toEqual([expect.objectContaining({ offset: at('Zeile'), length: 5, text: 'Zeile' })]);
    });

    it('drops ranges over a line break, an inline object, or half an emoji', () => {
      const emoji = at('👋');
      const { annotations } = validateAnnotations([
        ann({ offset: at('geschrieben.'), length: 14 }),
        ann({ offset: at(OBJECT_CHAR), length: 1 }),
        ann({ offset: emoji, length: 1 }),
        ann({ offset: emoji + 1, length: 1 }),
        ann({ offset: emoji, length: 2 }),
      ], SEGS, ALL);
      expect(annotations.map((a) => a.text)).toEqual(['👋']);
    });

    it('caps the count, the replacements and the strings', () => {
      const many = Array.from({ length: MAX_ANNOTATIONS + 20 }, () => ann());
      expect(validateAnnotations(many, SEGS, ALL).annotations).toHaveLength(MAX_ANNOTATIONS);
      const [one] = validateAnnotations([ann({
        message: 'x'.repeat(2000),
        replacements: ['a', 'b\nc', 'dem', 'd', 'e', 'f', 'g', 'h', 7, 'a', `o${OBJECT_CHAR}`],
      })], SEGS, ALL).annotations;
      expect(one.message.length).toBeLessThanOrEqual(500);
      // No line breaks, no objects, not the text itself, no duplicates, at most 5.
      expect(one.replacements).toEqual(['a', 'd', 'e', 'f', 'g']);
    });
  });

  describe('readCheckResult', () => {
    it('takes a bare list or an object with a status', () => {
      expect(readCheckResult([1])).toEqual({ annotations: [1], status: 'ok' });
      expect(readCheckResult({ status: 'paused', retryAfterMs: 5000, message: 'Rate limit' })).toEqual({ annotations: [], status: 'paused', retryAfterMs: 5000, message: 'Rate limit' });
      expect(readCheckResult({ status: 'weird' }).status).toBe('ok');
      expect(readCheckResult({ status: 'paused', retryAfterMs: 1e12 }).retryAfterMs).toBe(600_000);
    });
  });
});

describe('a check session', () => {
  const spec = (over: Partial<CheckerSpec> = {}): CheckerSpec => ({
    pluginId: 'lt', pluginName: 'LT', id: 'lt', label: 'LT', kinds: ['spelling', 'grammar'],
    debounceMs: 800, languages: [], mode: 'typing', warnBeforeSend: false, epoch: 1, order: 0, ...over,
  });

  interface Rig {
    session: CheckSession;
    sent: CheckRequest[];
    resolve: (value: unknown) => void;
    reject: (err: Error) => void;
    segments: Segment[];
    allowed: boolean;
    spec: CheckerSpec;
    changes: number;
  }

  function rig(segments: Segment[], opts: { maxChars?: number; timeoutMs?: number; maxPerMinute?: number } = {}): Rig {
    const r = { sent: [] as CheckRequest[], segments, allowed: true, spec: spec(), changes: 0 } as Rig;
    r.session = new CheckSession({
      composerId: 'c1',
      spec: () => r.spec,
      readSegments: () => r.segments,
      language: () => 'de-DE',
      allowed: () => r.allowed,
      send: (request) => {
        r.sent.push(request);
        return new Promise((resolve, reject) => { r.resolve = resolve; r.reject = reject; });
      },
      onChange: () => { r.changes++; },
      ...opts,
    });
    return r;
  }

  const seg = (id: string, text: string, start = 0): Segment => ({ id, text, start });
  const flush = () => vi.advanceTimersByTimeAsync(0);

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  describe('CheckSession', () => {
    it('waits for the debounce after typing, and sends at once on "now"', async () => {
      const r = rig([seg('a', 'Hallo')]);
      r.session.schedule('typing');
      await vi.advanceTimersByTimeAsync(500);
      r.session.schedule('typing');
      await vi.advanceTimersByTimeAsync(700);
      expect(r.sent).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(100);
      expect(r.sent).toHaveLength(1);

      const s = rig([seg('a', 'Hallo')]);
      s.session.schedule('now');
      await flush();
      expect(s.sent).toHaveLength(1);
    });

    it('tells the composer when the text is back to what was checked, so its underlines return', async () => {
      const r = rig([seg('a', 'Eins')]);
      r.session.schedule('now');
      await flush();
      r.resolve([]);
      await flush();
      const before = r.changes;
      r.session.schedule('typing');
      await vi.advanceTimersByTimeAsync(800);
      expect(r.sent).toHaveLength(1);
      expect(r.changes).toBe(before + 1);
    });

    it('sends everything first, then only paragraphs that changed', async () => {
      const r = rig([seg('a', 'Eins'), seg('b', 'Zwei')]);
      r.session.schedule('now');
      await flush();
      expect(r.sent[0]).toMatchObject({ full: true, order: ['a', 'b'], segments: [{ id: 'a', text: 'Eins' }, { id: 'b', text: 'Zwei' }], language: 'de-DE' });
      r.resolve([]);
      await flush();
      r.segments = [seg('a', 'Eins'), seg('b2', 'Zwei!')];
      r.session.schedule('now');
      await flush();
      expect(r.sent[1]).toMatchObject({ full: false, order: ['a', 'b2'], segments: [{ id: 'b2', text: 'Zwei!' }] });
      r.resolve([]);
      await flush();
      // Nothing new: nothing sent.
      r.session.schedule('now');
      await flush();
      expect(r.sent).toHaveLength(2);
    });

    it('keeps one request in flight and sends the newest text after it', async () => {
      const r = rig([seg('a', 'Eins')]);
      r.session.schedule('now');
      await flush();
      r.segments = [seg('a2', 'Eins zwei')];
      r.session.schedule('now');
      r.segments = [seg('a3', 'Eins zwei drei')];
      r.session.schedule('now');
      await vi.advanceTimersByTimeAsync(5000);
      expect(r.sent).toHaveLength(1);
      r.resolve([]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(r.sent).toHaveLength(2);
      expect(r.sent[1].segments).toEqual([{ id: 'a3', text: 'Eins zwei drei' }]);
    });

    it('keeps answers per paragraph and drops those of paragraphs that are gone', async () => {
      const r = rig([seg('a', 'teh cat'), seg('b', 'a dog')]);
      r.session.schedule('now');
      await flush();
      r.resolve([{ segmentId: 'a', offset: 0, length: 3, kind: 'spelling', message: 'Typo', replacements: ['the'] }]);
      await flush();
      expect(r.session.issuesFor(r.segments)).toHaveLength(1);
      r.segments = [seg('b', 'a dog')];
      expect(r.session.issuesFor(r.segments)).toHaveLength(0);
    });

    it('drops an answer for an older or unknown revision', async () => {
      const r = rig([seg('a', 'teh cat')]);
      const first = r.session.checkText()!;
      const second = r.session.checkText()!;
      const typo = [{ segmentId: 'a', offset: 0, length: 3, kind: 'spelling', message: 'Typo' }];
      expect(r.session.apply(second.revision, typo)).toBe(1);
      expect(r.session.apply(first.revision, typo)).toBe(0);
      expect(r.session.apply('made-up', typo)).toBe(0);
    });

    it('marks the checker unavailable on a timeout and leaves it alone for a while', async () => {
      const r = rig([seg('a', 'Eins')], { timeoutMs: 1000 });
      r.session.schedule('now');
      await vi.advanceTimersByTimeAsync(1001);
      expect(r.session.status).toBe('unavailable');
      r.segments = [seg('b', 'Zwei')];
      r.session.schedule('now');
      await vi.advanceTimersByTimeAsync(RETRY_AFTER_FAILURE_MS - 2000);
      expect(r.sent).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(2000);
      expect(r.sent).toHaveLength(2);
      // The failed request was full, so the retry is full too.
      expect(r.sent[1].full).toBe(true);
    });

    it('pauses for as long as a rate-limited checker asks', async () => {
      const r = rig([seg('a', 'Eins')]);
      r.session.schedule('now');
      await flush();
      r.resolve({ status: 'paused', retryAfterMs: 10_000, message: 'Too many requests' });
      await flush();
      expect(r.session.status).toBe('paused');
      expect(r.session.message).toBe('Too many requests');
      r.session.schedule('now');
      await vi.advanceTimersByTimeAsync(9000);
      expect(r.sent).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1100);
      expect(r.sent).toHaveLength(2);
    });

    it('splits a long draft into requests of at most maxChars', async () => {
      const r = rig([seg('a', 'x'.repeat(10)), seg('b', 'y'.repeat(10)), seg('c', 'z'.repeat(10))], { maxChars: 15 });
      r.session.schedule('now');
      await flush();
      expect(r.sent[0].segments.map((s) => s.id)).toEqual(['a']);
      r.resolve([]);
      await flush();
      expect(r.sent[1].segments.map((s) => s.id)).toEqual(['b']);
      r.resolve([]);
      await flush();
      expect(r.sent[2].segments.map((s) => s.id)).toEqual(['c']);
    });

    it('sends nothing and forgets its answers while not allowed', async () => {
      const r = rig([seg('a', 'teh')]);
      r.session.schedule('now');
      await flush();
      r.resolve([{ segmentId: 'a', offset: 0, length: 3, kind: 'spelling', message: 'Typo' }]);
      await flush();
      r.allowed = false;
      r.segments = [seg('b', 'new text')];
      r.session.schedule('now');
      await flush();
      await r.session.run();
      expect(r.sent).toHaveLength(1);
      expect(r.session.annotations.size).toBe(0);
      expect(r.session.status).toBe('off');
    });

    it('drops an answer that lands after checking was switched off', async () => {
      const r = rig([seg('a', 'teh')]);
      r.session.schedule('now');
      await flush();
      r.allowed = false;
      r.resolve([{ segmentId: 'a', offset: 0, length: 3, kind: 'spelling', message: 'Typo' }]);
      await flush();
      expect(r.session.annotations.size).toBe(0);
    });

    it('checks everything again after it was switched off and on', async () => {
      const r = rig([seg('a', 'teh')]);
      const off = async () => { r.allowed = false; r.session.clear(); await flush(); };
      const on = async () => { r.allowed = true; r.session.schedule('now'); await flush(); };
      const typo = [{ segmentId: 'a', offset: 0, length: 3, kind: 'spelling', message: 'Typo' }];
      await on();
      // The answer comes while it is off: not used, so not checked either.
      await off();
      r.resolve(typo);
      await flush();
      await on();
      expect(r.sent).toHaveLength(2);
      r.resolve(typo);
      await flush();
      expect(r.session.annotations.get('a')).toHaveLength(1);
      await off();
      await on();
      expect(r.sent).toHaveLength(3);
    });

    it('sends everything again after a recheck', async () => {
      const r = rig([seg('a', 'Eins')]);
      r.session.schedule('now');
      await flush();
      r.resolve([]);
      await flush();
      r.spec = spec({ epoch: 2 });
      r.session.schedule('now');
      await flush();
      expect(r.sent[1]).toMatchObject({ full: true, segments: [{ id: 'a', text: 'Eins' }] });
    });

    it('logs a check that threw and keeps checking', async () => {
      const r = rig([seg('a', 'Eins')]);
      const good = r.segments;
      let calls = 0;
      Object.defineProperty(r, 'segments', { get: () => { calls++; if (calls === 1) throw new Error('boom'); return good; } });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      r.session.schedule('now');
      await flush();
      expect(r.sent).toHaveLength(0);
      expect(warn).toHaveBeenCalledWith('[proofreading] check failed', expect.any(Error));
      r.session.schedule('now');
      await flush();
      expect(r.sent).toHaveLength(1);
      warn.mockRestore();
    });

    it('keeps to the rate per minute', async () => {
      const r = rig([seg('a0', '0')], { maxPerMinute: 2 });
      for (let i = 1; i <= 3; i++) {
        r.session.schedule('now');
        await flush();
        r.resolve([]);
        await flush();
        r.segments = [seg(`a${i}`, String(i))];
      }
      expect(r.sent).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(r.sent).toHaveLength(3);
    });
  });
});

describe('the composer proofreader', () => {
  const spec = (pluginId: string, over: Partial<CheckerSpec> = {}): CheckerSpec => ({
    pluginId, pluginName: pluginId, id: 'check', label: pluginId.toUpperCase(), kinds: ['spelling', 'grammar'],
    debounceMs: 800, languages: [], mode: 'typing', warnBeforeSend: false, epoch: 1, order: 0, ...over,
  });

  const policy = (over: Partial<PolicyView> = {}): PolicyView => ({ restrictions: {}, defaults: {}, settled: true, ...over });

  interface Rig {
    p: ComposerProofreader;
    sent: { plugin: string; request: CheckRequest }[];
    actions: unknown[];
    checkers: CheckerSpec[];
    policy: PolicyView;
    user: { proofreading: boolean; proofreadingPlugins: Record<string, boolean> };
    protection: Protection;
    composerOn: boolean;
    segments: Segment[];
    answers: Map<string, unknown>;
  }

  function rig(checkers: CheckerSpec[], over: Partial<Pick<Rig, 'policy' | 'user' | 'protection' | 'composerOn'>> = {}): Rig {
    const r = {
      sent: [], actions: [], checkers,
      policy: policy(), user: { proofreading: true, proofreadingPlugins: {} },
      protection: { protected: false }, composerOn: true,
      segments: [{ id: 's1', text: 'Ich habe dem Brief geschrieben', start: 1 }],
      answers: new Map(),
      ...over,
    } as unknown as Rig;
    r.p = new ComposerProofreader({
      composerId: 'c1',
      checkers: () => r.checkers,
      readSegments: () => r.segments,
      language: () => 'auto',
      access: (pluginId) => checkerAccess(r.policy, r.user, pluginId),
      protection: () => r.protection,
      composerOn: () => r.composerOn,
      send: async (s, request) => { r.sent.push({ plugin: s.pluginId, request }); return r.answers.get(s.pluginId) ?? []; },
      action: async (_s, payload) => { r.actions.push(payload); },
      onChange: () => {},
      openedAt: Date.now() - OPEN_GRACE_MS,
    });
    return r;
  }

  const dem = { segmentId: 's1', offset: 9, length: 3, kind: 'grammar', message: 'den?', replacements: ['den'] };
  const settle = () => vi.advanceTimersByTimeAsync(10);

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  describe('ComposerProofreader: when text goes out', () => {
    it('sends to a checker the user turned on', async () => {
      const r = rig([spec('lt')]);
      await settle();
      expect(r.sent.map((s) => s.plugin)).toEqual(['lt']);
    });

    it('sends nothing while proofreading is off for the user', async () => {
      const r = rig([spec('lt')], { user: { proofreading: false, proofreadingPlugins: {} } });
      r.p.edited('now');
      await settle();
      expect(r.sent).toHaveLength(0);
    });

    it('sends nothing to a plugin the user turned off, even with proofreading on', async () => {
      const r = rig([spec('lt'), spec('ai', { order: 1 })], { user: { proofreading: true, proofreadingPlugins: { ai: false } } });
      await settle();
      expect(r.sent.map((s) => s.plugin)).toEqual(['lt']);
    });

    it('sends nothing when switched off in this composer, unless the admin requires it', async () => {
      const r = rig([spec('lt')], { composerOn: false });
      await settle();
      expect(r.sent).toHaveLength(0);
      r.policy = policy({ restrictions: { proofreading: { locked: true, value: true } } });
      r.p.gateChanged();
      await settle();
      expect(r.sent).toHaveLength(1);
    });

    it('sends nothing for a signed or encrypted message, also when the admin requires checking', async () => {
      const r = rig([spec('lt')], {
        protection: { protected: true, reason: 'encrypt', pluginName: 'S/MIME' },
        policy: policy({ restrictions: { proofreading: { locked: true, value: true } } }),
      });
      r.p.edited('now');
      await settle();
      expect(r.sent).toHaveLength(0);
      expect(r.p.status()).toMatchObject({ on: true, forced: true, paused: { reason: 'encrypt' }, count: 0 });
    });

    it('drops what it had the moment the message becomes protected', async () => {
      const r = rig([spec('lt')]);
      r.answers.set('lt', [dem]);
      await settle();
      expect(r.p.issues()).toHaveLength(1);
      r.protection = { protected: true, reason: 'sign', pluginName: 'S/MIME' };
      r.p.gateChanged();
      expect(r.p.issues()).toHaveLength(0);
      expect(r.p.sessionOf({ pluginId: 'lt', id: 'check' })!.annotations.size).toBe(0);
    });

    it('sends nothing until the policy is known, and nothing when the admin locked it off', async () => {
      const r = rig([spec('lt')], { policy: policy({ settled: false }) });
      await settle();
      expect(r.sent).toHaveLength(0);
      r.policy = policy({ restrictions: { proofreading: { locked: true, value: false, hidden: true } } });
      r.p.gateChanged();
      await settle();
      expect(r.sent).toHaveLength(0);
      expect(r.p.status()).toMatchObject({ lockedOff: true, available: false });
    });

    it('waits a moment after the composer opens', async () => {
      const sent: string[] = [];
      const p = new ComposerProofreader({
        composerId: 'c1', checkers: () => [spec('lt')],
        readSegments: () => [{ id: 's', text: 'Hallo', start: 1 }], language: () => 'auto',
        access: () => ({ on: true, forced: false, lockedOff: false, hidden: false }),
        protection: () => ({ protected: false }), composerOn: () => true,
        send: async (s) => { sent.push(s.pluginId); return []; }, action: async () => {}, onChange: () => {},
      });
      p.edited('now');
      await vi.advanceTimersByTimeAsync(OPEN_GRACE_MS - 100);
      expect(sent).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(200);
      expect(sent).toHaveLength(1);
      p.dispose();
    });
  });

  describe('ComposerProofreader: issues', () => {
    it('places issues at document positions and shows one per spot when checkers overlap', async () => {
      const r = rig([spec('lt'), spec('ai', { order: 1, label: 'AI' })]);
      r.answers.set('lt', [dem]);
      r.answers.set('ai', [{ ...dem, offset: 9, length: 9, kind: 'grammar', message: 'Rewrite' }]);
      await settle();
      const issues = r.p.issues();
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({ pluginId: 'lt', from: 10, to: 13, annotation: { text: 'dem' } });
      expect(issues[0].alternatives.map((a) => a.pluginId)).toEqual(['ai']);
    });

    it('hides a dismissed issue and tells its checker', async () => {
      const r = rig([spec('lt')]);
      r.answers.set('lt', [dem, { segmentId: 's1', offset: 0, length: 3, kind: 'spelling', message: 'x', ruleId: 'R1' }]);
      await settle();
      const [first] = r.p.issues();
      r.p.dismiss(first, 'disable-rule');
      await settle();
      expect(r.p.issues().map((i) => i.annotation.text)).toEqual(['dem']);
      expect(r.actions).toEqual([{ composerId: expect.stringMatching(/^chk-/), action: 'disable-rule', annotation: expect.objectContaining({ text: 'Ich', ruleId: 'R1' }) }]);
    });

    it('turns the browser spell check off only while a spelling checker works here', async () => {
      const r = rig([spec('lt')]);
      await settle();
      expect(r.p.browserSpellcheck()).toBe(false);
      r.composerOn = false;
      r.p.gateChanged();
      expect(r.p.browserSpellcheck()).toBe(true);
      const grammarOnly = rig([spec('g', { kinds: ['grammar'] })]);
      await settle();
      expect(grammarOnly.p.browserSpellcheck()).toBe(true);
    });

    it('turns the browser spell check back on when the checker fails', async () => {
      const r = rig([spec('lt')]);
      r.answers.set('lt', { status: 'unavailable', message: 'down' });
      await settle();
      expect(r.p.status().trouble).toMatchObject({ label: 'LT', status: 'unavailable' });
      expect(r.p.browserSpellcheck()).toBe(true);
    });

    it('lists issues for the send warning only for checkers that asked', async () => {
      const r = rig([spec('lt', { warnBeforeSend: true }), spec('ai', { order: 1 })]);
      r.answers.set('lt', [dem]);
      r.answers.set('ai', [{ segmentId: 's1', offset: 0, length: 3, kind: 'spelling', message: 'x' }]);
      await settle();
      expect(r.p.issuesForSendWarning().map((i) => i.pluginId)).toEqual(['lt']);
    });
  });

  describe('checkerAccess', () => {
    const user = (proofreading: boolean, plugins: Record<string, boolean> = {}) => ({ proofreading, proofreadingPlugins: plugins });

    it('follows the user without locks', () => {
      expect(checkerAccess(policy(), user(true), 'lt')).toMatchObject({ on: true, forced: false });
      expect(checkerAccess(policy(), user(false), 'lt')).toMatchObject({ on: false, forced: false });
      expect(checkerAccess(policy(), user(false, { lt: true }), 'lt').on).toBe(true);
      expect(checkerAccess(policy({ defaults: { 'proofreading.lt': true } }), user(false), 'lt').on).toBe(true);
    });

    it('a lock beats whatever the user stored', () => {
      const forced = policy({ restrictions: { proofreading: { locked: true, value: true } } });
      expect(checkerAccess(forced, user(false, { lt: false }), 'lt')).toMatchObject({ on: true, forced: true });
      const off = policy({ restrictions: { proofreading: { locked: true, value: false } } });
      expect(checkerAccess(off, user(true, { lt: true }), 'lt')).toMatchObject({ on: false, lockedOff: true });
    });

    it('locks one plugin on or off', () => {
      const one = policy({ restrictions: { 'proofreading.lt': { locked: true, value: true } } });
      expect(checkerAccess(one, user(false), 'lt')).toMatchObject({ on: true, forced: true });
      expect(checkerAccess(one, user(false), 'ai')).toMatchObject({ on: false, forced: false });
      const offOne = policy({ restrictions: { proofreading: { locked: true, value: true }, 'proofreading.ai': { locked: true, value: false } } });
      expect(checkerAccess(offOne, user(true), 'ai')).toMatchObject({ on: false, lockedOff: true });
      expect(checkerAccess(offOne, user(true), 'lt')).toMatchObject({ on: true, forced: true });
    });

    it('a lock off on the setting wins over a plugin forced on', () => {
      const both = policy({ restrictions: { proofreading: { locked: true, value: false }, 'proofreading.lt': { locked: true, value: true } } });
      expect(checkerAccess(both, user(true), 'lt')).toMatchObject({ on: false, lockedOff: true });
    });
  });

  describe('draftProtection', () => {
    const plugin = (id: string, permissions: string[]) => ({ id, name: id.toUpperCase(), permissions } as unknown as InstalledPlugin);
    const action = (pluginId: string, id: string, checked: boolean, protects?: 'sign' | 'encrypt') =>
      ({ pluginId, pluginName: pluginId.toUpperCase(), id, label: id, checked, ...(protects ? { protects } : {}) }) as RegisteredAction;

    it('is protected while a sign or encrypt entry is ticked', () => {
      const smime = plugin('smime', ['crypto:full']);
      expect(draftProtection([action('smime', 'sign', false), action('smime', 'encrypt', false)], [smime])).toEqual({ protected: false });
      expect(draftProtection([action('smime', 'sign', true), action('smime', 'encrypt', false)], [smime])).toMatchObject({ protected: true, reason: 'sign' });
      expect(draftProtection([action('x', 'secure', true, 'encrypt')], [smime, plugin('x', ['crypto:full'])])).toMatchObject({ protected: true, reason: 'encrypt' });
    });

    it('does not take an entry named "sign" from a plugin that cannot sign', () => {
      expect(draftProtection([action('poll', 'sign', true)], [plugin('poll', ['compose:read'])])).toEqual({ protected: false });
    });

    it('pauses everything while a signing plugin runs that does not say what it does', () => {
      expect(draftProtection([], [plugin('openpgp', ['crypto:full'])])).toMatchObject({ protected: true, reason: 'unknown', pluginName: 'OPENPGP' });
    });
  });
});

describe('the fixes from the reviews of #1397', () => {
  // What the security and accessibility reviews of #1397 found, each fixed.

  const SEGS = new Map([['s1', 'Ich habe dem Brief geschrieben.']]);
  const ann = (replacements: string[], message = 'Use den') => ({ segmentId: 's1', offset: 9, length: 3, kind: 'grammar', message, replacements });

  describe('what a checker may put into the message', () => {
    it('only text a user could type: no zero-width, bidi, line or paragraph separators, no C1 controls', () => {
      const bad = ['de\u200Bn', 'd\u202Een', 'den\u2028', 'den\u2029', 'den\u0085', 'de\uFEFFn', 'den\u2066'];
      const [a] = validateAnnotations([ann([...bad, 'den'])], SEGS, ['grammar']).annotations;
      expect(a.replacements).toEqual(['den']);
    });

    it('shows no bidi overrides in the message', () => {
      const [a] = validateAnnotations([ann(['den'], 'Use \u202Enot\u202C den')], SEGS, ['grammar']).annotations;
      expect(a.message).toBe('Use not den');
    });

    it('never cuts a long message in the middle of a character', () => {
      const [a] = validateAnnotations([ann(['den'], `${'x'.repeat(498)}😀😀`)], SEGS, ['grammar']).annotations;
      expect(a.message.endsWith('…')).toBe(true);
      const beforeEllipsis = a.message.charCodeAt(a.message.length - 2);
      expect(beforeEllipsis >= 0xd800 && beforeEllipsis <= 0xdbff).toBe(false);
    });

    it('stops looking at a flood of annotations once it has enough', () => {
      const many = Array.from({ length: 5000 }, () => ann(['den']));
      const { annotations, dropped } = validateAnnotations(many, SEGS, ['grammar'], 10);
      expect(annotations).toHaveLength(10);
      expect(dropped).toBe(4990);
    });
  });

  describe('a checker never learns the composer id', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('gets a name for the composer of its own, the same in requests and actions', async () => {
      const sent: CheckRequest[] = [];
      const actions: { composerId: string }[] = [];
      const spec: CheckerSpec = {
        pluginId: 'lt', pluginName: 'LanguageTool', id: 'c', label: 'Checker', kinds: ['grammar'], debounceMs: 300,
        languages: [], mode: 'typing', warnBeforeSend: false, epoch: 1, order: 0,
      };
      const p = new ComposerProofreader({
        composerId: 'real-composer-id', checkers: () => [spec],
        readSegments: () => [{ id: 's1', text: 'Ich habe dem Brief geschrieben.', start: 1 }], language: () => 'auto',
        access: () => ({ on: true, forced: false, lockedOff: false, hidden: false }),
        protection: () => ({ protected: false }), composerOn: () => true,
        send: async (_s, r) => { sent.push(r); return [ann(['den'])]; },
        action: async (_s, payload) => { actions.push(payload as { composerId: string }); },
        onChange: () => {}, openedAt: Date.now() - OPEN_GRACE_MS,
      });
      await vi.advanceTimersByTimeAsync(10);
      p.dismiss(p.issues()[0], 'ignore');
      expect(sent[0].composerId).not.toBe('real-composer-id');
      expect(sent[0].composerId).toMatch(/^chk-/);
      expect(actions[0].composerId).toBe(sent[0].composerId);
      // Its notices name the plugin as installed, not the label it chose.
      expect(p.status().activePlugins).toEqual([{ pluginId: 'lt', label: 'LanguageTool' }]);
      p.dispose();
    });
  });

  describe('protection while plugins start', () => {
    const plugin = (id: string, permissions: string[]) => ({ id, name: id, permissions } as unknown as InstalledPlugin);
    it('pauses while a plugin that can sign is turned on but not running yet', () => {
      expect(draftProtection([], [], [plugin('smime', ['crypto:full'])])).toMatchObject({ protected: true, reason: 'unknown' });
      expect(draftProtection([], [], [plugin('gravatar', ['http:fetch'])])).toEqual({ protected: false });
    });
  });

  describe('next and previous issue keys', () => {
    const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', { ctrlKey: true, ...init });
    it('follow the character, so other layouts keep their own Ctrl keys', () => {
      expect(issueNavigationKey(key({ key: "'", code: 'Quote' }))).toBe(1);
      expect(issueNavigationKey(key({ key: ';', code: 'Semicolon' }))).toBe(-1);
      // Dvorak: the ;-position types "s", the '-position "-": Ctrl+S and Ctrl+- stay the browser's.
      expect(issueNavigationKey(key({ key: 's', code: 'Semicolon' }))).toBeNull();
      expect(issueNavigationKey(key({ key: '-', code: 'Quote' }))).toBeNull();
      // German: Ä and Ö, where the US keyboard has ' and ;.
      expect(issueNavigationKey(key({ key: 'ä', code: 'Quote' }))).toBe(1);
      expect(issueNavigationKey(key({ key: 'ö', code: 'Semicolon' }))).toBe(-1);
      expect(issueNavigationKey(new KeyboardEvent('keydown', { key: "'" }))).toBeNull();
    });
  });
});

describe('the text of a draft as segments', () => {
  // The composer's paragraph carries the signature markers.
  const StyledParagraph = Paragraph.extend({
    addAttributes() {
      return { ...this.parent?.(), ...styledBlockAttributes };
    },
  });
  // The composer's image is an inline leaf named "image".
  const InlineImage = Node.create({
    name: 'image',
    group: 'inline',
    inline: true,
    atom: true,
    addAttributes: () => ({ src: { default: null } }),
    parseHTML: () => [{ tag: 'img[src]' }],
    renderHTML: ({ HTMLAttributes }) => ['img', HTMLAttributes],
  });

  const editors: Editor[] = [];
  afterEach(() => { while (editors.length) editors.pop()!.destroy(); });

  function editorWith(content: JSONContent[]): Editor {
    const editor = new Editor({
      element: document.createElement('div'),
      extensions: [
        StarterKit.configure({ paragraph: false, link: false, underline: false }),
        StyledParagraph, Table, TableRow, TableHeader, TableCell,
        QuotedHtml, SignatureBlock, MentionChip, InlineImage,
      ],
      content: { type: 'doc', content },
    });
    editors.push(editor);
    return editor;
  }

  const p = (...parts: (string | JSONContent)[]): JSONContent => ({
    type: 'paragraph',
    content: parts.filter((x) => x !== '').map((x) => (typeof x === 'string' ? { type: 'text', text: x } : x)),
  });
  const marker = (kind: string, text = ''): JSONContent => ({ type: 'paragraph', attrs: { 'data-signature-block': kind }, content: text ? [{ type: 'text', text }] : [] });
  const chip = (label: string) => ({ type: 'mentionChip', attrs: { label, email: `${label}@example.org` } });
  const img = { type: 'image', attrs: { src: 'cid:1' } };
  const br = { type: 'hardBreak' };

  /** Non-empty lines, the way readOwnContent's text and the segments must agree. */
  const lines = (text: string) => text.split('\n').map((l) => l.split(OBJECT_CHAR).join('')).filter((l) => l.trim());

  describe('richSegments', () => {
    it('leaves out the quote and the reply header above it', () => {
      const editor = editorWith([
        p('Ich habe gestern dem Brief geschrieben.'),
        p(),
        p('Am Montag schrieb Bob:'),
        { type: 'quotedHtml', attrs: { html: '<p>Alter Text mit Fehlern</p>' } },
      ]);
      const segs = richSegments(editor.state.doc, { replyLike: true });
      expect(segs.map((s) => s.text)).toEqual(['Ich habe gestern dem Brief geschrieben.']);
      expect(lines(segmentsAsText(segs))).toEqual(lines(readOwnContent(editor, { replyLike: true }).text));
    });

    it('leaves out the signature, as an atom and as unlocked paragraphs', () => {
      const atom = editorWith([p('Hello Anna'), marker('separator', '-- '), { type: 'signatureBlock', attrs: { html: '<p>Bob Smiht</p>' } }]);
      expect(richSegments(atom.state.doc).map((s) => s.text)).toEqual(['Hello Anna']);
      const unlocked = editorWith([p('Hello Anna'), marker('start'), p('Bob Smiht'), p('Sales'), marker('end')]);
      expect(richSegments(unlocked.state.doc).map((s) => s.text)).toEqual(['Hello Anna']);
    });

    it('leaves out a forwarded message', () => {
      const editor = editorWith([p('See below.'), p('---------- Forwarded message ----------'), p('From: Bob')]);
      expect(richSegments(editor.state.doc, { forwardedSeparator: '---------- Forwarded message ----------' }).map((s) => s.text)).toEqual(['See below.']);
    });

    it('puts one character per position, so offsets map straight to the document', () => {
      const editor = editorWith([p('Hi ', chip('Anna'), ', see ', img, ' teh pic', br, 'and 👋 café')]);
      const [seg] = richSegments(editor.state.doc);
      expect(seg.text).toBe(`Hi ${OBJECT_CHAR}, see ${OBJECT_CHAR} teh pic\nand 👋 café`);
      for (const word of ['teh', '👋', 'café', 'see']) {
        const offset = seg.text.indexOf(word);
        expect(editor.state.doc.textBetween(seg.start + offset, seg.start + offset + word.length)).toBe(word);
      }
      // Same text as readOwnContent, less the objects.
      expect(lines(segmentsAsText([seg]))).toEqual(lines(readOwnContent(editor).text));
    });

    it('keeps combining marks and right-to-left text as they are', () => {
      const decomposed = 'cafe\u0301 au lait';
      const arabic = 'مرحبا بالعالم';
      const editor = editorWith([p(decomposed), p(arabic)]);
      const segs = richSegments(editor.state.doc);
      expect(segs.map((s) => s.text)).toEqual([decomposed, arabic]);
      const at = decomposed.indexOf('au');
      expect(editor.state.doc.textBetween(segs[0].start + at, segs[0].start + at + 2)).toBe('au');
      const word = 'بالعالم';
      const o = arabic.indexOf(word);
      expect(editor.state.doc.textBetween(segs[1].start + o, segs[1].start + o + word.length)).toBe(word);
    });

    it('gives a segment per list item, heading and table cell, and skips empty lines and code', () => {
      const editor = editorWith([
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Agenda' }] },
        { type: 'bulletList', content: [
          { type: 'listItem', content: [p('First pont')] },
          { type: 'listItem', content: [p('Second')] },
        ] },
        p(),
        { type: 'table', content: [{ type: 'tableRow', content: [
          { type: 'tableCell', content: [p('Cel one')] },
          { type: 'tableCell', content: [p('Cell two')] },
        ] }] },
        { type: 'codeBlock', content: [{ type: 'text', text: 'const x = teh;' }] },
        p('Bye'),
      ]);
      const segs = richSegments(editor.state.doc);
      expect(segs.map((s) => s.text)).toEqual(['Agenda', 'First pont', 'Second', 'Cel one', 'Cell two', 'Bye']);
      for (const s of segs) expect(editor.state.doc.textBetween(s.start, s.start + s.text.length)).toBe(s.text);
    });

    it('keeps the id of a paragraph that did not change, and gives a changed one a new id', () => {
      const editor = editorWith([p('Same line'), p('Same line'), p('Other line')]);
      const before = richSegments(editor.state.doc);
      expect(new Set(before.map((s) => s.id)).size).toBe(3);
      // Type into the last paragraph.
      editor.view.dispatch(editor.state.tr.insertText('!', before[2].start + before[2].text.length));
      const after = richSegments(editor.state.doc);
      expect(after[0].id).toBe(before[0].id);
      expect(after[1].id).toBe(before[1].id);
      expect(after[2].id).not.toBe(before[2].id);
    });
  });

  describe('plainSegments', () => {
    it('cuts the own text at blank lines, without signature and quote', () => {
      const body = 'Hallo Anna,\n\nich habe gestern dem Brief\ngeschrieben.\n\nAm Montag schrieb Bob:\n> alter Text\n\n-- \nBob';
      const segs = plainSegments(body, { replyLike: true, signature: 'Bob' });
      expect(segs.map((s) => s.text)).toEqual(['Hallo Anna,', 'ich habe gestern dem Brief\ngeschrieben.']);
      for (const s of segs) expect(body.slice(s.start, s.start + s.text.length)).toBe(s.text);
    });

    it('maps offsets into the textarea value with emoji', () => {
      const body = '  👋 Grüße, teh team\n\n-- \nSig';
      const [seg] = plainSegments(body);
      const o = seg.text.indexOf('teh');
      expect(body.slice(seg.start + o, seg.start + o + 3)).toBe('teh');
    });
  });
});
