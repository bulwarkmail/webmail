import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/locales/en/common.json';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import type { SettingsPolicy } from '@/lib/admin/types';
import { PolicySimulator } from '../policy-simulator';

vi.unmock('next-intl');

// #2192: sr-only text is position: absolute. Without a positioned box between
// it and the window, the admin page's scroller doesn't hold it, and at the foot
// of the long policy page it stretched the window, which then scrolled the
// whole admin layout away.

const saved: SettingsPolicy = { ...DEFAULT_POLICY, features: { ...DEFAULT_POLICY.features, calendarEnabled: false } };

function renderSimulator(current: SettingsPolicy, proposed: SettingsPolicy) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <PolicySimulator current={current} proposed={proposed} />
    </NextIntlClientProvider>,
  );
  const simulator = screen.getByTestId('policy-simulation');
  const hidden = [...simulator.querySelectorAll<HTMLElement>('.sr-only')];
  const loose = hidden.filter((element) => {
    const box = element.parentElement?.closest('.relative, .absolute, .fixed, .sticky');
    return !box || !simulator.contains(box);
  });
  return { hidden, loose };
}

describe('policy simulator hidden text', () => {
  it('keeps the table caption inside a positioned box', () => {
    const { hidden, loose } = renderSimulator(saved, saved);
    expect(hidden.map((element) => element.tagName)).toEqual(['CAPTION']);
    expect(loose).toEqual([]);
  });

  it('keeps the marks of changed rows inside a positioned box', () => {
    const { hidden, loose } = renderSimulator(DEFAULT_POLICY, saved);
    expect(hidden.some((element) => element.textContent === ' (changes)')).toBe(true);
    expect(loose).toEqual([]);
  });
});
