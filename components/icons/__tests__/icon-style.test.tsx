import { act, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { Inbox, Mail, Star } from '@/components/icons';
import { IconStyleProvider } from '@/components/icons/icon-style-provider';
import { DEFAULT_SETTINGS } from '@/stores/settings-state';
import { useSettingsStore } from '@/stores/settings-store';

afterEach(() => { act(() => useSettingsStore.setState({ iconStyle: DEFAULT_SETTINGS.iconStyle })); });

it('draws the filled variants only while the theme asks for them, and keeps outlines that have none or show a state', async () => {
  const { container } = render(<IconStyleProvider><Mail /><Inbox /><Star /></IconStyleProvider>);
  const fills = () => [...container.querySelectorAll('svg')].map((svg) => svg.getAttribute('fill'));
  expect(fills()).toEqual(['none', 'none', 'none']);

  act(() => useSettingsStore.setState({ iconStyle: 'filled' }));
  await waitFor(() => expect(fills()).toEqual(['currentColor', 'none', 'none']));

  act(() => useSettingsStore.setState({ iconStyle: 'outline' }));
  expect(fills()).toEqual(['none', 'none', 'none']);
});
