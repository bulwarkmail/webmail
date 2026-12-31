// The tags an admin sets (`defaults.emailKeywords`, #1612), and whether people
// have their own. Apart from settings-policy, which brings all settings along:
// everything that shows a tag needs this.

import { isRecord } from '@/lib/is-record';
import { MAX_KEYWORD_LABEL_LENGTH, isValidKeywordDefinitionId } from '@/lib/keyword-nesting';
import { usePolicyStore } from './policy-store';
import { KEYWORD_PALETTE, type KeywordDefinition } from './settings-keywords';

/** The most tags a `defaults.emailKeywords` list may hold. */
const MAX_POLICY_KEYWORDS = 50;

/**
 * A `defaults.emailKeywords` value (#1612), reduced to the id, label and
 * colour of each tag, or null when it isn't one: at most 50 tags, each with
 * a valid label id (unique without case, as servers fold keywords), a name
 * and a palette colour. An empty list is valid.
 */
export function policyKeywordList(value: unknown): KeywordDefinition[] | null {
  if (!Array.isArray(value) || value.length > MAX_POLICY_KEYWORDS) return null;
  const seen = new Set<string>();
  const out: KeywordDefinition[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    const { id, label, color } = entry;
    if (typeof id !== 'string' || !isValidKeywordDefinitionId(id) || seen.has(id.toLowerCase())) return null;
    if (typeof label !== 'string' || label.trim().length === 0 || label.length > MAX_KEYWORD_LABEL_LENGTH) return null;
    if (typeof color !== 'string' || !Object.hasOwn(KEYWORD_PALETTE, color)) return null;
    seen.add(id.toLowerCase());
    out.push({ id, label: label.trim(), color });
  }
  return out;
}

/** Whether people have tags of their own; else everyone sees the admin's list. */
export function ownTagsAllowed(state = usePolicyStore.getState()): boolean {
  return state.isFeatureEnabled('customKeywordsEnabled') && !state.isSettingLocked('emailKeywords');
}

/** Same tag: id, name and colour. */
function sameKeywordEntry(a: unknown, b: unknown): boolean {
  return isRecord(a) && isRecord(b) && a.id === b.id && a.label === b.label && a.color === b.color;
}

/** Equal values, lists compared entry by entry (tags by id, name and colour). */
export function sameSettingValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length
    && a.every((entry, i) => entry === b[i] || sameKeywordEntry(entry, b[i]));
}
