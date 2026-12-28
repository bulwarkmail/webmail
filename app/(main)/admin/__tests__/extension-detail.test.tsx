import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAdminUnsavedStore } from '@/stores/admin-unsaved-store';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());

// The page of one installed plugin or theme in the admin dashboard.

const calls: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
const routes: Record<string, unknown> = {};
const failing = new Set<string>();
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: JSON.parse(String(init?.body ?? '{}')) });
    if (failing.has(url)) return new Response('{"error":"Internal server error"}', { status: 500 });
    const data = method === 'GET' ? routes[url.split('?')[0]] ?? {} : { ok: true };
    return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
  }),
  withBasePath: (p: string) => p,
}));
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../_pages/use-extension-icons', () => ({ useExtensionIcons: () => () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.mock('@/components/plugins/plugin-iframe-slot', () => ({ PluginIframeSlot: () => null }));

import { ExtensionDetailPage } from '../_pages/extension-detail';

const saves = () => calls.filter((c) => c.method !== 'GET');

beforeEach(() => {
  calls.length = 0;
  failing.clear();
  for (const key of Object.keys(routes)) delete routes[key];
});
afterEach(() => {
  useAdminUnsavedStore.setState({ dirty: {}, pendingLeave: null, pendingScope: null });
});

describe('a plugin\'s config in the admin dashboard', () => {
  // The admin's plugin config is drawn by the same field renderer as a user's
  // plugin settings: lists as tags, checks with the field's own error, groups
  // under headings, and option labels from the plugin's translations.

  beforeEach(() => {
    routes['/api/admin/plugins'] = [{
      id: 'link-check', name: 'Link check', version: '2.0.0', enabled: true, author: 'x', description: '', permissions: [],
      configSchema: {
        trustedDomains: { type: 'list', label: 'Trusted domains', items: 'domain', placeholder: 'example.org' },
        lookup: { type: 'select', label: 'Check links', default: 'off', options: ['off', { value: 'endpoint', label: 'lookup.endpoint' }] },
        endpointUrl: { type: 'string', label: 'Service URL', pattern: 'https://.+', error: 'Starts with https://', visibleWhen: { lookup: 'endpoint' }, group: 'Service' },
      },
      locales: { en: { 'lookup.endpoint': 'Your own service' } },
    }];
    routes['/api/admin/plugins/link-check/config'] = { trustedDomains: ['corp.example'] };
  });

  it('edits a list as tags and saves it as a list', async () => {
    render(<ExtensionDetailPage kind="plugin" id="link-check" />);
    const input = await screen.findByLabelText('Trusted domains');
    await screen.findByText('corp.example');

    fireEvent.change(input, { target: { value: 'Example.org;' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saves()).toEqual([
      expect.objectContaining({ method: 'PUT', body: { key: 'trustedDomains', value: ['corp.example', 'example.org'] } }),
    ]));
  });

  it('shows a dependent field under its group only for the chosen option, and refuses a value its pattern rejects', async () => {
    render(<ExtensionDetailPage kind="plugin" id="link-check" />);
    await screen.findByText('Check links');
    const select = within(screen.getByText('Check links').closest('[data-search-label]') as HTMLElement).getByRole('combobox');
    expect(within(select).getByRole('option', { name: 'Your own service' })).toBeInTheDocument();
    expect(screen.queryByText('Service URL')).toBeNull();

    fireEvent.change(select, { target: { value: 'endpoint' } });
    expect(screen.getByRole('heading', { name: 'Service' })).toBeInTheDocument();
    const url = screen.getByRole('textbox', { name: 'Service URL' });
    fireEvent.change(url, { target: { value: 'http://plain.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.getByText('Starts with https://')).toBeInTheDocument());
    expect(saves()).toEqual([]);

    fireEvent.change(url, { target: { value: 'https://check.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saves()).toEqual(expect.arrayContaining([
      expect.objectContaining({ body: { key: 'lookup', value: 'endpoint' } }),
      expect.objectContaining({ body: { key: 'endpointUrl', value: 'https://check.example' } }),
    ])));
  });
});

describe('a plugin held back while no third-party traffic is on', () => {
  it('says so instead of On, and why no user has it', async () => {
    routes['/api/admin/plugins'] = [{ id: 'parcels', name: 'Parcels', version: '1.0.0', enabled: true, heldBack: true, author: 'x', description: '', permissions: [] }];
    render(<ExtensionDetailPage kind="plugin" id="parcels" />);
    expect(await screen.findByText('Held back')).toBeInTheDocument();
    expect(screen.queryByText('On')).toBeNull();
    expect(screen.getByText(/^No user has it now: this plugin connects to outside services/)).toBeInTheDocument();
    expect(screen.queryByText(/^Every user gets it turned on/)).toBeNull();
  });
});

describe('plugin settings with defaults', () => {
  const show = (stored: Record<string, unknown>) => {
    routes['/api/admin/plugins'] = [{
      id: 'parcels', name: 'Parcels', version: '1.0.0', enabled: true, author: 'x', description: '', permissions: [],
      configSchema: {
        note: { type: 'string', label: 'Note' },
        folder: { type: 'string', label: 'Folder', default: 'Parcels' },
        dhlUrl: { type: 'string', label: 'DHL address', default: 'https://dhl.example/track' },
        dhlKey: { type: 'secret', label: 'DHL key' },
      },
      credentials: { dhl: { scope: 'admin', originKey: 'dhlUrl', secretKey: 'dhlKey' } },
    }];
    routes['/api/admin/plugins/parcels/config'] = stored;
    render(<ExtensionDetailPage kind="plugin" id="parcels" />);
  };
  const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));

  it('stores the changed setting, not the defaults of the others, so a later version can change them', async () => {
    show({ dhlUrl: 'https://dhl.example/track' });
    fireEvent.change(await screen.findByRole('textbox', { name: 'Note' }), { target: { value: 'Hello' } });
    save();
    await waitFor(() => expect(screen.queryByTestId('admin-save-bar')).toBeNull());
    expect(saves().map((c) => c.body)).toEqual([{ key: 'note', value: 'Hello' }]);
  });

  it('stores the default address a key is sent to, which the server reads from the stored settings', async () => {
    show({});
    fireEvent.change(await screen.findByLabelText('DHL key'), { target: { value: 'k-123' } });
    save();
    await waitFor(() => expect(saves()).toHaveLength(2));
    expect(saves().map((c) => c.body)).toEqual([
      { key: 'dhlUrl', value: 'https://dhl.example/track' }, { key: 'dhlKey', value: 'k-123' },
    ]);
  });

  it('shows the default again at once when it is cleared', async () => {
    show({ dhlUrl: 'https://dhl.example/track' });
    const folder = await screen.findByRole('textbox', { name: 'Folder' });
    await waitFor(() => expect(folder).toHaveValue('Parcels'));
    fireEvent.change(folder, { target: { value: '' } });
    save();
    await waitFor(() => expect(folder).toHaveValue('Parcels'));
    expect(screen.queryByTestId('admin-save-bar')).toBeNull();
  });
});

describe('plugin settings with several lines', () => {
  // A plugin setting declared `multiline` (the assistant's instructions) gets a
  // text box that keeps line breaks; other strings stay one-line inputs.

  beforeEach(() => {
    routes['/api/admin/plugins'] = [{
      id: 'ai-assistant', name: 'AI Writing Assistant', version: '2.1.1', enabled: true, author: 'x', description: '', permissions: [],
      configSchema: {
        model: { type: 'string', label: 'Model' },
        instructions: { type: 'string', label: 'Instructions for the assistant', multiline: true, description: 'Added to every request.' },
      },
    }];
    routes['/api/admin/plugins/ai-assistant/config'] = { instructions: 'Write in British English.\nSign off with "Kind regards".' };
  });

  it('shows a text box for a multiline setting and saves its line breaks', async () => {
    render(<ExtensionDetailPage kind="plugin" id="ai-assistant" />);
    const box = await screen.findByRole('textbox', { name: 'Instructions for the assistant' });
    expect(box.tagName).toBe('TEXTAREA');
    await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe('Write in British English.\nSign off with "Kind regards".'));
    expect(screen.getByRole('textbox', { name: 'Model' }).tagName).toBe('INPUT');

    fireEvent.change(box, { target: { value: 'Line one\nLine two' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saves()).toEqual([
      expect.objectContaining({ url: '/api/admin/plugins/ai-assistant/config', body: { key: 'instructions', value: 'Line one\nLine two' } }),
    ]));
  });
});

describe('what users get from an installed plugin', () => {
  // Decision 5 (usability 2026-11-04): an admin's plugin is on for every user
  // by default, users may turn it off unless the admin says "always", and the
  // page says which of the three applies.

  function serve(entry: Record<string, unknown>) {
    routes['/api/admin/plugins'] = [{
      id: 'send-checks', name: 'Send Checks', version: '1.0.0', enabled: true, author: 'x', description: '', type: 'hook',
      permissions: ['email:send'], ...entry,
    }];
  }

  it('says a new install is on for everyone and users can turn it off', async () => {
    serve({});
    render(<ExtensionDetailPage kind="plugin" id="send-checks" />);
    const choice = await screen.findByRole('combobox', { name: 'For users' });
    expect((choice as HTMLSelectElement).value).toBe('default-on');
    expect(screen.getByText(/Every user gets it turned on\. Anyone can turn it off/)).toBeTruthy();
    expect(screen.queryByText('Force on for everyone')).toBeNull();
  });

  it('shows a forced plugin as "always" and a default-off one as such', async () => {
    serve({ forceEnabled: true });
    const { unmount } = render(<ExtensionDetailPage kind="plugin" id="send-checks" />);
    expect(((await screen.findByRole('combobox', { name: 'For users' })) as HTMLSelectElement).value).toBe('always');
    unmount();
    serve({ defaultOff: true });
    render(<ExtensionDetailPage kind="plugin" id="send-checks" />);
    expect(((await screen.findByRole('combobox', { name: 'For users' })) as HTMLSelectElement).value).toBe('default-off');
  });

  it('saves the choice as forceEnabled and defaultOff', async () => {
    serve({});
    render(<ExtensionDetailPage kind="plugin" id="send-checks" />);
    const choice = await screen.findByRole('combobox', { name: 'For users' });
    fireEvent.change(choice, { target: { value: 'default-off' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saves()).toEqual([
      expect.objectContaining({ url: '/api/admin/plugins', body: { id: 'send-checks', defaultOff: true } }),
    ]));
  });

  it('names permissions in words, not only by id', async () => {
    serve({});
    render(<ExtensionDetailPage kind="plugin" id="send-checks" />);
    expect(await screen.findByText('Change mail before it is sent')).toBeTruthy();
  });
});

describe('the remove question of an installed extension', () => {
  // Removing a plugin deletes its settings and stored keys on the server. The admin's remove question
  // says so; a theme has neither, and its question says nothing of them.

  const SENTENCE = /Its settings, stored keys and the accounts users connected for it are deleted/;

  it('says that a plugin\'s settings and stored keys are deleted', async () => {
    routes['/api/admin/plugins'] = [{
      id: 'send-checks', name: 'Send Checks', version: '1.0.0', enabled: true, author: 'x', description: '', type: 'hook', permissions: ['email:send'],
    }];
    render(<ExtensionDetailPage kind="plugin" id="send-checks" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));

    const dialog = await screen.findByRole('group', { name: /^Remove/ });
    expect(dialog.textContent).toMatch(SENTENCE);
    expect(dialog.textContent).toMatch(/removed for every user/);
  });

  it('says nothing of settings for a theme', async () => {
    routes['/api/admin/themes'] = [{ id: 'nord', name: 'Nord', version: '1.0.0', enabled: true, author: 'x', description: '' }];
    render(<ExtensionDetailPage kind="theme" id="nord" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));

    const dialog = await screen.findByRole('group', { name: /^Remove/ });
    expect(dialog.textContent).toMatch(/removed for every user/);
    expect(dialog.textContent).not.toMatch(SENTENCE);
  });
});

