import { act, render } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useSettingsMetadataSyncStore } from '@/stores/settings-metadata-sync';
import { useToastStore } from '@/stores/toast-store';
import { SettingsSyncOffer } from '../settings-sync-offer';

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));

beforeEach(() => {
  useToastStore.getState().clearToasts();
  useSettingsMetadataSyncStore.setState({ replaced: null });
});

it('takes the offer off the screen once there is nothing to take back', () => {
  render(<SettingsSyncOffer />);
  act(() => useSettingsMetadataSyncStore.setState({ replaced: { showPreview: false } }));
  expect(useToastStore.getState().toasts).toHaveLength(1);
  act(() => useSettingsMetadataSyncStore.setState({ replaced: null }));
  expect(useToastStore.getState().toasts).toEqual([]);
});
