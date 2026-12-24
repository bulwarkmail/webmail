import React from 'react';
import { render, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppearanceSettings } from '../appearance-settings';
import { usePolicyStore } from '@/stores/policy-store';
import { useSettingsStore } from '@/stores/settings-store';
import { DEFAULT_POLICY, DEFAULT_THEME_POLICY } from '@/lib/admin/types';

// Settings > Appearance.

vi.mock('next-intl', () => ({
  useTranslations: (ns?: string) => (key: string) => (ns ? `${ns}.${key}` : key),
  useLocale: () => 'en',
}));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ startTour: vi.fn(), resetTourCompletion: vi.fn() }),
}));
vi.mock('../message-list-order-settings', () => ({ MessageListOrderSettings: () => null }));


describe('color mode', () => {
  // #1280: the theme policy can lock the light/dark/system mode.

  function renderModeItem() {
    const { container } = render(<AppearanceSettings />);
    return container.querySelector('[data-search-label="settings.appearance.theme.label"]') as HTMLElement;
  }

  beforeEach(() => {
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY } });
  });

  describe('appearance settings color mode (#1280)', () => {
    it('shows the mode as managed while the theme policy locks it', () => {
      usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, themePolicy: { ...DEFAULT_THEME_POLICY, lockColorMode: true } } });
      expect(within(renderModeItem()).getByText('settings.org_locked')).toBeInTheDocument();
    });

    it('leaves the mode to the user otherwise, even with a default', () => {
      usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, themePolicy: { ...DEFAULT_THEME_POLICY, defaultColorMode: 'light' } } });
      expect(within(renderModeItem()).queryByText('settings.org_locked')).toBeNull();
    });
  });
});

describe('density sample', () => {
  // The density sample on Settings > Appearance draws the rows the way the
  // list does: no preview line while Show preview is off.

  const PREVIEW_TEXT = /Here are the latest numbers from/;

  beforeEach(() => {
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY } });
  });

  describe('appearance settings density sample', () => {
    it('leaves the preview line out while Show preview is off', () => {
      useSettingsStore.setState({ density: 'regular', showPreview: false });
      const { getByText, queryByText } = render(<AppearanceSettings />);
      expect(getByText('Alice Johnson')).toBeInTheDocument();
      expect(queryByText(PREVIEW_TEXT)).toBeNull();
    });

    it('offers Normal without avatars between Normal and Comfortable', () => {
      useSettingsStore.setState({ density: 'regular', showPreview: true });
      const { container } = render(<AppearanceSettings />);
      const values = [...container.querySelectorAll('[data-option-value]')].map((b) => b.getAttribute('data-option-value'));
      expect(values).toContain('regular-no-avatars');
      expect(values.indexOf('regular-no-avatars')).toBe(values.indexOf('regular') + 1);
      expect(values.indexOf('comfortable')).toBe(values.indexOf('regular-no-avatars') + 1);
    });

    it('draws the sample without avatars but with the preview at Normal without avatars', () => {
      useSettingsStore.setState({ density: 'regular-no-avatars', showPreview: true });
      const { getByText, queryByText } = render(<AppearanceSettings />);
      expect(queryByText(PREVIEW_TEXT)).not.toBeNull();
      const sample = getByText('Alice Johnson').closest('.overflow-hidden')!;
      expect(sample.querySelector('.rounded-full.bg-muted')).toBeNull();
    });

    it('draws the sample with avatars and the preview line at Normal while Show preview is on', () => {
      useSettingsStore.setState({ density: 'regular', showPreview: true });
      const { getByText, queryByText } = render(<AppearanceSettings />);
      expect(queryByText(PREVIEW_TEXT)).not.toBeNull();
      const sample = getByText('Alice Johnson').closest('.overflow-hidden')!;
      expect(sample.querySelectorAll('.rounded-full.bg-muted')).toHaveLength(3);
    });

    it('leaves it out at Compact even with Show preview on', () => {
      useSettingsStore.setState({ density: 'compact', showPreview: true });
      const { queryByText } = render(<AppearanceSettings />);
      expect(queryByText(PREVIEW_TEXT)).toBeNull();
    });
  });
});
