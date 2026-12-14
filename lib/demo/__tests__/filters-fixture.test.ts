// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseScript } from '@/lib/sieve/parser';
import { createDemoSieveContent } from '../fixtures/filters';
import { createDemoMailboxes } from '../fixtures/mailboxes';

// The demo's filter page stands for what a person sees after making rules
// here: rules of their own that they can switch and edit, and one from
// another client that Bulwark leaves alone. A hand-written script made every
// rule read "Made in another app".

describe('demo filter rules', () => {
  const script = createDemoSieveContent()['demo-sieve-blob-1'];
  const { rules } = parseScript(script);
  const own = rules.filter((r) => !r.origin || r.origin === 'bulwark');
  const foreign = rules.filter((r) => r.origin === 'external' || r.origin === 'opaque');

  it('are mostly the person’s own, with one from another client', () => {
    expect(own.map((r) => r.name)).toEqual([
      'Receipts and invoices',
      'Travel confirmations',
      'From alice.johnson@meridianlabs.example → Star message',
      'Beacon mail gets its tag',
    ]);
    expect(foreign).toHaveLength(1);
    expect(foreign[0].rawBlock).toContain('fileinto "Newsletters"');
  });

  it('every own rule has conditions and actions, so the list can say it as a sentence', () => {
    for (const rule of own) {
      expect(rule.conditions.length, rule.name).toBeGreaterThan(0);
      expect(rule.actions.length, rule.name).toBeGreaterThan(0);
      expect(rule.enabled, rule.name).toBe(true);
    }
  });

  it('move mail into folders the demo has', () => {
    const folders = new Set(createDemoMailboxes().map((m) => m.name));
    const targets = own.flatMap((r) => r.actions).filter((a) => a.type === 'move').map((a) => a.value);
    expect(targets).toEqual(['Receipts', 'Travel']);
    for (const target of targets) expect(folders.has(target!), target).toBe(true);
    expect(folders.has('Newsletters')).toBe(true);
  });
});
