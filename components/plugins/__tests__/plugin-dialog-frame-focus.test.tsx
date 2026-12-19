// A plugin's own dialog (a custom dialog, its content the plugin's frame) gives the frame the focus once
// the frame has started, so what the user types after the key or click that opened it reaches the field the
// plugin focuses. Without it, a plugin's shortcut opened its search dialog, the host's trap put the focus on
// the dialog's plugin menu, the frame's own focus() of its field was refused (the browser wanted a user action
// in the frame first), and the typing went nowhere. The app's document may always move the focus
// into a frame. It does so only while the focus is still where the dialog put it, never for a dialog under
// another one, and the frame draws no ring of its own. Frames that are not a dialog's keep their rules.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { InstalledPlugin } from '@/lib/plugin-types';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${Object.values(values).join(' ')}` : key,
  useLocale: () => 'en',
}));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Webmail' }) }));

const plugins = new Map<string, InstalledPlugin>();
vi.mock('@/lib/plugin-sandbox/registry', () => ({
  // The phone panel views beside the dialogs ask which plugins offer panels: none here.
  subscribe: () => () => {},
  offersForSlot: ((none: never[]) => () => none)([]),
  get: (id: string) => {
    const plugin = plugins.get(id);
    return plugin && {
      plugin, code: '', tier: 'privileged',
      background: { evaluateShouldShow: async () => true },
      slotOffers: [
        { name: 'plugin-dialog', hasShouldShow: false, order: 100 },
        { name: 'app-top-banner', hasShouldShow: false, order: 100 },
      ],
    };
  },
}));

type SlotOptions = { plugin: InstalledPlugin; slot: string; hostContainer: HTMLElement; onResize: (h: number) => void };
// Each frame starts when the test says so (init-done).
let starts: Array<() => void> = [];
const createSlotInstance = vi.fn((opts: SlotOptions) => {
  opts.hostContainer.appendChild(document.createElement('iframe'));
  let start = () => {};
  const initPromise = new Promise<void>((ok) => { start = ok; });
  starts.push(start);
  return { destroy: vi.fn(), updateProps: vi.fn(), setTheme: vi.fn(), sendFloatingDropdownEvent: vi.fn(), initPromise };
});
vi.mock('@/lib/plugin-sandbox/host-bridge', () => ({
  createSlotInstance: (opts: SlotOptions) => createSlotInstance(opts),
}));
vi.mock('@/lib/plugin-sandbox/host-theme', () => ({ snapshotHostTheme: () => ({}) }));

import { PluginDialogHost } from '@/components/plugins/plugin-dialog-host';
import { PluginIframeSlot } from '@/components/plugins/plugin-iframe-slot';
import { usePluginStore } from '@/stores/plugin-store';
import { awaitCustomDialog, awaitDialog, head, resetDialogLimits, resolveHead } from '@/lib/plugin-sandbox/host-dialog';

function plugin(id = 'crm', name = 'CRM'): InstalledPlugin {
  const p: InstalledPlugin = {
    id, name, version: '1.0.0', author: '', description: '', type: 'ui-extension',
    permissions: ['ui:app-top-banner'], grantedPermissions: ['ui:app-top-banner'], entrypoint: 'index.js',
    enabled: true, status: 'running', settings: {},
  };
  plugins.set(id, p);
  usePluginStore.setState({ plugins: [p] } as never);
  return p;
}

const dialogFrame = () => document.querySelector<HTMLIFrameElement>('[data-plugin-dialog] iframe');
async function started(i = starts.length - 1) {
  await act(async () => { starts[i](); await Promise.resolve(); });
}

let opener: HTMLButtonElement;
beforeEach(() => {
  while (head()) resolveHead(null);
  resetDialogLimits();
  createSlotInstance.mockClear();
  starts = [];
  plugins.clear();
  document.body.innerHTML = '';
  opener = document.createElement('button');
  opener.textContent = 'mail list';
  document.body.appendChild(opener);
  opener.focus();
});

async function openFind() {
  plugin();
  render(<PluginDialogHost />);
  act(() => { void awaitCustomDialog({ pluginId: 'crm', title: 'Find', message: '', slot: 'plugin-dialog', width: 520 }); });
  await waitFor(() => expect(dialogFrame()).not.toBeNull());
}

describe('a plugin dialog gives its frame the focus', () => {
  it('moves the focus into the frame once it has started', async () => {
    await openFind();
    // Until then the trap's first control has it, as before.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /plugin_menu/ }));
    await started();
    expect(document.activeElement).toBe(dialogFrame());
  });

  it('keeps the frame focusable while it starts and draws no ring around it', async () => {
    await openFind();
    const wrapper = dialogFrame()!.parentElement!;
    expect(wrapper).toHaveAttribute('data-plugin-iframe-slot', 'crm:plugin-dialog');
    expect(wrapper.hasAttribute('inert')).toBe(false);
    expect(dialogFrame()!.style.outlineStyle).toBe('none');
  });

  it('still does when letters were typed while it started', async () => {
    await openFind();
    fireEvent.keyDown(document.activeElement!, { key: 'A' });
    fireEvent.keyDown(document.activeElement!, { key: 't' });
    await started();
    expect(document.activeElement).toBe(dialogFrame());
  });

  it('leaves the focus where the user moved it meanwhile', async () => {
    await openFind();
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    screen.getByRole('button', { name: 'close' }).focus();
    await started();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'close' }));
  });

  it('leaves it after a click in the dialog', async () => {
    await openFind();
    const close = screen.getByRole('button', { name: 'close' });
    fireEvent.mouseDown(close);
    close.focus();
    await started();
    expect(document.activeElement).toBe(close);
  });

  it('does not take it from a question asked over the dialog', async () => {
    await openFind();
    act(() => { void awaitDialog({ pluginId: 'crm', kind: 'confirm', title: 'Discard?', message: '' }); });
    const yes = await screen.findByRole('button', { name: 'confirm' });
    expect(document.activeElement).toBe(yes);
    await started();
    expect(document.activeElement).toBe(yes);
  });

  it('gives the focus back to what opened the dialog when it closes', async () => {
    await openFind();
    await started();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'close' })); });
    await waitFor(() => expect(opener).toHaveFocus());
  });
});

describe('frames that are not a dialog\'s', () => {
  it('take no focus and stay inert while they show nothing', async () => {
    plugin();
    render(<PluginIframeSlot pluginId="crm" slot="app-top-banner" />);
    await waitFor(() => expect(document.querySelector('iframe')).not.toBeNull());
    await started();
    expect(document.activeElement).toBe(opener);
    const wrapper = document.querySelector('iframe')!.parentElement!;
    expect(wrapper.hasAttribute('inert')).toBe(true);
    expect(document.querySelector('iframe')!.style.outline).toBe('');
  });
});
