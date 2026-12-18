// Plugin toasts nobody asked for (a reminder, a notice when the app starts)
// came all at once: four on a phone's first load covered the message and the
// Compose button. They now take turns, and on a phone wait for every other
// toast to go.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { dispatchApiCall } from '@/lib/plugin-sandbox/host-api';
import { noteUserAction, resetUserActions } from '@/lib/plugin-sandbox/user-actions';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { toast, useToastStore } from '../toast-store';

vi.mock('@/lib/announce', () => ({ announce: vi.fn() }));

function layout(phone: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: phone && query.includes('40rem'), media: query, addEventListener() {}, removeEventListener() {} }));
}

const shown = () => useToastStore.getState().toasts.map((t) => t.title);
const remove = (title: string) => {
  const t = useToastStore.getState().toasts.find((x) => x.title === title);
  if (t) useToastStore.getState().removeToast(t.id);
};

let serial = 0;
function plugin(): InstalledPlugin {
  serial += 1;
  return {
    id: `p${serial}`, name: `Plugin ${serial}`, version: '1.0.0', author: '', description: '', type: 'hook',
    permissions: ['ui:notifications'], grantedPermissions: ['ui:notifications'], entrypoint: 'index.js', enabled: true, status: 'running', settings: {}, managed: true,
  } as InstalledPlugin;
}

beforeEach(() => {
  clearAllHooks();
  resetUserActions();
  useToastStore.setState({ toasts: [], waiting: [] });
  layout(false);
});
afterEach(() => vi.unstubAllGlobals());

describe('plugin toasts nobody asked for', () => {
  it('come one at a time on a desktop, in the order they were asked for', async () => {
    await dispatchApiCall(plugin(), 'toast.info', ['Hello World is installed']);
    await dispatchApiCall(plugin(), 'toast.info', ['Connect your Nextcloud']);
    await dispatchApiCall(plugin(), 'toast.info', ['Dana turns 30 today']);
    expect(shown()).toEqual(['Hello World is installed']);
    remove('Hello World is installed');
    expect(shown()).toEqual(['Connect your Nextcloud']);
    remove('Connect your Nextcloud');
    expect(shown()).toEqual(['Dana turns 30 today']);
  });

  it('wait on a phone while any other toast is up', async () => {
    layout(true);
    toast.success('Archived');
    await dispatchApiCall(plugin(), 'toast.info', ['Dana turns 30 today']);
    expect(shown()).toEqual(['Archived']);
    remove('Archived');
    expect(shown()).toEqual(['Dana turns 30 today']);
  });

  it('show at once when the user just acted in the plugin', async () => {
    const asked = plugin();
    await dispatchApiCall(plugin(), 'toast.info', ['Dana turns 30 today']);
    noteUserAction(asked.id);
    await dispatchApiCall(asked, 'toast.success', ['Saved to Nextcloud']);
    expect(shown()).toEqual(['Dana turns 30 today', 'Saved to Nextcloud']);
  });

  it('come one at a time also when they are notifications the browser may not show', async () => {
    await dispatchApiCall(plugin(), 'notifications.show', [{ title: 'Dana turns 30 today' }]);
    await dispatchApiCall(plugin(), 'notifications.show', [{ title: 'Bob turns 40 tomorrow' }]);
    expect(shown()).toEqual(['Dana turns 30 today']);
    expect(useToastStore.getState().toasts[0]).toMatchObject({ pluginName: expect.stringMatching(/^Plugin \d+$/) });
  });

  it('leave the app\'s own toasts alone', () => {
    toast.success('Archived');
    toast.error('Could not send');
    expect(shown()).toEqual(['Archived', 'Could not send']);
  });
});
