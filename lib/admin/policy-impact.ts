import type { SettingsPolicy } from './types';
import { matchingScopes, sanitizeScopes } from './policy-scopes';
import { simulatePolicy, simulationTarget } from './policy-simulation';

export const MAX_SAMPLE_LENGTH = 512 * 1024;
export const MAX_SAMPLE_USERS = 5000;

export type Impact =
  | { error: 'limit' | 'invalid' | 'duplicate' | 'empty'; line?: number }
  | { total: number; affected: number };

export async function estimateImpact(
  current: SettingsPolicy, proposed: SettingsPolicy, input: string,
  signal: AbortSignal, progress: (done: number, total: number) => void,
): Promise<Impact> {
  if (input.length > MAX_SAMPLE_LENGTH || new TextEncoder().encode(input).length > MAX_SAMPLE_LENGTH) {
    return { error: 'limit' };
  }
  const lines = input.trimEnd().split(/\r?\n/);
  if (lines.length > MAX_SAMPLE_USERS) return { error: 'limit' };
  const scopes = [current, proposed].map(policy => sanitizeScopes(policy.scopes));
  const seen = new Set<string>();
  const cache = new Map<string, boolean>();
  let affected = 0;
  let lastYield = performance.now();
  for (const [index, raw] of lines.entries()) {
    signal.throwIfAborted();
    if (performance.now() - lastYield >= 12) {
      progress(index, lines.length);
      await new Promise(resolve => setTimeout(resolve, 0));
      signal.throwIfAborted();
      lastYield = performance.now();
    }
    if (!raw.trim()) continue;
    const line = index + 1;
    if (raw.length > 4096) return { error: 'invalid', line };
    const [address, ...groups] = raw.trim().split(/[\s,;]+/);
    const target = simulationTarget(address, groups.join(' '));
    const subject = target.subject;
    if (!subject || target.kind !== 'user' || target.invalid.length) return { error: 'invalid', line };
    if (seen.has(subject.email)) return { error: 'duplicate', line };
    seen.add(subject.email);
    // The production resolver only uses the subject to choose ordered scopes.
    // Reuse a result only when BOTH policies have the same matches as before.
    const key = JSON.stringify(scopes.map(list => matchingScopes(list, subject).map(scope => scope.id)));
    let changed = cache.get(key);
    if (changed === undefined) {
      changed = simulatePolicy(current, proposed, target).changedCount > 0;
      if (cache.size < 512) cache.set(key, changed);
    }
    if (changed) affected++;
  }
  return seen.size ? { total: seen.size, affected } : { error: 'empty' };
}
