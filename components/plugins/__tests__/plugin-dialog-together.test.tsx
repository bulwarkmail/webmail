import React from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Several plugins' confirms during one send are one dialog: the host's title
// and Send, a section per plugin with the plugin named in its own line.

vi.mock('next-intl', () => ({ useTranslations: () => (key: string, values?: Record<string, string>) => (values?.name ? `${key}:${values.name}` : key) }));
vi.mock('../plugin-iframe-slot', () => ({ PluginIframeSlot: () => null }));

import { PluginDialogHost } from '../plugin-dialog-host';
import { enqueueDialog, GATHERED_DIALOG_ID, head, resetDialogLimits, resolveHead } from '@/lib/plugin-sandbox/host-dialog';

beforeEach(() => {
  while (head()) resolveHead(null);
  resetDialogLimits();
});
afterEach(() => {
  cleanup();
  while (head()) resolveHead(null);
});

describe('a gathered send confirm', () => {
  it('names each plugin in its section, under the host\'s title and buttons', () => {
    let answer: unknown;
    render(<PluginDialogHost />);
    act(() => {
      enqueueDialog({
        pluginId: GATHERED_DIALOG_ID, kind: 'confirm', title: '', message: '',
        sections: [
          { pluginId: 'external-mail-warning', title: 'Send outside your organisation?', message: '', items: ['ana@partner.example'] },
          { pluginId: 'send-checks', title: 'An IBAN is in the text', message: 'DE89 3704 0044 0532 0130 00' },
        ],
        resolve: (r) => { answer = r; },
      });
    });
    const dialog = screen.getByRole('dialog', { name: 'together_title' });
    const sections = dialog.querySelectorAll('[data-plugin-dialog-section]');
    expect(sections).toHaveLength(2);
    expect(within(sections[0] as HTMLElement).getByText('from_plugin:external-mail-warning')).toBeTruthy();
    expect(within(sections[0] as HTMLElement).getByText('ana@partner.example')).toBeTruthy();
    expect(within(sections[1] as HTMLElement).getByText('An IBAN is in the text')).toBeTruthy();
    // No single plugin's menu: there are two.
    expect(within(dialog).queryByRole('button', { name: /^plugin_menu/ })).toBeNull();
    act(() => { screen.getByRole('button', { name: 'together_send' }).click(); });
    expect(answer).toBe(true);
  });
});
