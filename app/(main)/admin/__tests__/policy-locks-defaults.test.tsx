import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EVERYONE, useOrgScopeStore } from '@/components/admin/org/use-org-policy-draft';
import { LockedSettingsSection, PolicyDefaultsSection } from '@/components/admin/policy/user-settings-policy';
import type { SettingsPolicy } from '@/lib/admin/types';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());

// AL-12: a lock set on the User policy page carries the value users get,
// and the page presets any setting, with an Accessibility category that
// offers presets for everything but locks only for the few options that
// can't leave someone unable to use the app. The page's sections for that,
// each with the policy it edits held here as the page holds it.

const BASE = {
  restrictions: {}, features: {}, defaults: {}, themePolicy: {},
  forceEnabledPlugins: [], forceEnabledThemes: [],
  pushRelays: [], pushRelayUrl: '', pushRelayUrlLocked: false, defaultSidebarApps: [],
};

/** The settings row (label plus controls) for `label` inside a section. */
function row(section: HTMLElement, label: string): HTMLElement {
  const name = within(section).getByText(label, { selector: 'span, label, p, div' });
  let el: HTMLElement | null = name;
  while (el && !el.hasAttribute('data-search-label')) el = el.parentElement;
  if (!el) throw new Error(`no row for ${label}`);
  return el;
}

const section = (id: string) => document.querySelector<HTMLElement>(`[data-settings-section="${id}"]`)!;

type Edited = SettingsPolicy & { restrictions: Record<string, unknown>; defaults: Record<string, unknown>; scopes?: Array<{ policy: Record<string, unknown> }> };
let edited: Edited;

type Section = typeof LockedSettingsSection;

function Editing({ initial, Section }: { initial: SettingsPolicy; Section: Section }) {
  const [policy, setPolicy] = useState(initial);
  edited = policy as Edited;
  return <Section policy={policy} onChange={setPolicy} />;
}

const show = (Section: Section, policy: Record<string, unknown> = BASE) =>
  render(<Editing Section={Section} initial={JSON.parse(JSON.stringify(policy)) as SettingsPolicy} />);

beforeEach(() => {
  useOrgScopeStore.setState({ scopeId: EVERYONE });
});

describe('User policy page: locks', () => {
  it('locks single-key shortcuts to the value picked', () => {
    show(LockedSettingsSection);
    const shortcuts = row(section('restrictions'), 'Single-key shortcuts');
    fireEvent.click(within(shortcuts).getByRole('checkbox', { name: /Lock/ }));
    const value = within(shortcuts).getByRole('switch', { name: 'Value users get for Single-key shortcuts' });
    expect(value.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(value);

    expect(edited.restrictions.singleKeyShortcuts).toEqual({ locked: true, value: false });
  });

  it('sets a minimum notification duration instead of a lock', () => {
    show(LockedSettingsSection);
    const toast = row(section('restrictions'), 'Notification duration');
    expect(within(toast).queryByRole('checkbox', { name: /Lock/ })).toBeNull();
    fireEvent.change(within(toast).getByRole('combobox', { name: 'Minimum for Notification duration' }), { target: { value: '20' } });

    expect(edited.restrictions.toastDuration).toEqual({ min: 20 });
  });

  it('offers no lock for text size, contrast or motion', () => {
    show(LockedSettingsSection);
    const locks = section('restrictions');
    for (const label of ['Text size', 'Contrast', 'Reduce motion', 'Font', 'Line spacing']) {
      expect(within(locks).queryByText(label)).toBeNull();
    }
    expect(within(locks).getByText('Confirm before sending')).toBeTruthy();
  });

  it('offers to give an old lock without a value one', () => {
    const stored = { ...BASE, restrictions: { showPreview: { locked: true } }, defaults: { showPreview: false } };
    show(LockedSettingsSection, stored);
    const preview = row(section('restrictions'), 'Show preview text');
    expect(within(preview).getByText('No value: each user keeps the value they had.')).toBeTruthy();
    fireEvent.click(within(preview).getByRole('button', { name: 'Lock to Off' }));

    expect(edited.restrictions.showPreview).toEqual({ locked: true, value: false });
  });

  it('locks the Tabs layout on or off (#2619)', () => {
    show(LockedSettingsSection);
    const tabs = row(section('restrictions'), 'Tabs');
    fireEvent.click(within(tabs).getByRole('checkbox', { name: /Lock/ }));
    expect(edited.restrictions.proInterface).toEqual({ locked: true, value: false });
    const value = within(tabs).getByRole('switch', { name: 'Value users get for Tabs' });
    fireEvent.click(value);

    expect(edited.restrictions.proInterface).toEqual({ locked: true, value: true });
  });
});

describe('User policy page: defaults', () => {
  it('presets accessibility options, including ones that cannot be locked', () => {
    show(PolicyDefaultsSection);
    const accessibility = screen.getByTestId('defaults-Accessibility');
    fireEvent.change(within(row(accessibility, 'Text size')).getByRole('combobox'), { target: { value: 'xx-large' } });
    fireEvent.change(within(row(accessibility, 'Contrast')).getByRole('combobox'), { target: { value: 'more' } });
    fireEvent.change(within(row(accessibility, 'Notification duration')).getByRole('combobox'), { target: { value: '20' } });
    fireEvent.click(within(row(accessibility, 'Underline links')).getByRole('switch'));

    expect(edited.defaults).toEqual({ fontSize: 'xx-large', contrast: 'more', toastDuration: 20, underlineLinks: true });
  });

  it('removes a default and keeps unknown ones from policy.json', () => {
    const stored = { ...BASE, defaults: { reduceMotion: 'on', dateFormat: 'iso' } };
    show(PolicyDefaultsSection, stored);
    const defaults = section('defaults');
    fireEvent.click(within(row(defaults, 'Reduce motion')).getByRole('button', { name: 'Remove the default' }));
    expect(within(row(defaults, 'dateFormat')).getByRole('textbox')).toBeTruthy();

    expect(edited.defaults).toEqual({ dateFormat: 'iso' });
  });

  it('writes into the domain or group scope picked', () => {
    const stored = {
      ...BASE,
      defaults: { fontSize: 'large' },
      scopes: [{ id: 'team', label: 'Team', match: { groups: ['team@example.org'] }, policy: {} }],
    };
    show(PolicyDefaultsSection, stored);
    const defaults = section('defaults');
    fireEvent.click(within(defaults).getByRole('button', { name: 'Team' }));
    const size = row(defaults, 'Text size');
    expect(within(size).getByText('From Everyone')).toBeTruthy();
    fireEvent.change(within(size).getByRole('combobox'), { target: { value: 'huge' } });

    expect(edited.defaults).toEqual({ fontSize: 'large' });
    expect(edited.scopes?.[0].policy.defaults).toEqual({ fontSize: 'huge' });
  });

  it('presets the Tabs layout as the default (#2619)', () => {
    show(PolicyDefaultsSection);
    const appearance = screen.getByTestId('defaults-Appearance');
    fireEvent.click(within(row(appearance, 'Tabs')).getByRole('switch'));

    expect(edited.defaults).toEqual({ proInterface: true });
  });
});
