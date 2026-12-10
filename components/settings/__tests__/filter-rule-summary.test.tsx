import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { RuleSummary } from '../filter-settings';
import type { FilterRule } from '@/lib/jmap/sieve-types';

// ui-pass settings-03: the list says each rule as one line a person can
// read, which mail, an arrow, what happens. Keys as text, except one a
// locale leaves empty: Mongolian has no words of its own for "starts with".
vi.mock('next-intl', () => {
  const t = (key: string, values?: Record<string, unknown>) => (key === 'comparators.starts_with'
    ? ''
    : values?.count !== undefined ? `${key}:${values.count}` : key);
  return { useTranslations: () => t, useLocale: () => 'en' };
});

const rule = (overrides: Partial<FilterRule>): FilterRule => ({
  id: 'r1',
  name: 'Rule',
  enabled: true,
  matchType: 'all',
  conditions: [],
  actions: [],
  stopProcessing: false,
  ...overrides,
});

const line = (r: FilterRule) => render(<RuleSummary rule={r} />).container.textContent;

describe('filter rule summary', () => {
  it('names the values without quotes, the last one after "or", and the folder by its own name', () => {
    expect(line(rule({
      conditions: [{ field: 'from', comparator: 'contains', value: ['autoscout24.com', 'gebrauchtwagen.expert', 'webmobil24.com'] }],
      actions: [{ type: 'move', value: 'INBOX/Boersen' }],
    }))).toBe('condition_fields.from autoscout24.com, gebrauchtwagen.expert or webmobil24.com  action_types.move Boersen');
  });

  it('shortens a long list of values', () => {
    expect(line(rule({
      conditions: [{ field: 'from', comparator: 'address_is', value: ['a@x.test', 'b@x.test', 'c@x.test', 'd@x.test', 'e@x.test'] }],
      actions: [{ type: 'star' }],
    }))).toBe('condition_fields.from a@x.test, b@x.test, c@x.test and_more:2  action_types.star');
  });

  it('joins conditions with "and" or "or" as the rule matches, and says the comparison where it counts', () => {
    expect(line(rule({
      matchType: 'any',
      conditions: [
        { field: 'subject', comparator: 'not_contains', value: 'Re:' },
        { field: 'body', comparator: 'contains', value: 'Jochen Seith' },
      ],
      actions: [{ type: 'mark_read' }, { type: 'star' }],
    }))).toBe('condition_fields.subject comparators.not_contains Re: or condition_fields.body Jochen Seith  action_types.mark_read, action_types.star');
  });

  it('puts the forward addresses of a rule into one action', () => {
    expect(line(rule({
      conditions: [{ field: 'all', comparator: 'any', value: '' }],
      actions: [{ type: 'forward', value: 'a@x.test' }, { type: 'forward', value: 'b@x.test' }],
    }))).toBe('condition_fields.all  action_types.forward a@x.test or b@x.test');
  });

  it('says an attachment test without a value', () => {
    expect(line(rule({
      conditions: [{ field: 'attachment', comparator: 'has_any', value: '' }],
      actions: [{ type: 'mark_read' }],
    }))).toBe('has_attachment  action_types.mark_read');
  });

  it('shows the value where a locale leaves the comparison empty', () => {
    expect(line(rule({
      conditions: [{ field: 'subject', comparator: 'starts_with', value: 'Rechnung' }],
      actions: [{ type: 'mark_read' }],
    }))).toBe('condition_fields.subject Rechnung  action_types.mark_read');
  });

  it('breaks at the arrow, which says "then" to a screen reader', () => {
    const { container } = render(<RuleSummary rule={rule({ conditions: [{ field: 'all', comparator: 'any', value: '' }], actions: [{ type: 'mark_read' }] })} />);
    expect(container.querySelector('svg.tabler-icon-arrow-right')?.getAttribute('aria-label')).toBe('then');
  });
});