describe("a link to a section of a plugin's admin page", () => {
  // A link to one section of a plugin's admin page (/admin/plugins/<id>#settings,
  // as a plugin's api.admin.openConfigPage opens it) shows that section: the
  // browser looks for the anchor when the page loads, before the plugin has.

  const scrolled: Array<string | null> = [];
  const original = Element.prototype.scrollIntoView;

  beforeEach(() => {
    scrolled.length = 0;
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { scrolled.push(this.getAttribute('data-settings-section')); };
    routes['/api/admin/plugins'] = [{
      id: 'ai-assistant', name: 'AI Assistant', version: '2.3.0', enabled: true, author: 'x', description: '', permissions: ['admin:config'],
      configSchema: { anthropicKey: { type: 'secret', label: 'Anthropic API key' } },
    }];
    routes['/api/admin/plugins/ai-assistant/config'] = {};
  });

  afterEach(() => {
    Element.prototype.scrollIntoView = original;
    window.history.replaceState(null, '', '/');
  });

  it('shows the section once the plugin has loaded', async () => {
    window.history.replaceState(null, '', '/admin/plugins/ai-assistant#settings');
    render(<ExtensionDetailPage kind="plugin" id="ai-assistant" />);
    await screen.findByText('Anthropic API key');
    await waitFor(() => expect(scrolled).toEqual(['settings']));
  });

  it('stays at the top without one, and for a name that is no section', async () => {
    render(<ExtensionDetailPage kind="plugin" id="ai-assistant" />);
    await screen.findByText('Anthropic API key');
    expect(scrolled).toEqual([]);
    window.history.replaceState(null, '', '/admin/plugins/ai-assistant#"],[data-x="');
    render(<ExtensionDetailPage kind="plugin" id="ai-assistant" />);
    await waitFor(() => expect(screen.getAllByText('Anthropic API key')).toHaveLength(2));
    expect(scrolled).toEqual([]);
  });
});

it('keeps saved required secrets blank through edits and replacement', async () => {
  routes['/api/admin/plugins'] = [{
    id: 'test', name: 'Test', version: '1', enabled: true, permissions: [],
    configSchema: {
      token: { type: 'secret', label: 'Token', required: true },
      site: { type: 'string', label: 'Site' },
    },
  }];
  routes['/api/admin/plugins/test/config'] = { token: '********' };
  render(<ExtensionDetailPage kind="plugin" id="test" />);
  const token = await screen.findByPlaceholderText('Saved. Type to replace');
  await waitFor(() => expect(token).toHaveValue(''));
  fireEvent.change(screen.getByLabelText('Site'), { target: { value: 'example.org' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saves()).toHaveLength(1));
  expect(saves().map(c => c.body)).toEqual([{ key: 'site', value: 'example.org' }]);
  fireEvent.change(token, { target: { value: 'replacement' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(token).toHaveValue(''));
  expect(saves().at(-1)?.body).toEqual({ key: 'token', value: 'replacement' });
  expect(token).toHaveAttribute('placeholder', 'Saved. Type to replace');
});

describe('a plugin that could not be loaded', () => {
  it.each(['/api/admin/plugins', '/api/admin/plugins/notes/config'])('is not called missing when %s fails, and can be tried again', async (url) => {
    routes['/api/admin/plugins'] = [{ id: 'notes', name: 'Notes', version: '1.0.0', enabled: true, author: 'x', description: '', permissions: [] }];
    failing.add(url);
    render(<ExtensionDetailPage kind="plugin" id="notes" />);
    expect(await screen.findByText('Could not load the extension')).toBeInTheDocument();
    expect(screen.queryByText('Plugin not found')).toBeNull();

    failing.clear();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Notes')).toBeInTheDocument();
  });
});
